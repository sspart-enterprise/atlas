// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeTestDb, truncateAll } from '../../tests/_pg-db.js';
import { environmentSecretsService } from './environment-secrets.js';
import { resolveSecrets, runExtractAction, runHttpAction } from './workflow-actions.js';

let server: Server;
let base = '';
let last: IncomingMessage | null = null;
let respond: (res: ServerResponse) => void = (res) => res.end();

beforeAll(async () => {
    server = createServer((req, res) => {
        last = req;
        respond(res);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
    server.closeAllConnections();
    server.close();
});
afterEach(() => {
    respond = (res) => res.end();
});

describe('runHttpAction', () => {
    it('passes on 2xx and writes status, body and picked values', async () => {
        respond = (res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"version":{"name":"10"}}');
        const r = await runHttpAction({ method: 'GET', url: `${base}/v`, pick: { ver: 'version.name' } }, {}, {});
        expect(r).toMatchObject({ kind: 'pass', vars: { status: '200', body: '{"version":{"name":"10"}}', ver: '10' } });
    });
    it('fails on 500, passes on 500 with route_on_status false', async () => {
        respond = (res) => res.writeHead(500).end('boom');
        expect((await runHttpAction({ method: 'GET', url: base }, {}, {})).kind).toBe('fail');
        expect(await runHttpAction({ method: 'GET', url: base, route_on_status: false }, {}, {})).toMatchObject({ kind: 'pass', vars: { status: '500' } });
    });
    it('does not follow a redirect: the target never sees the request and the step fails with the 3xx status', async () => {
        let hits = 0;
        const other = createServer((_req, res) => {
            hits++;
            res.end();
        });
        await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
        const otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}/x`;
        respond = (res) => res.writeHead(302, { location: otherUrl }).end();
        const r = await runHttpAction({ method: 'GET', url: base, headers: { 'X-Api-Key': '{{secret:K}}' } }, {}, { K: 'k-secret' });
        other.closeAllConnections();
        await new Promise((res) => other.close(res));
        expect(hits).toBe(0);
        expect(r).toMatchObject({ kind: 'fail', vars: { status: '302' } });
    });
    it('is unavailable, never fail, when the port is closed', async () => {
        const closed = createServer();
        await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
        const port = (closed.address() as AddressInfo).port;
        await new Promise((r) => closed.close(r));
        expect((await runHttpAction({ method: 'GET', url: `http://127.0.0.1:${port}` }, {}, {})).kind).toBe('unavailable');
    });
    it('is unavailable on timeout', async () => {
        respond = (res) => void setTimeout(() => res.end(), 2000).unref();
        const r = await runHttpAction({ method: 'GET', url: base, timeout_s: 1 }, {}, {});
        expect(r).toMatchObject({ kind: 'unavailable', reason: expect.stringContaining('timed out') });
    }, 10_000);
    it('is unavailable on an unusable URL or an unknown variable or secret', async () => {
        expect((await runHttpAction({ method: 'GET', url: 'not a url' }, {}, {})).kind).toBe('unavailable');
        const r = await runHttpAction({ method: 'GET', url: `${base}/{{x}}`, headers: { A: '{{secret:T}}' } }, {}, {});
        expect(r).toMatchObject({ kind: 'unavailable', reason: expect.stringContaining('secret:T') });
    });
    it('URL-encodes var values in the URL; the body takes them raw', async () => {
        let body = '';
        respond = (res) => {
            const chunks: Buffer[] = [];
            last?.on('data', (c: Buffer) => chunks.push(c));
            last?.on('end', () => {
                body = Buffer.concat(chunks).toString();
                res.writeHead(200).end('ok');
            });
        };
        await runHttpAction({ method: 'POST', url: `${base}/q?v={{v}}`, body: '{{v}}' }, { v: 'a b&c' }, {});
        expect(last?.url).toBe('/q?v=a%20b%26c');
        expect(body).toBe('a b&c');
    });
    it('reads at most 1 MiB of the body, so a pick on a larger one fails and says why', async () => {
        respond = (res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ pad: 'p'.repeat(2_000_000), v: 1 }));
        const r = await runHttpAction({ method: 'GET', url: base, pick: { v: 'v' } }, {}, {});
        expect(r).toMatchObject({ kind: 'fail', vars: { status: '200' }, summary: expect.stringContaining('over 1 MiB, so nothing was picked') });
        respond = (res) => res.writeHead(204).end();
        expect(await runHttpAction({ method: 'GET', url: base }, {}, {})).toMatchObject({ kind: 'pass', vars: { status: '204', body: '' } });
    });
    it('clamps timeout_s to at least 1 second at run time', async () => {
        respond = (res) => void setTimeout(() => res.end(), 2000).unref();
        expect(await runHttpAction({ method: 'GET', url: base, timeout_s: 0 }, {}, {})).toEqual({ kind: 'unavailable', reason: 'the request timed out after 1s' });
    }, 10_000);
    it('sends the secret in a header and body and keeps it out of the result', async () => {
        let body = '';
        respond = (res) => {
            const chunks: Buffer[] = [];
            last?.on('data', (c: Buffer) => chunks.push(c));
            last?.on('end', () => {
                body = Buffer.concat(chunks).toString();
                res.writeHead(200).end('ok');
            });
        };
        const r = await runHttpAction(
            { method: 'POST', url: `${base}/p`, headers: { Authorization: 'Bearer {{secret:TOK}}' }, body: 'k={{v}}' },
            { v: '1' },
            { TOK: 'sup3r-secret' },
        );
        expect(last?.headers['authorization']).toBe('Bearer sup3r-secret');
        expect(body).toBe('k=1');
        expect(JSON.stringify(r)).not.toContain('sup3r-secret');
    });
});

describe('runExtractAction', () => {
    let repo = '';
    beforeAll(async () => {
        repo = await mkdtemp(join(tmpdir(), 'atlas-extract-'));
        await mkdir(join(repo, 'src'), { recursive: true });
        await mkdir(join(repo, 'node_modules/x'), { recursive: true });
        await writeFile(join(repo, 'src/App.csproj'), '<Project><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
        await writeFile(join(repo, 'node_modules/x/Z.csproj'), '<TargetFramework>bad</TargetFramework>');
        await writeFile(join(repo, 'Dir.props'), '<Import Version="1.2.3" />');
        await writeFile(join(repo, 'global.json'), '{"sdk":{"version":"8.0.100"}}');
        await writeFile(join(repo, 'big.txt'), `Version="big"${' '.repeat(1_153_434)}`);
        await writeFile(join(repo, '..dotted.props'), '<Import Version="4.5.6" />');
        const outside = await mkdtemp(join(tmpdir(), 'atlas-outside-'));
        await writeFile(join(outside, 'secret.txt'), 'Version="9"');
        await symlink(join(outside, 'secret.txt'), join(repo, 'link.txt'));
    });
    afterAll(() => rm(repo, { recursive: true, force: true }));

    it('xml reads the first matching tag across a glob and skips node_modules', async () => {
        expect(await runExtractAction({ file: '**/*.csproj', mode: 'xml', pattern: 'TargetFramework', var: 'tfm' }, repo)).toMatchObject({
            kind: 'pass',
            vars: { tfm: 'net8.0' },
        });
    });
    it('regex returns the capture group', async () => {
        expect(await runExtractAction({ file: 'Dir.props', mode: 'regex', pattern: 'Version="([^"]+)"', var: 'v' }, repo)).toMatchObject({ kind: 'pass', vars: { v: '1.2.3' } });
    });
    it('json follows a dot-path', async () => {
        expect(await runExtractAction({ file: 'global.json', mode: 'json', pattern: 'sdk.version', var: 'sdk' }, repo)).toMatchObject({ kind: 'pass', vars: { sdk: '8.0.100' } });
    });
    it('fails when nothing matches or no file does', async () => {
        expect((await runExtractAction({ file: 'global.json', mode: 'json', pattern: 'nope', var: 'x' }, repo)).kind).toBe('fail');
        expect((await runExtractAction({ file: 'missing/*.json', mode: 'json', pattern: 'a', var: 'x' }, repo)).kind).toBe('fail');
    });
    it('skips a file over 1 MiB, and the fail summary says so', async () => {
        expect(await runExtractAction({ file: 'big.txt', mode: 'regex', pattern: 'Version="([^"]+)"', var: 'x' }, repo)).toEqual({ kind: 'fail', vars: {}, summary: 'skipped 1 file over 1 MiB' });
    });
    it('reads a file whose name starts with ..', async () => {
        expect(await runExtractAction({ file: '..dotted.props', mode: 'regex', pattern: 'Version="([^"]+)"', var: 'v' }, repo)).toMatchObject({ kind: 'pass', vars: { v: '4.5.6' } });
    });
    it('refuses a brace glob that expands out of the repo', async () => {
        expect(await runExtractAction({ file: '{..,x}/secret.txt', mode: 'regex', pattern: 'a', var: 'x' }, repo)).toEqual({ kind: 'unavailable', reason: 'path leaves the repo' });
    });
    it('is unavailable when the checkout is missing', async () => {
        expect(await runExtractAction({ file: 'a', mode: 'regex', pattern: 'a', var: 'x' }, join(repo, 'nope'))).toEqual({ kind: 'unavailable', reason: 'the repo checkout is missing' });
    });
    it('a dangling link or a directory that matches is skipped as unreadable, not an error', async () => {
        await symlink(join(repo, 'gone.txt'), join(repo, 'dangling.cfg'));
        await mkdir(join(repo, 'dir.cfg'));
        expect(await runExtractAction({ file: '*.cfg', mode: 'regex', pattern: 'a', var: 'x' }, repo)).toMatchObject({ kind: 'fail' });
    });
    it('refuses a path that leaves the repo, including through a symlink', async () => {
        expect(await runExtractAction({ file: '../x', mode: 'regex', pattern: 'a', var: 'x' }, repo)).toEqual({ kind: 'unavailable', reason: 'path leaves the repo' });
        expect(await runExtractAction({ file: '/etc/passwd', mode: 'regex', pattern: 'a', var: 'x' }, repo)).toMatchObject({ kind: 'unavailable' });
        expect((await runExtractAction({ file: 'link.txt', mode: 'regex', pattern: 'Version="(\\d)"', var: 'x' }, repo)).kind).toBe('fail');
    });
});

describe('resolveSecrets', () => {
    afterAll(() => closeTestDb());

    it('reads nothing when no secret is named, and leaves out a name nobody defined', async () => {
        await truncateAll();
        expect(await resolveSecrets('p-none', [])).toEqual({});
        await environmentSecretsService.replaceAll([{ key: 'API_TOKEN', value: 'org-tok' }]);
        expect(await resolveSecrets('p-none', ['API_TOKEN', 'NOBODY'])).toEqual({ API_TOKEN: 'org-tok' });
    });
});
