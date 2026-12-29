// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { IRepoOpPayload, IRepoOpResult } from '@atlas/shared';
import { runSetup } from './agent-run.js';
import { maskEnvText, withJobEnv } from './env-file.js';
import { ensureClone, withRepoLock } from './git.js';

const exec = promisify(execFile);

// `repo.op` — an agent test's workspace on the runner (the server's
// `agent-test-workspace.ts` / `agent-test-script.ts`, run here): a detached
// checkout of this runner's clone, the diff kept as evidence, and the test's
// own check script run over that evidence.

const MAX_DIFF_CHARS = 200_000;
const SCRIPT_TIMEOUT_MS = 60_000;
const SCRIPT_OUTPUT_CAP = 1_000;
/** What Atlas itself staged into the folder before the CLI started. */
const STAGED_BY_ATLAS = [':(exclude).atlas', ':(glob,exclude).claude/commands/atlas-*', ':(glob,exclude).github/prompts/atlas-*'];

async function git(cwd: string, args: string[]): Promise<string> {
    const { stdout } = await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: withJobEnv(process.env, { GIT_TERMINAL_PROMPT: '0' }) });
    return stdout.toString();
}

async function resolveBase(clone: string, defaultBranch: string): Promise<string> {
    for (const ref of [`refs/remotes/origin/${defaultBranch}`, `refs/heads/${defaultBranch}`, 'HEAD']) {
        try {
            return (await git(clone, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
        } catch {
            /* next */
        }
    }
    throw new Error(`no commit to check out in ${clone}`);
}

/**
 * The bash to spawn. On Windows a bare `bash` is often WSL's launcher (first on
 * PATH wherever Docker Desktop is), which cannot use the Windows paths it is
 * given; Git is required, so use the one it ships: `<git>/bin/bash.exe`.
 * A copy of the server's: the runner may not import the API.
 */
function gitBash(): string {
    if (process.platform !== 'win32') return 'bash';
    try {
        const exe = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '..', '..', '..', 'bin', 'bash.exe');
        return existsSync(exe) ? exe : 'bash';
    } catch {
        return 'bash';
    }
}

function runScript(bodySh: string, evidence: Record<string, string>): Promise<IRepoOpResult> {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-test-check-'));
    for (const [name, content] of Object.entries(evidence)) writeFileSync(join(dir, basename(name)), content);
    writeFileSync(join(dir, 'check.sh'), bodySh);
    return new Promise<IRepoOpResult>((resolve) => {
        let out = '';
        const child = spawn(gitBash(), ['check.sh'], { cwd: dir, windowsHide: true, env: withJobEnv(process.env) });
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve({ kind: 'errored', reason: `the script ran past ${SCRIPT_TIMEOUT_MS / 1000}s` });
        }, SCRIPT_TIMEOUT_MS);
        // Collected well past the cap and masked before it is cut (review I2).
        const take = (c: string) => {
            if (out.length < SCRIPT_OUTPUT_CAP * 64) out += c;
        };
        child.stdout.setEncoding('utf8').on('data', take);
        child.stderr.setEncoding('utf8').on('data', take);
        child.on('error', (err) => {
            clearTimeout(timer);
            resolve({ kind: 'errored', reason: `could not run bash (${err.message})` });
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            const output = maskEnvText(out).trim().slice(0, SCRIPT_OUTPUT_CAP);
            resolve(code === 0 ? { kind: 'passed' } : { kind: 'failed', output: output || `exited ${code}` });
        });
    }).finally(() => {
        // A just-killed script can still hold its cwd on Windows (EPERM): cleanup must not turn the verdict into a failure.
        try {
            rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch {
            /* left for the OS temp cleaner */
        }
    });
}

export async function repoOp(workspace: string, p: IRepoOpPayload, log: (line: string) => void): Promise<IRepoOpResult> {
    switch (p.op) {
        case 'testOpen': {
            const path = join(workspace, 'tests', p.run_id.replace(/[^A-Za-z0-9_-]/g, '_'));
            return withRepoLock(p.repo.id, async () => {
                const clone = await ensureClone(workspace, p.repo, log);
                const base = await resolveBase(clone, p.repo.default_branch);
                mkdirSync(dirname(path), { recursive: true });
                await git(clone, ['worktree', 'add', '--detach', path, base]);
                return { path, base_sha: base };
            });
        }
        case 'testCollect': {
            const evidence: { base_sha: string; files_changed?: string[]; diff?: string; diff_truncated?: boolean; collect_error?: string } = { base_sha: p.base_sha };
            if (!existsSync(p.path)) return evidence;
            let commonDir: string | null = null;
            try {
                commonDir = (await git(p.path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
                await git(p.path, ['add', '-A']);
                const spec = ['--', '.', ...STAGED_BY_ATLAS];
                const names = await git(p.path, ['diff', '--cached', '--name-only', p.base_sha, ...spec]);
                const diff = await git(p.path, ['diff', '--cached', p.base_sha, ...spec]);
                evidence.files_changed = names.split('\n').filter(Boolean);
                evidence.diff = diff.slice(0, MAX_DIFF_CHARS);
                if (diff.length > MAX_DIFF_CHARS) evidence.diff_truncated = true;
            } catch (err) {
                evidence.collect_error = (err as Error).message;
            } finally {
                rmSync(p.path, { recursive: true, force: true });
                if (commonDir) await git(dirname(commonDir), ['worktree', 'prune']).catch(() => undefined);
            }
            return evidence;
        }
        case 'testScript':
            return runScript(p.body_sh, p.evidence);
        case 'setupTest': {
            // "Test setup on my runner": the script in a throwaway detached checkout of this runner's clone,
            // each line streamed as it prints. The output is not repeated in the result (F15).
            const path = join(workspace, 'tests', `setup-${p.test_id.replace(/[^A-Za-z0-9_-]/g, '_')}`);
            const clone = await withRepoLock(p.repo.id, async () => {
                const c = await ensureClone(workspace, p.repo, log);
                const base = await resolveBase(c, p.repo.default_branch);
                mkdirSync(dirname(path), { recursive: true });
                await git(c, ['worktree', 'add', '--detach', path, base]);
                return c;
            });
            try {
                const failed = await runSetup(path, p.setup, p.redact, log);
                const f = failed && 'setup_failed' in failed ? failed.setup_failed : null;
                // The streamed lines are all the caller sees, so say why it stopped when the script never did.
                if (f?.kind === 'spawn_failed') log(`[runner] could not start the setup script: ${f.output}`);
                if (f?.kind === 'timeout') log(`[runner] the setup script ran past ${(Number(process.env['ATLAS_SETUP_TIMEOUT_MS']) || 300_000) / 1000}s and was stopped`);
                return {
                    kind: 'setup',
                    ok: !f,
                    output: '',
                    exit_code: f ? (f.exit_code ?? null) : 0,
                    timed_out: f?.kind === 'timeout',
                };
            } finally {
                rmSync(path, { recursive: true, force: true });
                await withRepoLock(p.repo.id, () => git(clone, ['worktree', 'prune'])).catch(() => undefined);
            }
        }
    }
}
