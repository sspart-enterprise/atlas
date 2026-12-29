// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IAgentRunPayload, IRunnerCheckoutRef } from '@atlas/shared';
import { runAgent } from './agent-run.js';
import { runCommand } from './command.js';
import { loadConfig, saveConfig } from './config.js';
import { gitOp, prepareCheckout } from './git.js';
import { checkoutLayout } from './layout.js';
import { startMcpProxy } from './mcp-proxy.js';

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-test-'));
const origin = join(root, 'origin');
const workspace = join(root, 'ws');

function g(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

beforeAll(() => {
    mkdirSync(origin, { recursive: true });
    g(origin, 'init', '-q', '-b', 'main');
    writeFileSync(join(origin, 'README.md'), '# sample\n');
    g(origin, 'add', '-A');
    g(origin, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    process.env['GIT_AUTHOR_NAME'] = 'Runner Test';
    process.env['GIT_AUTHOR_EMAIL'] = 'runner@test';
    process.env['GIT_COMMITTER_NAME'] = 'Runner Test';
    process.env['GIT_COMMITTER_EMAIL'] = 'runner@test';
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const ref: IRunnerCheckoutRef = {
    run_id: 'run-1',
    repos: [{ id: 'repo-1', name: 'sample', url: origin, default_branch: 'main' }],
    branch: 'atlas/wf/T-1',
};

describe('checkout layout', () => {
    it('puts one repo at its own folder and several side by side in a workspace', () => {
        expect(checkoutLayout('/w', ref).workspace).toBeNull();
        const multi = checkoutLayout('/w', { ...ref, repos: [...ref.repos, { id: 'repo-2', name: 'other', url: 'x', default_branch: 'main' }] });
        expect(multi.workspace).not.toBeNull();
        expect(multi.paths['repo-2']?.endsWith('other')).toBe(true);
    });
});

describe('git jobs', () => {
    it('clones lazily, checks out the branch, commits, detects changes, pushes and cleans up', async () => {
        const lines: string[] = [];
        const first = await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, (l) => lines.push(l));
        expect(first.freshly_created).toBe(true);
        expect(g(first.cwd, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('atlas/wf/T-1');
        expect(lines.some((l) => l.includes('cloning'))).toBe(true);

        // Atlas's own files never reach a commit.
        mkdirSync(join(first.cwd, '.atlas'), { recursive: true });
        writeFileSync(join(first.cwd, '.atlas', 'current-task.md'), 'x');
        expect(await gitOp(workspace, { ...ref, repo_id: 'repo-1', op: 'hasChanges', base: 'main' })).toEqual({ changed: false });
        writeFileSync(join(first.cwd, 'feature.txt'), 'work\n');
        const committed = await gitOp(workspace, { ...ref, repo_id: 'repo-1', op: 'commitPending', message: 'leftovers' });
        expect(committed.message).toBe('committed leftover changes');
        expect(g(first.cwd, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('feature.txt');
        expect(await gitOp(workspace, { ...ref, repo_id: 'repo-1', op: 'hasChanges', base: 'main' })).toEqual({ changed: true });

        // A second prepare reuses the checkout and rebases it.
        const again = await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: 'more' }, () => undefined);
        expect(again.freshly_created).toBe(false);

        const pushed = await gitOp(workspace, { ...ref, repo_id: 'repo-1', op: 'push', target: 'atlas/wf/T-1' });
        expect(pushed.pushed).toBe(true);
        expect(g(origin, 'branch', '--list', 'atlas/wf/T-1').trim()).toContain('atlas/wf/T-1');

        await gitOp(workspace, { ...ref, repo_id: 'repo-1', op: 'cleanup' });
        expect(existsSync(first.cwd)).toBe(false);
    });
});

describe('command job', () => {
    it('reports pass and fail with the log under .atlas/checks and masks secrets', async () => {
        await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, () => undefined);
        const log = { step_id: 'check-tests', step_label: 'Tests' };
        const pass = await runCommand(workspace, { ...ref, repo_id: 'repo-1', command: 'echo token-SECRET1', timeout_ms: 60_000, redact: ['token-SECRET1'], log }, new AbortController().signal);
        expect(pass.kind).toBe('pass');
        if (pass.kind === 'unavailable') throw new Error('unexpected');
        expect(pass.output).toContain('***');
        expect(pass.output).not.toContain('token-SECRET1');
        expect(pass.log_path && readFileSync(pass.log_path, 'utf8')).toContain('verdict: pass');
        const fail = await runCommand(workspace, { ...ref, repo_id: 'repo-1', command: 'exit 3', timeout_ms: 60_000, redact: [], log }, new AbortController().signal);
        expect(fail.kind).toBe('fail');
        expect(fail.kind !== 'unavailable' && fail.exit_code).toBe(3);
        expect(existsSync(join(checkoutLayout(workspace, ref).cwd, '.atlas', 'checks', 'tests.log'))).toBe(true);
        const none = await runCommand(workspace, { ...ref, repo_id: 'repo-1', command: '  ', timeout_ms: 1, redact: [], log }, new AbortController().signal);
        expect(none.kind).toBe('unavailable');
    });
});

describe('agent job (simulated)', () => {
    it('stages the bundle, streams lines and ends with an outcome block that ticks the checklist', async () => {
        await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, () => undefined);
        const payload: IAgentRunPayload = {
            run_id: 'agent-run-1',
            agent: { id: 'agent-coder', slug: 'coder', cli: 'claude', model: 'sonnet', effort: null },
            item_attached: true,
            checkout: ref,
            bundle: { '.atlas/current-task.md': '# Task\n' },
            home_files: {},
            setup: [],
            redact: [],
            run_token: 'atr_x',
            checklist_ids: [7],
        };
        const lines: string[] = [];
        const result = await runAgent(
            { workspace, proxyUrl: 'http://127.0.0.1:1', aiEnabled: false, onLine: (_s, l) => lines.push(l), signal: new AbortController().signal },
            payload,
        );
        expect(readFileSync(join(checkoutLayout(workspace, ref).cwd, '.atlas', 'current-task.md'), 'utf8')).toBe('# Task\n');
        expect(lines).toHaveLength(5);
        expect('exit' in result && result.exit).toBe(0);
        expect('output' in result && result.output).toContain('- id: 7\n    passed: true');
    });
});

describe('config', () => {
    it('saves the token readable by its owner only', () => {
        process.env['ATLAS_RUNNER_HOME'] = join(root, 'home');
        const file = saveConfig({ url: 'http://x', name: 'laptop', runner_id: 'r1', token: 'atrn_t', workspace, proxy_port: 4500 });
        expect(loadConfig('laptop').token).toBe('atrn_t');
        if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
        expect(() => loadConfig('nope')).toThrow(/not configured/);
    });
});

describe('MCP + API proxy', () => {
    it('forwards only requests that carry a live run token', async () => {
        const seen: string[] = [];
        const { createServer } = await import('node:http');
        const upstream = createServer((req, res) => {
            seen.push(`${req.method} ${req.url} ${req.headers['authorization']}`);
            res.setHeader('content-type', 'application/json');
            res.end('{"ok":true}');
        });
        await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
        const port = (upstream.address() as { port: number }).port;
        const proxy = await startMcpProxy(`http://127.0.0.1:${port}`, 0);
        try {
            const denied = await fetch(`${proxy.url}/api/tasks`, { headers: { authorization: 'Bearer atr_live' } });
            expect(denied.status).toBe(401);
            proxy.allow('atr_live');
            const ok = await fetch(`${proxy.url}/api/tasks?x=1`, { headers: { authorization: 'Bearer atr_live' } });
            expect(ok.status).toBe(200);
            expect(seen).toEqual(['GET /api/tasks?x=1 Bearer atr_live']);
            proxy.revoke('atr_live');
            expect((await fetch(`${proxy.url}/api/tasks`, { headers: { authorization: 'Bearer atr_live' } })).status).toBe(401);
        } finally {
            await proxy.close();
            upstream.close();
        }
    });
});
