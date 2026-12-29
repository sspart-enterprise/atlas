// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ICommandRunPayload, IRunnerCheckoutRef, IRunnerRepo } from '@atlas/shared';
import { redact, runCommand } from './command.js';
import { setEnvFile } from './env-file.js';
import { prepareCheckout } from './git.js';

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-cmd-'));
const origin = join(root, 'origin');
const workspace = join(root, 'ws');
const repo: IRunnerRepo = { id: 'repo-1', name: 'sample', url: origin, default_branch: 'main' };
const ref: IRunnerCheckoutRef = { run_id: 'run-c', repos: [repo], branch: 'cmd' };
const isWin = process.platform === 'win32';
const realPlatform = process.platform;
const saved = { ...process.env };

beforeAll(async () => {
    mkdirSync(origin, { recursive: true });
    const g = (...args: string[]) => execFileSync('git', ['-C', origin, ...args]);
    g('init', '-q', '-b', 'main');
    writeFileSync(join(origin, 'README.md'), '# sample\n');
    g('add', '-A');
    g('-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, () => undefined);
});
afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    process.env = { ...saved };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (command: string, over: Partial<ICommandRunPayload> = {}, signal = new AbortController().signal) =>
    runCommand(workspace, { ...ref, repo_id: repo.id, command, timeout_ms: 60_000, redact: [], log: { step_id: 'check-lint', step_label: 'Lint' }, ...over }, signal);

describe('command.run verdicts', () => {
    it('reads "skipped" and ATLAS_GATE_NEEDS_REVIEW the way the server gate does', async () => {
        const skipped = await run('echo "lint: skipped (no config)"');
        expect(skipped.kind).toBe('skipped');
        const review = await run(isWin ? 'Write-Output "ATLAS_GATE_NEEDS_REVIEW flaky"; exit 1' : 'echo ATLAS_GATE_NEEDS_REVIEW flaky; exit 1');
        expect(review).toMatchObject({ kind: 'needs_review', exit_code: 1 });
    });

    it('never hands the runner environment to the command', async () => {
        process.env['GH_TOKEN'] = 'ghp-must-not-leak';
        process.env['NODE_OPTIONS'] = '--no-warnings';
        const res = await run(isWin ? 'Write-Output "[$env:GH_TOKEN][$env:NODE_OPTIONS][$env:CI]"' : 'echo "[${GH_TOKEN:-}][$NODE_OPTIONS][$CI]"');
        expect(res.kind !== 'unavailable' && res.output).toBe('[][--no-warnings][1]');
    });

    it('times out, and reports a shell that cannot start', async () => {
        expect(await run(isWin ? 'Start-Sleep -Seconds 20' : 'sleep 20', { timeout_ms: 500 })).toEqual({ kind: 'unavailable', reason: 'the check timed out after 500ms' });
        process.env['PATH'] = join(root, 'empty-bin');
        process.env['Path'] = join(root, 'empty-bin');
        Object.defineProperty(process, 'platform', { value: 'linux' });
        const res = await run('echo hi');
        expect(res.kind).toBe('unavailable');
        expect(res.kind === 'unavailable' && res.reason).toMatch(/^the check could not start: /);
    });

    it('runs a posix check with bash and set -u', async () => {
        Object.defineProperty(process, 'platform', { value: 'linux' });
        expect(await run('echo "$UNSET_VAR"')).toMatchObject({ kind: 'fail' });
        expect(await run('echo posix')).toMatchObject({ kind: 'pass', output: 'posix' });
    });
});

describe('command.run cancel and big output', () => {
    it('kills the whole process tree on job.cancel, not just the shell', async () => {
        // A grandchild that would leave a mark after 4 s: it must die with the cancel.
        const marker = join(root, 'grandchild-alive').split('\\').join('/');
        const controller = new AbortController();
        const started = Date.now();
        const pending = run(`node -e "setTimeout(() => require('fs').writeFileSync('${marker}', 'x'), 4000)"`, {}, controller.signal);
        setTimeout(() => controller.abort(), 1_000);
        expect(await pending).toEqual({ kind: 'unavailable', reason: 'the check was cancelled' });
        expect(Date.now() - started).toBeLessThan(3_500);
        await new Promise((r) => setTimeout(r, 4_500 - (Date.now() - started)));
        expect(existsSync(marker)).toBe(false);
        // A cancel that lands before the shell starts still ends it.
        expect(await run('echo hi', {}, AbortSignal.abort())).toEqual({ kind: 'unavailable', reason: 'the check was cancelled' });
    }, 20_000);

    it('keeps the tail of output past 8 MB and still reads the exit code', async () => {
        const huge = isWin ? "Write-Output ('x' * 9000000); Write-Output 'the end'; exit 3" : "head -c 9000000 /dev/zero | tr '\\0' x; echo; echo 'the end'; exit 3";
        const res = await run(huge, { log: { step_id: 'check-huge', step_label: 'Huge' } });
        if (res.kind === 'unavailable') throw new Error(res.reason);
        expect(res).toMatchObject({ kind: 'fail', exit_code: 3 });
        expect(res.output.endsWith('the end')).toBe(true);
        expect(res.output).toHaveLength(4000);
        const log = readFileSync(join(workspace, 'worktrees', repo.id, 'cmd', '.atlas', 'checks', 'huge.log'), 'utf8');
        const cut = Number(/\[… (\d+) characters cut …\]/.exec(log)?.[1]);
        // The count is against everything the command printed, not the in-memory cap.
        expect(cut).toBeGreaterThan(9_000_000 - 1024 * 1024 - 10);
    }, 60_000);
});

describe('command.run logs', () => {
    it('names the log after the label (or step id) and repo, caps it, and keeps one copy per attempt', async () => {
        const big = isWin ? "Write-Output ('x' * 1100000)" : "head -c 1100000 /dev/zero | tr '\\0' x; echo";
        const res = await run(big, { log: { step_id: 'check-big', step_label: '', repo_name: 'Sample Repo' } });
        if (res.kind === 'unavailable') throw new Error(res.reason);
        expect(res.output).toHaveLength(4000);
        const cwd = join(workspace, 'worktrees', repo.id, 'cmd');
        const log = readFileSync(join(cwd, '.atlas', 'checks', 'check-big-sample-repo.log'), 'utf8');
        expect(log.slice(0, 17)).toBe('#  (Sample Repo)\n');
        expect(log.includes(`[… ${1_100_000 - 1024 * 1024} characters cut …]`)).toBe(true);
        expect(readFileSync(join(cwd, '.atlas', 'checks', 'index.md'), 'utf8')).toContain('(Sample Repo): pass — .atlas/checks/check-big-sample-repo.log');
        expect(res.log_path).toContain(join(workspace, 'check-logs', 'run-c'));

        const odd = await run('echo odd', { log: { step_id: 's', step_label: '!!!' } });
        expect(odd.kind !== 'unavailable' && odd.log_path?.endsWith('step.log')).toBe(true);
    });

    it('still answers when the per-attempt log cannot be written', async () => {
        // A path the OS refuses: the attempt folder is named after the run id.
        const res = await run('echo hi', { run_id: isWin ? 'bad<name>' : `bad${'\0'}name` });
        expect(res).toMatchObject({ kind: 'pass', log_path: null });
    });

    it('survives a checkout whose .atlas is a file and a command that deletes its own script', async () => {
        const other: IRunnerCheckoutRef = { ...ref, branch: 'cmd-blocked' };
        const { cwd } = await prepareCheckout(workspace, { ...other, push_upstream: false, commit_message: null }, () => undefined);
        writeFileSync(join(cwd, '.atlas'), 'not a folder');
        const res = await run(isWin ? 'Remove-Item -LiteralPath $PSCommandPath; Write-Output gone' : 'rm -- "$0"; echo gone', { branch: 'cmd-blocked' });
        expect(res).toMatchObject({ kind: 'pass', output: 'gone' });
        expect(res.kind !== 'unavailable' && res.log_path).toBeTruthy();
    });

    it('is unavailable without a checkout and masks only real-length secrets', async () => {
        expect(await run('echo hi', { branch: 'not-here' })).toEqual({ kind: 'unavailable', reason: 'the checkout is not on this runner' });
        expect(redact('abc abcd', ['abc', 'abcd'])).toBe('abc ***');
    });
});

describe('redact: multi-line secrets (W11 Task 2, M6)', () => {
    it('masks each 8+ line of a multi-line value as well as the whole value', () => {
        const value = 'first-line-secret\nshort\nsecond-line-secret';
        expect(redact(`a\n${value}\nb`, [value])).toBe('a\n***\nb');
        expect(redact('x first-line-secret y\nshort\nsecond-line-secret', [value])).toBe('x *** y\nshort\n***');
    });

    it("masks every PEM body line, the short last line too", () => {
        const pem = '-----BEGIN PRIVATE KEY-----\r\nMIIBVQIBADANBgkqhkiG9w0BAQEF\r\nAB==\r\n-----END PRIVATE KEY-----';
        expect(redact('line: MIIBVQIBADANBgkqhkiG9w0BAQEF\nlast: AB==', [pem])).toBe('line: ***\nlast: ***');
    });
});

describe.skipIf(isWin)('command.run with the env file (W11 Task 2, fix round I2, M9)', () => {
    afterEach(() => setEnvFile({ path: '', env: {}, keys: [], warnings: [] }));
    const token = 'tok_0123456789abcdefghijklmnopqrstuvwxyz'; // 40 chars

    it('env = allowlist + env file + CI=1, Atlas variables winning', async () => {
        process.env['GH_TOKEN'] = 'runner-own-token';
        setEnvFile({ path: '/p/env', env: { FOO: 'bar', CI: 'false' }, keys: ['CI', 'FOO'], warnings: [] });
        const res = await run('echo "foo=$FOO ci=$CI gh=${GH_TOKEN:-none}"');
        expect(res).toMatchObject({ kind: 'pass', output: 'foo=bar ci=1 gh=none' });
    });

    it('a token straddling the 4000-char tail cut is masked, not half shown; the step logs hold *** too', async () => {
        setEnvFile({ path: '/p/env', env: { CMD_TOKEN: token }, keys: ['CMD_TOKEN'], warnings: [] });
        // The token starts 20 chars before the last 4000: cut first, half of it would show.
        const res = await run(`printf '%s' "$CMD_TOKEN"; printf 'y%.0s' $(seq 1 3980); exit 1`, { log: { step_id: 'tok', step_label: 'Tok' } });
        if (res.kind === 'unavailable') throw new Error(res.reason);
        expect(res.output).toHaveLength(3983);
        expect(res.output.startsWith('***y')).toBe(true);
        expect(res.output).not.toContain('abcdefghijklmnopqrstuvwxyz');
        const cwd = join(workspace, 'worktrees', repo.id, 'cmd');
        const log = readFileSync(join(cwd, '.atlas', 'checks', 'tok.log'), 'utf8');
        expect(log).toContain('***y');
        expect(log).not.toContain(token);
        expect(readFileSync(res.log_path ?? '', 'utf8')).not.toContain(token);
    });

    it('a token straddling the 8 MB head drop is masked', async () => {
        setEnvFile({ path: '/p/env', env: { CMD_TOKEN: token }, keys: ['CMD_TOKEN'], warnings: [] });
        // 1 000 000 x + 40-char token + 8 388 598 z: a plain 8 MB (8 388 608) cut would start 30 chars into the token.
        const res = await run(`head -c 1000000 /dev/zero | tr '\\0' x; printf '%s' "$CMD_TOKEN"; head -c 8388598 /dev/zero | tr '\\0' z; exit 1`);
        if (res.kind === 'unavailable') throw new Error(res.reason);
        expect(res.output.endsWith('z')).toBe(true);
        // The kept head is past the 1 MB log, so the proof is the cut count: the token was counted as `***`
        // (masked before the drop), 9 388 601 printed characters, not 9 388 638.
        const log = readFileSync(res.log_path ?? '', 'utf8');
        expect(Number(/\[… (\d+) characters cut …\]/.exec(log)?.[1])).toBe(9_388_601 - 1024 * 1024);
    }, 60_000);
});

describe.skipIf(isWin)('command.run step outputs and run variables (protocol 7)', () => {
    afterEach(() => setEnvFile({ path: '', env: {}, keys: [], warnings: [] }));

    it('returns KEY=value lines written to $ATLAS_OUTPUT as outputs', async () => {
        const res = await run('echo a=1 >> "$ATLAS_OUTPUT"; echo "bad line" >> "$ATLAS_OUTPUT"; echo ok');
        expect(res).toMatchObject({ kind: 'pass', outputs: { a: '1' } });
    });

    it('returns outputs on a failing command too, and none when nothing was written', async () => {
        expect(await run('echo b=2 >> "$ATLAS_OUTPUT"; exit 3')).toMatchObject({ kind: 'fail', outputs: { b: '2' } });
        expect(await run('echo quiet')).not.toHaveProperty('outputs');
    });

    it('applies the payload env (run variables) without letting it replace Atlas’s own variables', async () => {
        const res = await run('echo "[$ATLAS_VAR_BUILD_STATUS][$CI]"; echo "x=$ATLAS_OUTPUT" >> "$ATLAS_OUTPUT"', { env: { ATLAS_VAR_BUILD_STATUS: 'green', CI: '0', ATLAS_OUTPUT: '/tmp/hijack' } });
        expect(res).toMatchObject({ kind: 'pass', output: '[green][1]' });
        expect(res.kind !== 'unavailable' && res.outputs?.['x']).not.toBe('/tmp/hijack');
    });

    it('masks redact values and env-file values in outputs', async () => {
        const tok = 'zyxwvutsrqponmlkjihgfedcba';
        setEnvFile({ path: '/p/env', env: { OUT_TOKEN: tok }, keys: ['OUT_TOKEN'], warnings: [] });
        const res = await run('echo "s=pre-sup3rsecret-post" >> "$ATLAS_OUTPUT"; echo "t=$OUT_TOKEN" >> "$ATLAS_OUTPUT"', { redact: ['sup3rsecret'] });
        expect(res).toMatchObject({ kind: 'pass', outputs: { s: 'pre-***-post', t: '***' } });
    });

    it('a command that deletes its own output file and script still passes, with no outputs', async () => {
        const res = await run('rm -f "$ATLAS_OUTPUT" "$0"; echo done');
        expect(res).toMatchObject({ kind: 'pass', output: 'done' });
        expect(res).not.toHaveProperty('outputs');
    });

    it('removes its output file when the command ends', async () => {
        const res = await run('echo "p=$ATLAS_OUTPUT" >> "$ATLAS_OUTPUT"');
        const path = res.kind !== 'unavailable' ? res.outputs?.['p'] : undefined;
        expect(path).toBeTruthy();
        expect(existsSync(path ?? '')).toBe(false);
    });
});
