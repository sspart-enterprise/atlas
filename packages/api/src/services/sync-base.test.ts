// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { syncWithBase, unfinishedMerge, type GitRun } from './sync-base.js';

const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Atlas Test',
    GIT_AUTHOR_EMAIL: 'test@atlas.local',
    GIT_COMMITTER_NAME: 'Atlas Test',
    GIT_COMMITTER_EMAIL: 'test@atlas.local',
    GIT_CONFIG_NOSYSTEM: '1',
};

function gitIn(dir: string): GitRun {
    return (args) =>
        new Promise((resolve) => {
            execFile('git', ['-C', dir, ...args], { env }, (err, stdout, stderr) => {
                const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
                resolve({ code, stdout: String(stdout), stderr: String(stderr) });
            });
        });
}

async function must(git: GitRun, args: string[]): Promise<string> {
    const r = await git(args);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
}

let root: string;
let remote: string;
let clone: string;
let other: string;
let git: GitRun;
let otherGit: GitRun;
const out = (args: string[]) => must(git, args);

async function commitFile(g: GitRun, dir: string, file: string, body: string, msg: string) {
    writeFileSync(join(dir, file), body);
    await must(g, ['add', file]);
    await must(g, ['commit', '-m', msg]);
}

/** Moves main on the remote via a second clone. */
async function advanceMain(file: string, body: string) {
    await must(otherGit, ['pull', '--ff-only', 'origin', 'main']);
    await commitFile(otherGit, other, file, body, `main: ${file}`);
    await must(otherGit, ['push', 'origin', 'main']);
}

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'atlas-sync-base-'));
    remote = join(root, 'remote.git');
    clone = join(root, 'clone');
    other = join(root, 'other');
    const rootGit = gitIn(root);
    await must(rootGit, ['init', '--bare', '-b', 'main', remote]);
    await must(rootGit, ['clone', remote, other]);
    otherGit = gitIn(other);
    await must(otherGit, ['checkout', '-b', 'main']);
    await commitFile(otherGit, other, 'a.txt', 'base\n', 'init');
    await must(otherGit, ['push', '-u', 'origin', 'main']);
    await must(rootGit, ['clone', remote, clone]);
    git = gitIn(clone);
    await must(git, ['checkout', '-b', 'atlas/wf/T-1']);
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

describe('syncWithBase', () => {
    it('a) default branch unchanged: ok, merged false, HEAD unchanged', async () => {
        await commitFile(git, clone, 'b.txt', 'task\n', 'task');
        const headBefore = await out(['rev-parse', 'HEAD']);
        const r = await syncWithBase(git, 'main');
        expect(r).toEqual({ ok: true, merged: false });
        expect(await out(['rev-parse', 'HEAD'])).toBe(headBefore);
    });

    it('b) default branch moved, no overlap: ok, merged true, both files present, HEAD has two parents', async () => {
        await commitFile(git, clone, 'b.txt', 'task\n', 'task');
        await advanceMain('c.txt', 'main\n');
        const r = await syncWithBase(git, 'main');
        expect(r).toEqual({ ok: true, merged: true });
        expect(existsSync(join(clone, 'b.txt'))).toBe(true);
        expect(existsSync(join(clone, 'c.txt'))).toBe(true);
        const parents = (await out(['rev-list', '--parents', '-n', '1', 'HEAD'])).split(' ');
        expect(parents).toHaveLength(3);
    });

    it('c) conflict: ok false, conflicts ["a.txt"], and the checkout is clean', async () => {
        await commitFile(git, clone, 'a.txt', 'task side\n', 'task');
        await advanceMain('a.txt', 'main side\n');
        const headBefore = await out(['rev-parse', 'HEAD']);
        const r = await syncWithBase(git, 'main');
        expect(r).toEqual({ ok: false, conflicts: ['a.txt'], detail: expect.any(String) });
        expect(await out(['status', '--porcelain'])).toBe('');
        expect(existsSync(join(clone, '.git', 'MERGE_HEAD'))).toBe(false);
        expect(await out(['rev-parse', 'HEAD'])).toBe(headBefore);
    });

    it('d) fetch fails (remote folder removed): ok false, conflicts [], detail carries git stderr', async () => {
        rmSync(remote, { recursive: true, force: true });
        const headBefore = await out(['rev-parse', 'HEAD']);
        const r = await syncWithBase(git, 'main');
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.conflicts).toEqual([]);
        expect(r.detail).toMatch(/remote\.git|repository/i);
        expect(r.detail.length).toBeLessThanOrEqual(300);
        expect(await out(['rev-parse', 'HEAD'])).toBe(headBefore);
    });

    it('e) the branch is behind only (no own commits): fast-forwards, merged true, one parent', async () => {
        await advanceMain('c.txt', 'main\n');
        const r = await syncWithBase(git, 'main');
        expect(r).toEqual({ ok: true, merged: true });
        expect(await out(['rev-parse', 'HEAD'])).toBe(await out(['rev-parse', 'origin/main']));
        const parents = (await out(['rev-list', '--parents', '-n', '1', 'HEAD'])).split(' ');
        expect(parents).toHaveLength(2);
    });

    it('f) merge fails for a non-conflict reason: ok false, conflicts [], detail from merge stderr', async () => {
        await advanceMain('c.txt', 'main\n');
        writeFileSync(join(clone, 'c.txt'), 'untracked local\n');
        const headBefore = await out(['rev-parse', 'HEAD']);
        const r = await syncWithBase(git, 'main');
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.conflicts).toEqual([]);
        expect(r.detail).toMatch(/untracked|overwritten/i);
        expect(await out(['rev-parse', 'HEAD'])).toBe(headBefore);
    });

    it('g) a base that looks like an option is refused before any git runs', async () => {
        const calls: string[][] = [];
        const r = await syncWithBase(async (args) => {
            calls.push(args);
            return { code: 0, stdout: '', stderr: '' };
        }, '--upload-pack=touch /tmp/x');
        expect(r).toEqual({ ok: false, conflicts: [], detail: 'invalid default branch name "--upload-pack=touch /tmp/x"' });
        expect(calls).toEqual([]);
    });

    it('h) a checkout git cannot read (rev-parse fails) is reported, not merged', async () => {
        const r = await syncWithBase(gitIn(join(root, 'missing')), 'main');
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.conflicts).toEqual([]);
        expect(r.detail).toMatch(/cannot change to|not a git repository|no such file/i);
    });

    it('i) a fetch error never carries credentials embedded in the remote URL', async () => {
        // Built in parts so the secret scanner does not flag a fake credential.
        await must(git, ['remote', 'set-url', 'origin', 'https://x-access-token:' + 's3cr3t-token' + '@127.0.0.1:1/o/r.git']);
        const r = await syncWithBase(git, 'main');
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.detail).toContain('127.0.0.1');
        expect(r.detail).not.toContain('s3cr3t-token');
        expect(r.detail).not.toContain('x-access-token');
    });

    it('j) with no git identity configured, the merge commit is authored by Atlas', async () => {
        await commitFile(git, clone, 'b.txt', 'task\n', 'task');
        await advanceMain('c.txt', 'main\n');
        const home = join(root, 'home');
        mkdirSync(home);
        const bare: NodeJS.ProcessEnv = { PATH: process.env['PATH'], HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'none'),
            GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.useConfigOnly', GIT_CONFIG_VALUE_0: 'true' };
        const noIdentity: GitRun = (args) =>
            new Promise((resolve) => {
                execFile('git', ['-C', clone, ...args], { env: bare }, (err, stdout, stderr) => {
                    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
                });
            });
        const r = await syncWithBase(noIdentity, 'main');
        expect(r).toEqual({ ok: true, merged: true });
        expect(await out(['log', '-1', '--format=%an <%ae>|%cn <%ce>'])).toBe('Atlas <atlas@localhost>|Atlas <atlas@localhost>');
    });

    it('k) an identity that is configured is kept for the merge commit', async () => {
        await commitFile(git, clone, 'b.txt', 'task\n', 'task');
        await advanceMain('c.txt', 'main\n');
        await syncWithBase(git, 'main');
        expect(await out(['log', '-1', '--format=%an <%ae>'])).toBe('Atlas Test <test@atlas.local>');
    });
});

describe('unfinishedMerge', () => {
    async function conflicted() {
        await commitFile(git, clone, 'a.txt', 'task side\n', 'task');
        await advanceMain('a.txt', 'main side\n');
        await must(git, ['fetch', 'origin', 'main']);
        expect((await git(['merge', 'origin/main'])).code).not.toBe(0);
    }

    it('a) a clean checkout, or a finished clean merge, is fine', async () => {
        await commitFile(git, clone, 'b.txt', 'task\n', 'task');
        expect(await unfinishedMerge(git, 'main')).toBeNull();
        await advanceMain('c.txt', 'main\n');
        await syncWithBase(git, 'main');
        expect(await unfinishedMerge(git, 'main')).toBeNull();
    });

    it('b) a conflicted merge left as is names the unresolved files', async () => {
        await conflicted();
        expect(await unfinishedMerge(git, 'main')).toBe('unresolved conflicts in a.txt');
    });

    it('c) resolved and staged but not committed: the merge is still in progress', async () => {
        await conflicted();
        writeFileSync(join(clone, 'a.txt'), 'both\n');
        await must(git, ['add', 'a.txt']);
        expect(await unfinishedMerge(git, 'main')).toBe('a merge is in progress');
    });

    it('d) markers staged, or committed, are caught', async () => {
        await conflicted();
        await must(git, ['add', 'a.txt']);
        expect(await unfinishedMerge(git, 'main')).toBe('a merge is in progress');
        await must(git, ['commit', '--no-edit']);
        expect(await unfinishedMerge(git, 'main')).toBe('conflict markers left in a.txt');
    });

    it('e) a missing origin/<base> is not mistaken for markers', async () => {
        expect(await unfinishedMerge(git, 'no-such-branch')).toBeNull();
    });
});
