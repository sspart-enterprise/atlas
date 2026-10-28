import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as ChildProcess from 'node:child_process';
import type { IRunnerCheckoutRef, IRunnerRepo } from '@atlas/shared';

// Real git against a bare "remote" in the temp folder; only `gh` is faked.

const h = vi.hoisted(() => ({ gh: [] as Array<(args: string[]) => Promise<{ stdout: string; stderr: string }>>, ghCalls: [] as string[][] }));

vi.mock('node:child_process', async (importOriginal) => {
    const real = await importOriginal<typeof ChildProcess>();
    const { promisify } = await import('node:util');
    const realAsync = promisify(real.execFile) as (file: string, args: string[], opts: unknown) => Promise<unknown>;
    const execFile = Object.assign((...a: Parameters<typeof real.execFile>) => real.execFile(...a), {
        [promisify.custom]: (file: string, args: string[], opts: unknown) => {
            if (file !== 'gh') return realAsync(file, args, opts);
            h.ghCalls.push(args);
            const next = h.gh.shift();
            return next ? next(args) : Promise.reject(new Error('unexpected gh call'));
        },
    });
    return { ...real, execFile };
});

const { gitOp, prepareCheckout, withRepoLock } = await import('./git.js');
const { checkoutLayout, clonePath } = await import('./layout.js');

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-git-'));
const remote = join(root, 'remote.git');
const seed = join(root, 'seed');
const workspace = join(root, 'ws');
const repo: IRunnerRepo = { id: 'repo-1', name: 'sample', url: remote, default_branch: 'main' };

function g(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

/** Someone else's commit on the remote, made through a separate clone. */
function pushFromElsewhere(branch: string, file: string, content: string): void {
    const other = mkdtempSync(join(root, 'other-'));
    execFileSync('git', ['clone', '-q', remote, other]);
    g(other, 'checkout', '-q', '-B', branch, `origin/${branch}`);
    writeFileSync(join(other, file), content);
    g(other, 'add', '-A');
    g(other, 'commit', '-q', '-m', `elsewhere ${file}`);
    g(other, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
}

beforeAll(() => {
    process.env['GIT_AUTHOR_NAME'] = 'Runner Test';
    process.env['GIT_AUTHOR_EMAIL'] = 'runner@test';
    process.env['GIT_COMMITTER_NAME'] = 'Runner Test';
    process.env['GIT_COMMITTER_EMAIL'] = 'runner@test';
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    mkdirSync(seed, { recursive: true });
    g(seed, 'init', '-q', '-b', 'main');
    writeFileSync(join(seed, 'README.md'), 'line one\n');
    g(seed, 'add', '-A');
    g(seed, 'commit', '-q', '-m', 'init');
    g(seed, 'remote', 'add', 'origin', remote);
    g(seed, 'push', '-q', 'origin', 'main');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const prep = (ref: IRunnerCheckoutRef, over: { push_upstream?: boolean; commit_message?: string | null } = {}, log: (l: string) => void = () => undefined) =>
    prepareCheckout(workspace, { ...ref, push_upstream: over.push_upstream ?? false, commit_message: over.commit_message ?? null }, log);

describe('checkout.prepare', () => {
    it('publishes a new branch upstream, reuses a local branch and checks out a remote one', async () => {
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'feat/up' };
        await prep(ref, { push_upstream: true });
        expect(g(remote, 'branch', '--list', 'feat/up')).toContain('feat/up');

        // A branch the clone already has locally.
        const clone = clonePath(workspace, repo);
        g(clone, 'branch', 'local-only', 'origin/main');
        const local = await prep({ ...ref, branch: 'local-only' });
        expect(g(local.cwd, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('local-only');

        // A branch only the remote has: checked out from it, and not pushed again.
        pushFromElsewhere('main', 'remote-file.txt', 'x');
        g(seed, 'fetch', '-q', 'origin');
        g(seed, 'push', '-q', 'origin', 'origin/main:refs/heads/remote-only');
        const lines: string[] = [];
        const fromRemote = await prep({ ...ref, branch: 'remote-only' }, { push_upstream: true }, (l) => lines.push(l));
        expect(existsSync(join(fromRemote.cwd, 'remote-file.txt'))).toBe(true);
        expect(lines.some((l) => l.includes('fetching'))).toBe(true);
    });

    it('says so when publishing the branch fails, and keeps the exclude file tidy', async () => {
        const hooked = join(root, 'hooked.git');
        execFileSync('git', ['clone', '-q', '--bare', remote, hooked]);
        writeFileSync(join(hooked, 'hooks', 'pre-receive'), '#!/bin/sh\necho "no pushes" >&2\nexit 1\n', { mode: 0o755 });
        const hookedRepo: IRunnerRepo = { id: 'repo-hooked', name: 'hooked', url: hooked, default_branch: 'main' };
        const lines: string[] = [];
        await prep({ run_id: 'r', repos: [hookedRepo], branch: 'nope' }, { push_upstream: true }, (l) => lines.push(l));
        expect(lines).toContain('hooked: could not publish nope yet');

        // A clone with no exclude file gets one; one without a trailing newline gets the missing lines on their own lines.
        const exclude = join(clonePath(workspace, hookedRepo), '.git', 'info', 'exclude');
        rmSync(exclude);
        await prep({ run_id: 'r', repos: [hookedRepo], branch: 'nope' });
        expect(readFileSync(exclude, 'utf8')).toBe('.atlas/\n.claude/commands/atlas-*\n.github/agents/atlas-*\n');
        writeFileSync(exclude, '.atlas/');
        await prep({ run_id: 'r', repos: [hookedRepo], branch: 'nope' });
        expect(readFileSync(exclude, 'utf8')).toBe('.atlas/\n.claude/commands/atlas-*\n.github/agents/atlas-*\n');
    });

    it('commits leftovers before rebasing and gives up cleanly on a conflict', async () => {
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'conflict' };
        const { cwd } = await prep(ref);
        writeFileSync(join(cwd, 'README.md'), 'mine\n');
        const lines: string[] = [];
        pushFromElsewhere('main', 'README.md', 'theirs\n');
        await expect(prep(ref, { commit_message: 'leftovers' }, (l) => lines.push(l))).rejects.toThrow(/could not rebase conflict onto origin\/main/);
        expect(lines).toContain('sample: committed leftover changes');
        expect(existsSync(join(cwd, '.git', 'rebase-merge'))).toBe(false);
        expect(g(cwd, 'status', '--porcelain').trim()).toBe('');
    });

    it('lays out several repos side by side and cleans the workspace up', async () => {
        const second: IRunnerRepo = { id: 'repo-2', name: 'second', url: remote, default_branch: 'main' };
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo, second], branch: 'multi' };
        const res = await prep(ref);
        expect(res.freshly_created).toBe(true);
        expect(existsSync(join(res.cwd, 'second', 'README.md'))).toBe(true);
        await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'cleanup' });
        expect(existsSync(res.cwd)).toBe(true);
        await gitOp(workspace, { ...ref, repo_id: second.id, op: 'cleanup' });
        expect(existsSync(res.cwd)).toBe(false);
        // Cleaning up what is already gone is fine.
        await gitOp(workspace, { ...ref, repo_id: second.id, op: 'cleanup' });
    });
});

describe('git.op', () => {
    it('pushes, says when nothing changed, and replays onto a branch someone else moved', async () => {
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'pushy' };
        const { cwd } = await prep(ref);
        writeFileSync(join(cwd, 'a.txt'), 'a');
        await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'commitPending', message: 'a' });
        expect(await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'push', target: 'pushy' })).toEqual({ pushed: true, already_up_to_date: false, message: null });
        expect(await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'push', target: 'pushy' })).toMatchObject({ pushed: false, already_up_to_date: true });

        pushFromElsewhere('pushy', 'b.txt', 'b');
        writeFileSync(join(cwd, 'c.txt'), 'c');
        await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'commitPending', message: 'c' });
        expect(await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'push', target: 'pushy' })).toMatchObject({ pushed: true });
        expect(g(remote, 'show', '--name-only', '--format=', 'pushy~1').trim()).toBe('b.txt');

        // Straight to the default branch: replayed onto origin/main.
        pushFromElsewhere('main', 'd.txt', 'd');
        expect(await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'push', target: 'main' })).toMatchObject({ pushed: true });
    });

    it('reports a push that cannot be replayed, and one that fails for another reason', async () => {
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'clash' };
        const { cwd } = await prep(ref);
        await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'push', target: 'clash' });
        pushFromElsewhere('clash', 'same.txt', 'theirs');
        writeFileSync(join(cwd, 'same.txt'), 'mine');
        await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'commitPending', message: 'mine' });
        const res = await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'push', target: 'clash' });
        expect(res).toMatchObject({ pushed: false, already_up_to_date: false });
        expect(res.message).toBeTruthy();
        expect(existsSync(join(cwd, '.git', 'rebase-merge'))).toBe(false);

        const lonely: IRunnerRepo = { id: 'repo-lonely', name: 'lonely', url: remote, default_branch: 'main' };
        const lonelyRef: IRunnerCheckoutRef = { run_id: 'r', repos: [lonely], branch: 'lonely' };
        await prep(lonelyRef);
        g(clonePath(workspace, lonely), 'remote', 'set-url', 'origin', join(root, 'gone.git'));
        const gone = await gitOp(workspace, { ...lonelyRef, repo_id: lonely.id, op: 'push', target: 'lonely' });
        expect(gone).toMatchObject({ pushed: false, already_up_to_date: false });
        expect(gone.message).toMatch(/gone\.git|repository/i);
    });

    it('commitPending reports a commit git refused, and does nothing without a checkout or changes', async () => {
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'hooked-commit' };
        const { cwd } = await prep(ref);
        expect(await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'commitPending', message: 'm' })).toEqual({ message: null });
        const hooks = join(clonePath(workspace, repo), '.git', 'hooks');
        writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho "hook says no" >&2\nexit 1\n', { mode: 0o755 });
        try {
            writeFileSync(join(cwd, 'x.txt'), 'x');
            const res = await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'commitPending', message: 'm' });
            expect(res.message).toMatch(/^could not commit leftover changes: .*hook says no/s);
        } finally {
            rmSync(join(hooks, 'pre-commit'));
        }
        expect(await gitOp(workspace, { ...ref, branch: 'never-prepared', repo_id: repo.id, op: 'commitPending', message: 'm' })).toEqual({ message: null });
        await expect(gitOp(workspace, { ...ref, repo_id: 'ghost', op: 'hasChanges', base: 'main' })).rejects.toThrow('Repo ghost is not part of this run');
        await expect(gitOp(workspace, { ...ref, branch: 'never-prepared', repo_id: repo.id, op: 'exec', args: ['status'] })).rejects.toThrow(/checkout is not on this runner/);
    });

    it('opens a PR with gh, updating the one that already exists', async () => {
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'pr-branch' };
        await prep(ref);
        const pr = { ...ref, repo_id: repo.id, op: 'openPr' as const, base: 'main', title: 'T', body: 'B' };

        h.gh.push(async () => ({ stdout: 'Creating pull request\nhttps://github.com/o/r/pull/1\n', stderr: '' }));
        expect(await gitOp(workspace, pr)).toEqual({ url: 'https://github.com/o/r/pull/1' });
        expect(h.ghCalls[0]).toEqual(['pr', 'create', '--base', 'main', '--head', 'pr-branch', '--title', 'T', '--body', 'B']);

        h.gh.push(
            async () => Promise.reject(Object.assign(new Error('x'), { stderr: 'a pull request for branch "pr-branch" already exists' })),
            async () => ({ stdout: '', stderr: '' }),
            async () => ({ stdout: 'https://github.com/o/r/pull/1\n', stderr: '' }),
        );
        expect(await gitOp(workspace, pr)).toEqual({ url: 'https://github.com/o/r/pull/1' });

        h.gh.push(async () => Promise.reject(Object.assign(new Error('x'), { stderr: Buffer.from('already exists') })), async () => Promise.reject(new Error('edit failed')));
        expect(await gitOp(workspace, pr)).toEqual({ url: null, message: 'edit failed' });

        h.gh.push(async () => Promise.reject(new Error('gh: not logged in')));
        expect(await gitOp(workspace, pr)).toEqual({ url: null, message: 'gh: not logged in' });

        h.gh.push(async () => ({ stdout: '', stderr: '' }));
        expect(await gitOp(workspace, pr)).toEqual({ url: '' });
    });
});

describe('git missing from PATH', () => {
    it('exec reports a git that cannot start as code -1, and a clone fails with the spawn error', async () => {
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'no-git' };
        const { cwd } = await prep(ref);
        const saved = { ...process.env };
        process.env['PATH'] = join(root, 'empty-bin');
        process.env['Path'] = join(root, 'empty-bin');
        try {
            const res = await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'exec', args: ['status'] });
            expect(res).toMatchObject({ code: -1, stdout_b64: '' });
            const fresh: IRunnerRepo = { id: 'repo-fresh', name: 'fresh', url: remote, default_branch: 'main' };
            await expect(prep({ run_id: 'r', repos: [fresh], branch: 'x' })).rejects.toThrow(/ENOENT/);
        } finally {
            process.env = saved;
        }
        expect(existsSync(cwd)).toBe(true);
    });
});

describe('repo lock', () => {
    it('runs the next job on a repo after one that failed', async () => {
        const order: string[] = [];
        const failed = withRepoLock('lock-1', async () => {
            order.push('first');
            throw new Error('boom');
        });
        const next = withRepoLock('lock-1', async () => {
            order.push('second');
            return 2;
        });
        await expect(failed).rejects.toThrow('boom');
        expect(await next).toBe(2);
        expect(order).toEqual(['first', 'second']);
        expect(checkoutLayout(workspace, { repos: [repo], branch: 'a/b:c' }).cwd.endsWith('a__b__c')).toBe(true);
    });
});
