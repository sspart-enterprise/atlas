// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseOutputLines, type ICommandRunPayload, type ICommandRunResult } from '@atlas/shared';
import { maskEnvText, withJobEnv } from './env-file.js';
import { checkoutLayout } from './layout.js';

const exec = promisify(execFile);

// Per stream, in memory: past it the head is dropped and the command keeps running to its real exit.
const MAX_BUFFER = 8 * 1024 * 1024;
const MAX_REPORTED_OUTPUT = 4000;
const MAX_LOG = 1024 * 1024;
const REDACT_MIN_LENGTH = 4;

// Same verdict contract as the server's verification gate (ADR 0020, ADR 0028).
const SKIPPED_RE = /^[^\n]*:\s*skipped\b/i;
const NEEDS_REVIEW_RE = /(^|\n)\s*ATLAS_GATE_NEEDS_REVIEW\b/;

/**
 * Ends a process and everything it started: taskkill /T on Windows; elsewhere
 * the process group (a `detached` child leads its own), falling back to the pid.
 */
export async function killTree(pid: number | undefined): Promise<void> {
    if (pid === undefined) return;
    try {
        if (process.platform === 'win32') await exec('taskkill', ['/T', '/F', '/PID', String(pid)], { timeout: 10_000 });
        else {
            const signal = (sig: NodeJS.Signals) => {
                try { process.kill(-pid, sig); } catch {
                    try { process.kill(pid, sig); } catch { /* gone */ }
                }
            };
            signal('SIGTERM');
            await new Promise((r) => setTimeout(r, 2_000));
            signal('SIGKILL');
        }
    } catch {
        /* already gone */
    }
}

/**
 * Every secret value long enough to be a real token becomes `***`. A multi-line value (a PEM)
 * is also masked line by line, since streamed output is masked one line at a time (F11).
 */
export function redact(text: string, values: readonly string[]): string {
    const all = new Set<string>();
    for (const v of values) {
        if (v.length >= REDACT_MIN_LENGTH) all.add(v);
        // A PEM's body lines are masked whatever their length (its last line can be `AB==`); other lines from 8 chars.
        const min = v.includes('-----BEGIN') ? 1 : 8;
        if (v.includes('\n')) for (const line of v.split(/\r?\n/)) if (line.trim().length >= min) all.add(line.trim());
    }
    let out = text;
    for (const v of [...all].sort((a, b) => b.length - a.length)) out = out.split(v).join('***');
    return out;
}

/**
 * The child's environment is an allowlist, never the runner's own env: a
 * suite that dumps its environment on failure must not write the user's
 * tokens into a stored log (G-021).
 */
function commandEnv(extra: Record<string, string>, outputPath: string): NodeJS.ProcessEnv {
    // The run's variables sit below the allowlist: a variable named PATH or HOME changes nothing.
    const env: NodeJS.ProcessEnv = { ...extra };
    // Windows' own folders: without LOCALAPPDATA PowerShell cannot keep its module cache and rescans every module
    // for each command (20 s a check), and npm, .NET and MSBuild look for the others.
    // The env file goes on top of the allowlist: the user put it there on purpose, and its values are masked (ADR 0049).
    for (const [key, value] of Object.entries(process.env)) {
        if (value === undefined) continue;
        if (/^(PATH|HOME|USERPROFILE|SHELL|LANG|LC_ALL|TMPDIR|TEMP|TMP|TERM|USER|LOGNAME|SystemRoot|SystemDrive|ComSpec|PATHEXT|WINDIR|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles|ProgramFiles\(x86\)|PSModulePath)$/i.test(key)) env[key] = value;
        else if (/^(NODE_|npm_config_prefix$|VOLTA_|NVM_|ASDF_|PNPM_HOME$|COREPACK_)/.test(key)) env[key] = value;
    }
    return withJobEnv(env, { CI: '1', ATLAS_OUTPUT: outputPath });
}

function tail(text: string): string {
    return text.length <= MAX_REPORTED_OUTPUT ? text : text.slice(-MAX_REPORTED_OUTPUT);
}

/** `dropped`: characters already cut before `text` got here, so the count is against everything printed. */
function capLog(text: string, dropped: number): string {
    return text.length + dropped <= MAX_LOG ? text : `[… ${text.length + dropped - MAX_LOG} characters cut …]\n${text.slice(-MAX_LOG)}`;
}

type Ended =
    | { how: 'exit'; code: number | null; stdout: string; stderr: string; dropped: number }
    | { how: 'timeout' }
    | { how: 'cancel' }
    | { how: 'error'; message: string };

/** execFile, except over-long output keeps its tail, and a timeout or cancel ends the whole tree. */
function execCapped(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal: AbortSignal, mask: (text: string) => string): Promise<Ended> {
    return new Promise((resolve) => {
        const child = spawn(bin, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32' });
        const out = { stdout: '', stderr: '', dropped: 0 };
        const collect = (key: 'stdout' | 'stderr') => (chunk: string) => {
            let text = out[key] + chunk;
            // Masked before the head is cut, so a secret straddling the cut is still whole (review I2).
            if (text.length > MAX_BUFFER) text = mask(text);
            const over = Math.max(0, text.length - MAX_BUFFER);
            out.dropped += over;
            out[key] = text.slice(over);
        };
        child.stdout.setEncoding('utf8').on('data', collect('stdout'));
        child.stderr.setEncoding('utf8').on('data', collect('stderr'));
        let stopped: 'timeout' | 'cancel' | null = null;
        const stop = (why: 'timeout' | 'cancel') => {
            stopped ??= why;
            void killTree(child.pid);
        };
        const timer = setTimeout(() => stop('timeout'), timeoutMs);
        const onAbort = () => stop('cancel');
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
        const settle = (ended: Ended) => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            resolve(ended);
        };
        child.on('error', (err: NodeJS.ErrnoException) => settle({ how: 'error', message: err.code ?? err.message }));
        child.on('close', (code) => settle(stopped ? { how: stopped } : { how: 'exit', code, ...out }));
    });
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

/** `command.run`: a Script step's command in one repo of the run's checkout. */
export async function runCommand(workspace: string, payload: ICommandRunPayload, signal: AbortSignal): Promise<ICommandRunResult> {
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

    // `KEY=value` lines the command appends to `$ATLAS_OUTPUT` become run variables on the server.
    const outputPath = join(tmpdir(), `atlas-out-${randomUUID()}.txt`);
    await writeFile(outputPath, '', { encoding: 'utf8', mode: 0o600 });

    const mask = (text: string) => maskEnvText(redact(text, payload.redact));
    const ended = await execCapped(bin, args, cwd, commandEnv(payload.env ?? {}, outputPath), payload.timeout_ms, signal, mask);
    await unlink(scriptPath).catch(() => undefined);
    const outputs: Record<string, string> = {};
    for (const [k, v] of Object.entries(parseOutputLines(await readFile(outputPath, 'utf8').catch(() => '')))) outputs[k] = mask(v);
    await unlink(outputPath).catch(() => undefined);
    if (ended.how === 'timeout') return { kind: 'unavailable', reason: `the check timed out after ${payload.timeout_ms}ms` };
    if (ended.how === 'cancel') return { kind: 'unavailable', reason: 'the check was cancelled' };
    if (ended.how === 'error') return { kind: 'unavailable', reason: `the check could not start: ${ended.message}` };

    let verdict: 'pass' | 'skipped' | 'fail' | 'needs_review';
    let raw: string;
    let exitCode: number | undefined;
    if (ended.code === 0) {
        raw = ended.stdout.trim();
        verdict = SKIPPED_RE.test(raw) ? 'skipped' : 'pass';
    } else {
        exitCode = ended.code ?? undefined;
        raw = `${ended.stdout}\n${ended.stderr}`.trim();
        verdict = NEEDS_REVIEW_RE.test(raw) ? 'needs_review' : 'fail';
    }
    // Env values too, before the tail cut and before the step log (`.atlas/checks`) is written (review I2, M9).
    const masked = mask(raw);
    const log = capLog(masked, ended.dropped);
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
        ...(Object.keys(outputs).length > 0 ? { outputs } : {}),
    };
}
