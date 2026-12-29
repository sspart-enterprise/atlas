// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IRunnerCheckoutRef, IRunnerRepo, IStepExecPayload, IWorkflowExtract, IWorkflowHttp } from '@atlas/shared';
import { setEnvFile } from './env-file.js';
import { prepareCheckout } from './git.js';
import { runStepExec } from './step-exec.js';

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-step-'));
const origin = join(root, 'origin');
const workspace = join(root, 'ws');
const repo: IRunnerRepo = { id: 'repo-1', name: 'sample', url: origin, default_branch: 'main' };
const ref: IRunnerCheckoutRef = { run_id: 'run-s', repos: [repo], branch: 'step' };
const isWin = process.platform === 'win32';

let cwd = '';
let server: Server;
let base = '';
const seen: Array<{ url: string; auth: string | undefined }> = [];
const bodies: string[] = [];

beforeAll(async () => {
    mkdirSync(origin, { recursive: true });
    const g = (...args: string[]) => execFileSync('git', ['-C', origin, ...args]);
    g('init', '-q', '-b', 'main');
    writeFileSync(join(origin, 'package.json'), JSON.stringify({ name: 'sample', version: '1.4.2' }));
    mkdirSync(join(origin, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(origin, 'node_modules', 'dep', 'package.json'), JSON.stringify({ version: '9.9.9' }));
    writeFileSync(join(origin, 'big.txt'), `version=7\n${'x'.repeat(1_100_000)}`);
    // A file whose name starts with `..` is still inside the repo.
    writeFileSync(join(origin, '..dotted.json'), JSON.stringify({ version: '3.0.0' }));
    g('add', '-A', '-f');
    g('-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    cwd = (await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, () => undefined)).cwd;

    server = createServer((req, res) => {
        seen.push({ url: req.url ?? '', auth: req.headers.authorization });
        let body = '';
        req.on('data', (c: Buffer) => (body += c.toString()));
        req.on('end', () => {
            bodies.push(body);
            if (req.url === '/redirect') {
                res.writeHead(302, { location: `${base}/landed` });
                res.end();
                return;
            }
            if (req.url === '/slow') return void setTimeout(() => res.end('late'), 3_000);
            if (req.url === '/empty') {
                res.writeHead(204);
                res.end();
                return;
            }
            if (req.url === '/big') {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ pad: 'p'.repeat(2_000_000), state: 'green' }));
                return;
            }
            res.writeHead(req.url === '/missing' ? 404 : 200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ state: 'green', echo: req.headers.authorization ?? '' }));
        });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
});

const extract = (spec: Partial<IWorkflowExtract>, over: Partial<IStepExecPayload> = {}) =>
    runStepExec(workspace, { ...ref, repo_id: repo.id, action: { kind: 'extract', spec: { file: 'package.json', mode: 'json', pattern: 'version', var: 'version', ...spec } }, ...over });

const http = (spec: Partial<IWorkflowHttp>, vars: Record<string, string> = {}, secrets: Record<string, string> = {}) =>
    runStepExec(workspace, { ...ref, repo_id: repo.id, action: { kind: 'http', spec: { method: 'GET', url: `${base}/ok`, ...spec }, vars, secrets } });

describe('step.exec extract', () => {
    it('reads a value out of a file in the run’s checkout', async () => {
        expect(await extract({})).toEqual({ kind: 'pass', vars: { version: '1.4.2' }, summary: 'version = 1.4.2 (from package.json)' });
    });

    it('never reads node_modules; a glob that matches nothing fails', async () => {
        expect(await extract({ file: '**/package.json' })).toMatchObject({ kind: 'pass', vars: { version: '1.4.2' } });
        expect(await extract({ file: 'nope/*.json' })).toEqual({ kind: 'fail', vars: {}, summary: 'no file matches nope/*.json' });
    });

    it('skips a file over 1 MiB and says so', async () => {
        expect(await extract({ file: 'big.txt', mode: 'regex', pattern: 'version=(\\d+)' })).toEqual({ kind: 'fail', vars: {}, summary: 'skipped 1 file over 1 MiB' });
    });

    it('reads a file whose name starts with ..', async () => {
        expect(await extract({ file: '..dotted.json' })).toEqual({ kind: 'pass', vars: { version: '3.0.0' }, summary: 'version = 3.0.0 (from ..dotted.json)' });
    });

    it('refuses a brace glob that expands out of the repo', async () => {
        expect(await extract({ file: '{..,x}/outside.json' })).toEqual({ kind: 'unavailable', reason: 'path leaves the repo' });
        expect(await extract({ file: '{.,x}./outside.json' })).toEqual({ kind: 'unavailable', reason: 'path leaves the repo' });
    });

    it('reads as usual under a job that is not cancelled', async () => {
        const payload: IStepExecPayload = { ...ref, repo_id: repo.id, action: { kind: 'extract', spec: { file: 'package.json', mode: 'json', pattern: 'version', var: 'v' } } };
        expect(await runStepExec(workspace, payload, new AbortController().signal)).toMatchObject({ kind: 'pass', vars: { v: '1.4.2' } });
    });

    it('stops when the job is cancelled', async () => {
        const ac = new AbortController();
        ac.abort();
        const payload: IStepExecPayload = { ...ref, repo_id: repo.id, action: { kind: 'extract', spec: { file: '*.json', mode: 'json', pattern: 'version', var: 'v' } } };
        expect(await runStepExec(workspace, payload, ac.signal)).toEqual({ kind: 'unavailable', reason: 'the step was stopped' });
    });

    it('refuses a path that leaves the repo, and a symlink pointing out of it', async () => {
        expect(await extract({ file: '../outside.json' })).toEqual({ kind: 'unavailable', reason: 'path leaves the repo' });
        writeFileSync(join(root, 'outside.json'), JSON.stringify({ version: 'leak' }));
        if (!isWin) symlinkSync(join(root, 'outside.json'), join(cwd, 'link.json'));
        expect(await extract({ file: 'link.json' })).toMatchObject({ kind: 'fail' });
    });

    it('passes over a dangling symlink and a directory the glob matches', async () => {
        mkdirSync(join(cwd, 'conf.d'));
        if (!isWin) symlinkSync(join(root, 'gone.json'), join(cwd, 'conf.json'));
        expect(await extract({ file: 'conf*' })).toEqual({ kind: 'fail', vars: {}, summary: `no json match for version in ${isWin ? '1 file' : '2 files'}` });
    });

    it.skipIf(isWin || process.getuid?.() === 0)('passes over a file it may not read', async () => {
        writeFileSync(join(cwd, 'locked.json'), JSON.stringify({ version: '9' }));
        chmodSync(join(cwd, 'locked.json'), 0o000);
        try {
            expect(await extract({ file: 'locked.json' })).toEqual({ kind: 'fail', vars: {}, summary: 'no json match for version in 1 file' });
        } finally {
            chmodSync(join(cwd, 'locked.json'), 0o644);
        }
    });

    it('is unavailable when the checkout is not on this runner', async () => {
        expect(await extract({}, { branch: 'never-prepared' })).toEqual({ kind: 'unavailable', reason: 'the checkout is not on this runner' });
        expect(await extract({}, { repo_id: 'other' })).toEqual({ kind: 'unavailable', reason: 'the checkout is not on this runner' });
    });
});

describe('step.exec http', () => {
    it('sends the request with its secret and reads the answer, masking the secret in everything returned', async () => {
        const secret = 'tok-' + 'abcdef123456';
        const res = await http({ url: `${base}/ok?b={{build}}`, headers: { authorization: 'Bearer {{secret:API}}' }, pick: { state: 'state', echo: 'echo' } }, { build: '42' }, { API: secret });
        expect(seen.at(-1)).toEqual({ url: '/ok?b=42', auth: `Bearer ${secret}` });
        expect(res).toMatchObject({ kind: 'pass', vars: { status: '200', state: 'green', echo: 'Bearer ***' } });
        expect(JSON.stringify(res)).not.toContain(secret);
    });

    it('sends a templated body', async () => {
        await http({ method: 'POST', url: `${base}/post`, body: '{"build":"{{build}}"}' }, { build: '7' });
        expect(bodies.at(-1)).toBe('{"build":"7"}');
    });

    it('routes a non-2xx answer to fail, and does not follow a redirect', async () => {
        expect(await http({ url: `${base}/missing` })).toMatchObject({ kind: 'fail', vars: { status: '404' } });
        const before = seen.length;
        expect(await http({ url: `${base}/redirect` })).toMatchObject({ kind: 'fail', vars: { status: '302' } });
        expect(seen.slice(before).map((s) => s.url)).toEqual(['/redirect']);
    });

    it('is unavailable for an unknown variable or secret, a timeout and a closed port', async () => {
        expect(await http({ url: `${base}/{{nope}}` })).toEqual({ kind: 'unavailable', reason: 'no value for `nope`' });
        expect(await http({ headers: { a: '{{secret:GONE}}' } })).toEqual({ kind: 'unavailable', reason: 'no value for `secret:GONE`' });
        expect(await http({ url: `${base}/slow`, timeout_s: 1 })).toEqual({ kind: 'unavailable', reason: 'the request timed out after 1s' });
        expect(await http({ url: 'http://127.0.0.1:1/' })).toMatchObject({ kind: 'unavailable', reason: expect.stringMatching(/^the request could not be made \(/) });
    });

    it('URL-encodes var values in the URL only', async () => {
        await http({ method: 'POST', url: `${base}/ok?q={{q}}`, body: '{{q}}' }, { q: 'a b&c=d' });
        expect(seen.at(-1)?.url).toBe('/ok?q=a%20b%26c%3Dd');
        expect(bodies.at(-1)).toBe('a b&c=d');
    });

    it('reads at most 1 MiB of the body: a pick on a larger one fails and says why', async () => {
        const res = await http({ url: `${base}/big`, pick: { state: 'state' } });
        expect(res).toMatchObject({ kind: 'fail', vars: { status: '200' }, summary: expect.stringContaining('the body is over 1 MiB, so nothing was picked from it') });
        expect((res as { vars: Record<string, string> }).vars['body']).toHaveLength(4096);
        expect(await http({ url: `${base}/big` })).toMatchObject({ kind: 'pass', vars: { status: '200' } });
    });

    it('reads an answer with no body', async () => {
        expect(await http({ url: `${base}/empty` })).toMatchObject({ kind: 'pass', vars: { status: '204', body: '' } });
    });

    it('clamps timeout_s to at least 1 second at run time', async () => {
        expect(await http({ url: `${base}/slow`, timeout_s: 0 })).toEqual({ kind: 'unavailable', reason: 'the request timed out after 1s' });
    });

    it('aborts the request when the job is cancelled', async () => {
        const ac = new AbortController();
        const pending = runStepExec(workspace, { ...ref, repo_id: repo.id, action: { kind: 'http', spec: { method: 'GET', url: `${base}/slow` }, vars: {}, secrets: {} } }, ac.signal);
        setTimeout(() => ac.abort(), 100);
        expect(await pending).toEqual({ kind: 'unavailable', reason: 'the step was stopped' });
    });

    it('masks env-file values in what it returns', async () => {
        const envTok = 'envtok-0123456789abcdef';
        setEnvFile({ path: '/p/env', env: { STEP_TOKEN: envTok }, keys: ['STEP_TOKEN'], warnings: [] });
        try {
            const res = await http({ url: `${base}/ok`, headers: { authorization: envTok }, pick: { echo: 'echo' } });
            expect(res).toMatchObject({ kind: 'pass', vars: { echo: '***' } });
        } finally {
            setEnvFile({ path: '', env: {}, keys: [], warnings: [] });
        }
    });
});
