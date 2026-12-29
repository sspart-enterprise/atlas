// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IRunnerCheckoutRef, IRunnerRepo } from '@atlas/shared';
import { gitOp, prepareCheckout } from './git.js';
import { clonePath } from './layout.js';
import { localRpc } from './local-rpc.js';
import { promptOneshot } from './oneshot.js';
import { repoOp } from './repo-op.js';
import { readTranscript } from './terminal.js';

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-p4-'));
const origin = join(root, 'origin');
const workspace = join(root, 'ws');
const repo: IRunnerRepo = { id: 'repo-1', name: 'sample', url: origin, default_branch: 'main' };

function g(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

beforeAll(() => {
    mkdirSync(origin, { recursive: true });
    g(origin, 'init', '-q', '-b', 'main');
    writeFileSync(join(origin, 'README.md'), '# sample\n');
    g(origin, 'add', '-A');
    g(origin, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('local.rpc', () => {
    it('lists, stats and joins folders on this machine', async () => {
        mkdirSync(join(root, 'pick', 'b-dir'), { recursive: true });
        mkdirSync(join(root, 'pick', 'a-dir'), { recursive: true });
        mkdirSync(join(root, 'pick', '.hidden'), { recursive: true });
        writeFileSync(join(root, 'pick', 'file.txt'), 'x');
        const opener = async () => 'nothing';

        const list = await localRpc(workspace, { op: 'fs.list', path: join(root, 'pick') }, opener);
        expect(list).toMatchObject({ path: join(root, 'pick'), parent: root, entries: [{ name: 'a-dir' }, { name: 'b-dir' }] });
        await expect(localRpc(workspace, { op: 'fs.list', path: join(root, 'missing') }, opener)).rejects.toThrow('Path not found');
        expect(await localRpc(workspace, { op: 'fs.stat', path: join(root, 'pick', 'file.txt') }, opener)).toMatchObject({ exists: true, is_directory: false });
        expect(await localRpc(workspace, { op: 'fs.join', base: root, name: 'pick' }, opener)).toEqual({ path: join(root, 'pick') });
        expect(await localRpc(workspace, { op: 'fs.home' }, opener)).toEqual({ path: homedir() });
    });

    it('reveals a repo only once this runner has cloned it', async () => {
        const opened: string[] = [];
        const opener = async (p: string) => {
            opened.push(p);
            return 'File Explorer';
        };
        await expect(localRpc(workspace, { op: 'reveal', repo_id: repo.id }, opener)).rejects.toThrow(/not cloned on this runner/);
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'p4-reveal' };
        await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, () => undefined);
        expect(await localRpc(workspace, { op: 'reveal', repo_id: repo.id }, opener)).toEqual({ path: clonePath(workspace, repo), opened_in: 'File Explorer' });
        expect(opened).toEqual([clonePath(workspace, repo)]);
    });
});

describe('git.op exec', () => {
    it('runs any git argv in the checkout and reports a non-zero exit instead of throwing', async () => {
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'p4-exec' };
        const { cwd } = await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, () => undefined);
        writeFileSync(join(cwd, 'new.txt'), 'hello');
        const status = await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'exec', args: ['status', '--porcelain', '-z', '--untracked-files=all'] });
        expect(status.code).toBe(0);
        expect(Buffer.from(status.stdout_b64 ?? '', 'base64').toString('utf8')).toContain('?? new.txt');
        const missing = await gitOp(workspace, { ...ref, repo_id: repo.id, op: 'exec', args: ['rev-parse', '--verify', '--quiet', 'refs/heads/nope'] });
        expect(missing.code).not.toBe(0);
    });
});

describe('repo.op (agent-test workspace)', () => {
    it('opens a detached checkout, collects the diff without Atlas files, and deletes it', async () => {
        const opened = (await repoOp(workspace, { op: 'testOpen', repo, run_id: 'test-run-1' }, () => undefined)) as { path: string; base_sha: string };
        expect(existsSync(join(opened.path, 'README.md'))).toBe(true);
        expect(g(opened.path, 'rev-parse', 'HEAD').trim()).toBe(opened.base_sha);
        writeFileSync(join(opened.path, 'README.md'), '# changed\n');
        mkdirSync(join(opened.path, '.atlas'), { recursive: true });
        writeFileSync(join(opened.path, '.atlas', 'constitution.md'), 'staged by atlas');

        const evidence = await repoOp(workspace, { op: 'testCollect', path: opened.path, base_sha: opened.base_sha }, () => undefined);
        expect(evidence).toMatchObject({ base_sha: opened.base_sha, files_changed: ['README.md'] });
        expect((evidence as { diff: string }).diff).toContain('+# changed');
        expect(existsSync(opened.path)).toBe(false);
    });

    it('runs the check script over the evidence files', async () => {
        const passed = await repoOp(workspace, { op: 'testScript', body_sh: 'grep -q menu reply.txt', evidence: { 'reply.txt': 'the menu' } }, () => undefined);
        expect(passed).toEqual({ kind: 'passed' });
        const failed = await repoOp(workspace, { op: 'testScript', body_sh: 'echo nope; exit 3', evidence: { 'reply.txt': '' } }, () => undefined);
        expect(failed).toEqual({ kind: 'failed', output: 'nope' });
    });
});

describe('prompt.oneshot', () => {
    it('asks nothing when AI is off on the runner', async () => {
        expect(await promptOneshot({ prompt: 'hi', cli: 'claude', model: 'haiku', format: 'text' }, false, new AbortController().signal)).toEqual({ simulated: true });
    });
});

describe('terminal transcript', () => {
    it('finds no transcript without a CLI session id or a cwd', () => {
        expect(readTranscript('claude', null, root)).toBeNull();
        expect(readTranscript('claude', 'no-such-session', null)).toBeNull();
        expect(readTranscript('copilot', 'no-such-session', null)).toBeNull();
    });
});
