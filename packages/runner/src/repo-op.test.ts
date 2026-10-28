import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IRunnerRepo } from '@atlas/shared';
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
