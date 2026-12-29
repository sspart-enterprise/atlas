// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { db } from '../db/kysely-client.js';
import { mergeSecrets, REDACT_MIN_LENGTH, referencedValues, substitute, UnknownSecretError } from './secret-substitution.js';
import { environmentSecretsService } from './environment-secrets.js';
import { projectEnvFileService, repoEnvFileService } from './project-env-file.js';
import { hostEnv } from './git-env.js';

// 2026-06-10 — Per-project setup script runner. Sits between worktree
// staging and `spawnCli` in the orchestrator. If the script exits
// non-zero, references an unknown secret, or times out, the run is
// finalized with `status='setup_failed'` and the CLI is never spawned.
//
// Design contracts:
//   - The substituted script body NEVER touches the worktree directory.
//     It's written to `os.tmpdir()` with mode 0o600 and `unlink`ed in a
//     `finally` block so a crash mid-execution doesn't leave decrypted
//     secrets in a git-tracked path.
//   - Secrets are NOT passed via `process.env` to the child. They are
//     inlined into the script body before exec. Two reasons:
//     (1) the placeholder syntax already lets the author choose which
//         keys land where, and (2) `hostEnv()` keeps the child process
//         matching the rest of the orchestrator's spawn pattern without
//         leaking `GIT_CONFIG_GLOBAL` auth creds or the server's secrets.
//   - Output (stdout+stderr) is mask-redacted before being stored:
//     every secret value (length >= 4) is replaced with `***` so an
//     accidental `echo $VAR` in the user's script doesn't surface a
//     plaintext secret on the run-detail page.
//   - OS match is strict: Windows runs `setup_ps1_body`, POSIX runs
//     `setup_sh_body`. Empty matching blob is a no-op (`ok: true`).
//     The other-OS blob is ignored — no Git-Bash fallback on Windows,
//     per Owner decision (the runner mirrors the underlying platform).

const execFileAsync = promisify(execFile);

export type SetupResult =
    | { ok: true }
    | {
          ok: false;
          kind: 'unknown_secret' | 'nonzero' | 'timeout' | 'spawn_failed';
          output: string;
          exitCode?: number;
      };

const DEFAULT_TIMEOUT_MS = 300_000; // 5 min
const MAX_BUFFER = 8 * 1024 * 1024;

// Replace every secret value (long enough to be a real token) with `***`.
// Short values aren't masked — masking `"1"` would replace every digit `1`
// across stdout and produce garbage with no real protection. The runner
// applies the same rule (`packages/runner/src/command.ts` `redact`); the
// server-side writers (in-process agent runs, terminal transcripts) use this.
export function redactSecretValues(text: string, secrets: ReadonlyMap<string, string> | readonly string[]): string {
    let out = text;
    for (const value of secrets.values()) {
        if (value.length < REDACT_MIN_LENGTH) continue;
        out = out.split(value).join('***');
    }
    return out;
}

/**
 * A repo's setup script for one OS with secrets substituted, the secrets it
 * may print (for masking), or why it cannot run. `script: null` = nothing to
 * run. `referenced` is the values the script substitutes: all a runner is
 * sent to mask. Shared by the in-process runner below and the `agent.run` /
 * `terminal` payloads a runner receives, which pick the blob for its OS.
 */
export async function setupScriptFor(
    projectId: string,
    repoId: string,
    windows: boolean,
): Promise<
    | { ok: true; script: string | null; secrets: ReadonlyMap<string, string>; referenced: string[] }
    | { ok: false; kind: 'unknown_secret' | 'spawn_failed'; output: string }
> {
    const project = await db.selectFrom('projects').select(['id']).where('id', '=', projectId).executeTakeFirst();
    if (!project) return { ok: false, kind: 'spawn_failed', output: 'project not found' };
    // The repo must be this project's: another project's script would be substituted with this project's secrets (F7).
    const repo = await db.selectFrom('project_repos').selectAll().where('id', '=', repoId).where('project_id', '=', projectId).executeTakeFirst();
    if (!repo) return { ok: false, kind: 'spawn_failed', output: 'repo not found' };
    const blob = windows ? repo.setup_ps1_body : repo.setup_sh_body;
    if (!blob || blob.trim() === '') return { ok: true, script: null, secrets: new Map(), referenced: [] };
    const merged = mergeSecrets(
        // A project admin's script reads project and repo secrets only, whatever org secrets exist now or later.
        repo.setup_by_org_admin ? await environmentSecretsService.decryptAll() : undefined,
        new Map((await projectEnvFileService.dbList(projectId)).map((v) => [v.key, v.value])),
        new Map((await repoEnvFileService.dbList(repoId)).map((v) => [v.key, v.value])),
    );
    try {
        return { ok: true, script: substitute(blob, merged), secrets: merged, referenced: referencedValues(blob, merged) };
    } catch (err) {
        if (err instanceof UnknownSecretError) return { ok: false, kind: 'unknown_secret', output: err.message };
        throw err;
    }
}

/**
 * The first `${variable.KEY}` in `script` that only an org-wide secret
 * defines, or null. `setupScriptFor` substitutes every org secret, so a
 * project admin naming one in their script would ship its value to a run they
 * control; only an org admin may. A key defined nowhere is the run's
 * `unknown_secret`, not this.
 */
export async function orgOnlySecretKey(projectId: string, repoId: string, script: string): Promise<string | null> {
    const org = await orgSecretKeys();
    const local = [...(await projectEnvFileService.dbListMetadata(projectId)), ...(await repoEnvFileService.dbListMetadata(repoId))].map((v) => v.key);
    return orgOnlyKeysIn(script, org, local)[0] ?? null;
}

/**
 * Saving a project's (`repoId` null) or a repo's secrets as `keys`: the first
 * key a setup script of that project would newly read from an org secret, or
 * null. Deleting a project/repo key that shadowed an org secret is the same
 * read as naming the org key in the script, so a project admin may not.
 * A script that already read an org secret (an org admin wrote it) does not
 * block the save; only an org admin's script reads org secrets at all.
 */
export async function orgOnlyKeyAfterEnvSave(projectId: string, repoId: string | null, keys: readonly string[]): Promise<string | null> {
    const org = await orgSecretKeys();
    const projectNow = (await projectEnvFileService.dbListMetadata(projectId)).map((v) => v.key);
    const repos = await db
        .selectFrom('project_repos')
        .select(['id', 'setup_sh_body', 'setup_ps1_body'])
        .where('project_id', '=', projectId)
        // A project admin's script reads no org secret at all (setupScriptFor).
        .where('setup_by_org_admin', '=', true)
        .$if(repoId !== null, (q) => q.where('id', '=', repoId ?? ''))
        .execute();
    for (const repo of repos) {
        const script = `${repo.setup_sh_body ?? ''}\n${repo.setup_ps1_body ?? ''}`;
        if (!script.includes('${variable.')) continue;
        const repoNow = (await repoEnvFileService.dbListMetadata(repo.id)).map((v) => v.key);
        const before = new Set(orgOnlyKeysIn(script, org, [...projectNow, ...repoNow]));
        const after = orgOnlyKeysIn(script, org, repoId === null ? [...keys, ...repoNow] : [...projectNow, ...keys]);
        const added = after.find((k) => !before.has(k));
        if (added) return added;
    }
    return null;
}

async function orgSecretKeys(): Promise<Set<string>> {
    return new Set((await environmentSecretsService.listMetadata()).map((s) => s.key));
}

function orgOnlyKeysIn(script: string, org: ReadonlySet<string>, localKeys: readonly string[]): string[] {
    const local = new Map(localKeys.map((k) => [k, '']));
    const found: string[] = [];
    // `substitute` reports one missing key at a time: stub each and look again.
    for (;;) {
        try {
            substitute(script, local);
            return found;
        } catch (err) {
            if (!(err instanceof UnknownSecretError)) throw err;
            if (org.has(err.key)) found.push(err.key);
            local.set(err.key, '');
        }
    }
}

export async function runProjectSetup(opts: {
    projectId: string;
    worktreePath: string;
    runId: string;
    /** ADR 0018 — setup scripts belong to a repo; every caller names one. */
    repoId: string;
}): Promise<SetupResult> {
    const isWindows = process.platform === 'win32';
    const resolved = await setupScriptFor(opts.projectId, opts.repoId, isWindows);
    if (!resolved.ok) return { ok: false, kind: resolved.kind, output: resolved.output };
    if (resolved.script === null) return { ok: true };
    const { script: body, secrets: merged } = resolved;

    const ext = isWindows ? 'ps1' : 'sh';
    const tmpPath = join(tmpdir(), `atlas-setup-${opts.runId}.${ext}`);
    await writeFile(tmpPath, body, { encoding: 'utf8', mode: 0o600 });

    const timeoutMs = Number(process.env['ATLAS_SETUP_TIMEOUT_MS']) || DEFAULT_TIMEOUT_MS;
    const bin = isWindows ? 'powershell.exe' : 'bash';
    const args: string[] = isWindows
        ? ['-NoProfile', '-NonInteractive', '-File', tmpPath]
        : [tmpPath];

    try {
        try {
            await execFileAsync(bin, args, {
                cwd: opts.worktreePath,
                env: hostEnv(),
                timeout: timeoutMs,
                maxBuffer: MAX_BUFFER,
                windowsHide: true,
            });
            return { ok: true };
        } catch (err: unknown) {
            const e = err as {
                code?: number | string;
                signal?: NodeJS.Signals;
                stdout?: string | Buffer;
                stderr?: string | Buffer;
                killed?: boolean;
            };
            const stdout =
                e.stdout instanceof Buffer ? e.stdout.toString('utf8') : (e.stdout ?? '');
            const stderr =
                e.stderr instanceof Buffer ? e.stderr.toString('utf8') : (e.stderr ?? '');
            const rawOutput = `${stdout}\n${stderr}`.trim();
            const redacted = redactSecretValues(rawOutput, merged);

            if (e.killed && e.signal === 'SIGTERM') {
                return {
                    ok: false,
                    kind: 'timeout',
                    output: redacted || `Setup script exceeded ${timeoutMs}ms`,
                };
            }
            if (typeof e.code === 'number') {
                return { ok: false, kind: 'nonzero', output: redacted, exitCode: e.code };
            }
            return {
                ok: false,
                kind: 'spawn_failed',
                output: redacted || (err instanceof Error ? err.message : String(err)),
            };
        }
    } finally {
        await unlink(tmpPath).catch(() => undefined);
    }
}

// 2026-06-10 — Best-effort startup sweeper. The runner's `try/finally`
// covers exceptions but not SIGKILL / OOM / power loss — leaving
// `atlas-setup-*.{ps1,sh}` orphans in the OS tmpdir with decrypted
// secrets inlined. On boot, walk the tmpdir and unlink any matches
// older than 1 hour (well above any realistic legitimate run that
// might still be alive across a restart). Failures are swallowed so a
// permission glitch can't block API boot.
const SWEEP_PREFIX = 'atlas-setup-';
const SWEEP_AGE_MS = 60 * 60 * 1000;

export async function sweepOrphanSetupTmpfiles(now: number = Date.now()): Promise<number> {
    const dir = tmpdir();
    let entries: string[];
    try {
        entries = await readdir(dir);
    } catch {
        return 0;
    }
    let unlinked = 0;
    for (const name of entries) {
        if (!name.startsWith(SWEEP_PREFIX)) continue;
        if (!name.endsWith('.ps1') && !name.endsWith('.sh')) continue;
        const full = join(dir, name);
        try {
            const s = await stat(full);
            if (now - s.mtimeMs < SWEEP_AGE_MS) continue;
            await unlink(full);
            unlinked += 1;
        } catch {
            // Best-effort; keep walking.
        }
    }
    return unlinked;
}
