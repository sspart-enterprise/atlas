// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IRunnerRepo } from '@atlas/shared';
import { setEnvFile } from './env-file.js';
import { repoOp } from './repo-op.js';

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-repo-op-'));
const origin = join(root, 'origin');
const empty = join(root, 'empty');
const workspace = join(root, 'ws');
const saved = { ...process.env };
const noLog = () => undefined;

function g(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

beforeAll(() => {
    mkdirSync(origin, { recursive: true });
    g(origin, 'init', '-q', '-b', 'main');
    writeFileSync(join(origin, 'README.md'), '# sample\n');
    g(origin, 'add', '-A');
    g(origin, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    mkdirSync(empty, { recursive: true });
    g(empty, 'init', '-q', '-b', 'main');
});
afterEach(() => {
    process.env = { ...saved };
    vi.useRealTimers();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('repo.op testOpen / testCollect', () => {
    it('falls back to HEAD for an unknown default branch and fails on a repo with no commit', async () => {
        const repo: IRunnerRepo = { id: 'r-dev', name: 'dev', url: origin, default_branch: 'develop' };
        const opened = (await repoOp(workspace, { op: 'testOpen', repo, run_id: 'run/1' }, noLog)) as { path: string; base_sha: string };
        expect(opened.path.endsWith('run_1')).toBe(true);
        expect(opened.base_sha).toBe(g(origin, 'rev-parse', 'HEAD').trim());

        // A big change is truncated in the evidence.
        writeFileSync(join(opened.path, 'big.txt'), `${'y'.repeat(100)}\n`.repeat(2_100));
        const evidence = (await repoOp(workspace, { op: 'testCollect', path: opened.path, base_sha: opened.base_sha }, noLog)) as { diff: string; diff_truncated?: boolean };
        expect(evidence.diff).toHaveLength(200_000);
        expect(evidence.diff_truncated).toBe(true);

        const bare: IRunnerRepo = { id: 'r-empty', name: 'empty', url: empty, default_branch: 'main' };
        await expect(repoOp(workspace, { op: 'testOpen', repo: bare, run_id: 'run-2' }, noLog)).rejects.toThrow(/no commit to check out/);
    });

    it('returns bare evidence for a folder that is gone, and the error for one that is not a checkout', async () => {
        expect(await repoOp(workspace, { op: 'testCollect', path: join(root, 'gone'), base_sha: 'abc' }, noLog)).toEqual({ base_sha: 'abc' });
        const plain = join(root, 'plain');
        mkdirSync(plain, { recursive: true });
        // Not inside any repo: GIT_CEILING_DIRECTORIES stops git from finding one above.
        process.env['GIT_CEILING_DIRECTORIES'] = root;
        const res = (await repoOp(workspace, { op: 'testCollect', path: plain, base_sha: 'abc' }, noLog)) as { collect_error?: string };
        expect(res.collect_error).toBeTruthy();
        expect(existsSync(plain)).toBe(false);
    });
});

describe('repo.op testScript', () => {
    it('reports a silent failure by its exit code and caps the output', async () => {
        expect(await repoOp(workspace, { op: 'testScript', body_sh: 'exit 5', evidence: {} }, noLog)).toEqual({ kind: 'failed', output: 'exited 5' });
        const loud = (await repoOp(workspace, { op: 'testScript', body_sh: 'for i in $(seq 1 400); do echo line-$i; done; exit 1', evidence: { '../escape.txt': 'x' } }, noLog)) as { output: string };
        expect(loud.output.length).toBeLessThanOrEqual(1_000);
        expect(existsSync(join(tmpdir(), 'escape.txt'))).toBe(false);
    });

    it('errors when bash is missing or the script runs past a minute', async () => {
        process.env['PATH'] = join(root, 'no-bin');
        process.env['Path'] = join(root, 'no-bin');
        expect(await repoOp(workspace, { op: 'testScript', body_sh: 'true', evidence: {} }, noLog)).toMatchObject({ kind: 'errored', reason: expect.stringMatching(/^could not run bash/) });
        process.env = { ...saved };

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const run = repoOp(workspace, { op: 'testScript', body_sh: 'sleep 30', evidence: {} }, noLog);
        await vi.advanceTimersByTimeAsync(61_000);
        expect(await run).toEqual({ kind: 'errored', reason: 'the script ran past 60s' });
    });
});

describe('repo.op testScript masking (W11 fix round I2)', () => {
    afterEach(() => setEnvFile({ path: '', env: {}, keys: [], warnings: [] }));

    it('an env value at the 1000-char cut is masked before the cut; a multi-byte value split across chunks still masks', async () => {
        setEnvFile({ path: '/p/env', env: { REPO_OP_TOKEN: 'tok-✓-repo-op-1234567890' }, keys: ['REPO_OP_TOKEN'], warnings: [] });
        // 990 chars, then the value straddles the 1000-char cut.
        const cut = (await repoOp(workspace, { op: 'testScript', body_sh: `printf '%0990d' 0; printf 'tok-✓-repo-op-1234567890'; exit 1`, evidence: {} }, noLog)) as { output: string };
        expect(cut.output).toBe(`${'0'.repeat(990)}***`);
        // Printed in two writes that split ✓ (3 bytes) between them.
        const split = (await repoOp(workspace, { op: 'testScript', body_sh: `printf 'a tok-\\xe2\\x9c'; sleep 0.1; printf '\\x93-repo-op-1234567890 b'; exit 1`, evidence: {} }, noLog)) as { output: string };
        expect(split.output).toBe('a *** b');
    });

    it.skipIf(process.platform === 'win32')('on Windows the script runs with the bash Git ships, else the one on PATH', async () => {
        const bin = join(root, 'fake-bin');
        const install = join(root, 'Git');
        mkdirSync(bin);
        mkdirSync(join(install, 'bin'), { recursive: true });
        writeFileSync(join(bin, 'git'), `#!/bin/sh\necho '${join(install, 'mingw64', 'libexec', 'git-core')}'\n`, { mode: 0o755 });
        writeFileSync(join(install, 'bin', 'bash.exe'), '#!/bin/sh\necho git-bash; exit 1\n', { mode: 0o755 });
        const check = () => repoOp(workspace, { op: 'testScript', body_sh: 'echo path-bash; exit 1', evidence: {} }, noLog);
        const realPlatform = process.platform;
        process.env['PATH'] = `${bin}:${saved['PATH']}`;
        Object.defineProperty(process, 'platform', { value: 'win32' });
        try {
            expect(await check()).toEqual({ kind: 'failed', output: 'git-bash' });
            rmSync(join(install, 'bin', 'bash.exe'));
            expect(await check()).toEqual({ kind: 'failed', output: 'path-bash' });
            process.env['PATH'] = join(root, 'no-bin');
            expect(await check()).toMatchObject({ kind: 'errored', reason: expect.stringMatching(/^could not run bash/) });
        } finally {
            Object.defineProperty(process, 'platform', { value: realPlatform });
        }
    });

    it('the script env carries the env file', async () => {
        setEnvFile({ path: '/p/env', env: { REPO_OP_FOO: 'bar' }, keys: ['REPO_OP_FOO'], warnings: [] });
        expect(await repoOp(workspace, { op: 'testScript', body_sh: 'echo "foo=$REPO_OP_FOO"; exit 1', evidence: {} }, noLog)).toEqual({ kind: 'failed', output: 'foo=bar' });
    });
});

describe('repo.op setupTest (W11 Task 6)', () => {
    const repo: IRunnerRepo = { id: 'r-setup', name: 'setup', url: origin, default_branch: 'main' };
    const run = (setup: string, id: string, redact: string[] = []) => {
        const lines: string[] = [];
        return repoOp(workspace, { op: 'setupTest', test_id: id, repo, setup, redact }, (l) => lines.push(l)).then((r) => ({ r, lines }));
    };

    it('runs the script in a throwaway checkout, streams masked lines, and returns no output', async () => {
        const script = process.platform === 'win32'
            ? 'if (Test-Path README.md) { "hello from $(Split-Path -Leaf $PWD)" }; "pw=s3cr3t-value"; exit 0'
            : 'test -f README.md && echo "hello from $(basename $PWD)"; echo "pw=s3cr3t-value"';
        const { r, lines } = await run(script, 'st/1', ['s3cr3t-value']);
        expect(r).toEqual({ kind: 'setup', ok: true, output: '', exit_code: 0, timed_out: false });
        expect(lines).toContain('hello from setup-st_1');
        expect(lines).toContain('pw=***');
        expect(lines.join('\n')).not.toContain('s3cr3t-value');
        expect(existsSync(join(workspace, 'tests', 'setup-st_1'))).toBe(false);
    });

    it('a non-zero exit reports its code', async () => {
        const { r } = await run('echo nope; exit 3', 'st-2');
        expect(r).toEqual({ kind: 'setup', ok: false, output: '', exit_code: 3, timed_out: false });
    });

    it('a script past the setup timeout is stopped and says so', async () => {
        process.env['ATLAS_SETUP_TIMEOUT_MS'] = '300';
        const { r, lines } = await run('sleep 10', 'st-3');
        expect(r).toEqual({ kind: 'setup', ok: false, output: '', exit_code: null, timed_out: true });
        expect(lines).toContain('[runner] the setup script ran past 0.3s and was stopped');
    });

    it.skipIf(process.platform === 'win32')('a shell that cannot start says why', async () => {
        // On "Windows" the script runs under powershell.exe, which is not on this machine's PATH.
        const realPlatform = process.platform;
        Object.defineProperty(process, 'platform', { value: 'win32' });
        try {
            const { r, lines } = await run('echo hi', 'st-4');
            expect(r).toMatchObject({ kind: 'setup', ok: false, exit_code: null, timed_out: false });
            expect(lines.some((l) => l.startsWith('[runner] could not start the setup script: ') && l.includes('ENOENT'))).toBe(true);
        } finally {
            Object.defineProperty(process, 'platform', { value: realPlatform });
        }
    });
});
