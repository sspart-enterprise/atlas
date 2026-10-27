import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ICommandRunPayload, ICommandRunResult } from '@atlas/shared';
import { checkoutLayout } from './layout.js';

const exec = promisify(execFile);

const MAX_BUFFER = 8 * 1024 * 1024;
const MAX_REPORTED_OUTPUT = 4000;
const MAX_LOG = 1024 * 1024;
const REDACT_MIN_LENGTH = 4;

// Same verdict contract as the server's verification gate (ADR 0020, ADR 0028).
const SKIPPED_RE = /^[^\n]*:\s*skipped\b/i;
const NEEDS_REVIEW_RE = /(^|\n)\s*ATLAS_GATE_NEEDS_REVIEW\b/;

/** Every secret value long enough to be a real token becomes `***`. */
export function redact(text: string, values: readonly string[]): string {
    let out = text;
    for (const v of values) if (v.length >= REDACT_MIN_LENGTH) out = out.split(v).join('***');
    return out;
}

/**
 * The child's environment is an allowlist, never the runner's own env: a
 * suite that dumps its environment on failure must not write the user's
 * tokens into a stored log (G-021).
 */
function commandEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value === undefined) continue;
        if (/^(PATH|Path|HOME|USERPROFILE|SHELL|LANG|LC_ALL|TMPDIR|TEMP|TMP|TERM|USER|LOGNAME|SystemRoot|ComSpec|PATHEXT)$/.test(key)) env[key] = value;
        else if (/^(NODE_|npm_config_prefix$|VOLTA_|NVM_|ASDF_|PNPM_HOME$|COREPACK_)/.test(key)) env[key] = value;
    }
    env['CI'] = '1';
    return env;
}

function tail(text: string): string {
    return text.length <= MAX_REPORTED_OUTPUT ? text : text.slice(-MAX_REPORTED_OUTPUT);
}

function capLog(text: string): string {
    return text.length <= MAX_LOG ? text : `[… ${text.length - MAX_LOG} characters cut …]\n${text.slice(-MAX_LOG)}`;
}

function slugify(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'step';
}

/** Matches the server's `.atlas/checks/<step>[-<repo>].log` convention, so fixers read the same paths. */
async function writeStepLog(root: string, entry: ICommandRunPayload['log'] & { command: string; verdict: string; exitCode?: number | undefined; log: string }): Promise<string> {
    const rel = join('.atlas', 'checks', `${slugify(entry.step_label || entry.step_id)}${entry.repo_name ? `-${slugify(entry.repo_name)}` : ''}.log`);
    await mkdir(join(root, '.atlas', 'checks'), { recursive: true });
    const header =
        `# ${entry.step_label}${entry.repo_name ? ` (${entry.repo_name})` : ''}\n` +
        `command: ${entry.command}\n` +
        `verdict: ${entry.verdict}${entry.exitCode !== undefined ? ` (exit ${entry.exitCode})` : ''}\n` +
        `written: ${new Date().toISOString()}\n\n`;
    await writeFile(join(root, rel), header + entry.log, 'utf8');
    await appendFile(
        join(root, '.atlas', 'checks', 'index.md'),
        `- ${new Date().toISOString()} ${entry.step_label}${entry.repo_name ? ` (${entry.repo_name})` : ''}: ${entry.verdict} — ${rel.split('\\').join('/')}\n`,
        'utf8',
    );
    return rel;
}

/** Spec §7.4 `command.run`: a Script step's command in one repo of the run's checkout. */
export async function runCommand(workspace: string, payload: ICommandRunPayload): Promise<ICommandRunResult> {
    const command = payload.command.trim();
    if (!command) return { kind: 'unavailable', reason: 'no command to run' };
    const layout = checkoutLayout(workspace, payload);
    const cwd = layout.paths[payload.repo_id];
    if (!cwd || !existsSync(cwd)) return { kind: 'unavailable', reason: 'the checkout is not on this runner' };

    const isWin = process.platform === 'win32';
    const body = isWin ? `$ErrorActionPreference = 'Continue'\n${command}\nexit $LASTEXITCODE\n` : `set -u\n${command}\n`;
    // Outside the checkout: nothing the repo ships decides what runs.
    const scriptPath = join(tmpdir(), `atlas-gate-${randomUUID()}.${isWin ? 'ps1' : 'sh'}`);
    await writeFile(scriptPath, body, { encoding: 'utf8', mode: 0o600 });
    const bin = isWin ? 'powershell.exe' : 'bash';
    const args = isWin ? ['-NoProfile', '-NonInteractive', '-File', scriptPath] : [scriptPath];

    let verdict: 'pass' | 'skipped' | 'fail' | 'needs_review';
    let raw: string;
    let exitCode: number | undefined;
    try {
        const ok = await exec(bin, args, { cwd, env: commandEnv(), timeout: payload.timeout_ms, maxBuffer: MAX_BUFFER, windowsHide: true });
        raw = `${ok.stdout ?? ''}`.trim();
        verdict = SKIPPED_RE.test(raw) ? 'skipped' : 'pass';
    } catch (err) {
        const e = err as { code?: number | string; signal?: string; killed?: boolean; stdout?: string; stderr?: string };
        if (e.killed || e.signal) return { kind: 'unavailable', reason: `the check timed out after ${payload.timeout_ms}ms` };
        if (typeof e.code !== 'number') return { kind: 'unavailable', reason: `the check could not start: ${String(e.code ?? err)}` };
        exitCode = e.code;
        raw = `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim();
        verdict = NEEDS_REVIEW_RE.test(raw) ? 'needs_review' : 'fail';
    } finally {
        await unlink(scriptPath).catch(() => undefined);
    }
    const masked = redact(raw, payload.redact);
    const log = capLog(masked);
    const entry = { ...payload.log, command, verdict, exitCode, log };
    await writeStepLog(layout.workspace ?? cwd, entry).catch(() => null);
    // One folder per attempt, so a red run's log survives the green one after it.
    const attempt = join(workspace, 'check-logs', payload.run_id, `${Date.now()}-${payload.log.step_id}`);
    const rel = await writeStepLog(attempt, entry).catch(() => null);
    return {
        kind: verdict,
        output: tail(masked),
        ...(exitCode !== undefined ? { exit_code: exitCode } : {}),
        log_path: rel ? join(attempt, rel) : null,
    };
}
