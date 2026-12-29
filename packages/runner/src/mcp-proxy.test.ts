// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMcpProxy, type IMcpProxy } from './mcp-proxy.js';

// The proxy in front of a stand-in Org server.
let upstream: Server;
let upstreamUrl = '';
let proxy: IMcpProxy;
const seen: Array<{ method: string; url: string; headers: IncomingHttpHeaders; body: string }> = [];
const auth = { authorization: 'Bearer atr_live' };

beforeAll(async () => {
    upstream = createServer((req, res) => {
        let body = '';
        req.on('data', (c: Buffer) => (body += c.toString()));
        req.on('end', () => {
            seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
            if (req.url === '/api/moved') {
                res.writeHead(302, { location: '/api/landed' }).end();
                return;
            }
            res.statusCode = 201;
            res.setHeader('x-upstream', 'yes');
            res.setHeader('content-type', 'application/json');
            res.end('{"created":true}');
        });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/`;
    proxy = await startMcpProxy(upstreamUrl, 0);
    proxy.allow('atr_live');
});
afterAll(async () => {
    await proxy.close();
    upstream.close();
});

describe('local MCP + API proxy', () => {
    it('refuses requests without a live token', async () => {
        expect((await fetch(`${proxy.url}/api/x`)).status).toBe(401);
        const basic = await fetch(`${proxy.url}/api/x`, { headers: { authorization: 'Basic atr_live' } });
        expect(basic.status).toBe(401);
        expect(await basic.json()).toEqual({ error: 'No live Atlas job holds this token', kind: 'unauthorized' });
    });

    it('forwards an API write with its body and headers, minus hop-by-hop ones', async () => {
        const res = await fetch(`${proxy.url}/api/tasks/1/comments?x=1`, {
            method: 'POST',
            headers: { ...auth, 'content-type': 'application/json', origin: 'http://evil.example' },
            body: '{"text":"hi"}',
        });
        expect(res.status).toBe(201);
        expect(res.headers.get('x-upstream')).toBe('yes');
        expect(await res.json()).toEqual({ created: true });
        const last = seen.at(-1);
        expect(last).toMatchObject({ method: 'POST', url: '/api/tasks/1/comments?x=1', body: '{"text":"hi"}' });
        expect(last?.headers['authorization']).toBe('Bearer atr_live');
        expect(last?.headers['origin']).toBeUndefined();

        const head = await fetch(`${proxy.url}/api/tasks`, { method: 'HEAD', headers: auth });
        expect(head.status).toBe(201);
    });

    it('answers 404 off /api and /mcp, 400 on a broken MCP body, and passes MCP calls to the MCP handler', async () => {
        expect((await fetch(`${proxy.url}/elsewhere`, { headers: auth })).status).toBe(404);
        expect((await fetch(`${proxy.url}/mcp`, { method: 'POST', headers: auth, body: '{broken' })).status).toBe(400);
        const init = await fetch(`${proxy.url}/mcp`, {
            method: 'POST',
            headers: { ...auth, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
        });
        expect(init.status).toBe(200);
        expect(await init.text()).toContain('"serverInfo"');
        const empty = await fetch(`${proxy.url}/mcp`, { method: 'GET', headers: { ...auth, accept: 'text/event-stream' } });
        expect([200, 400, 405, 406]).toContain(empty.status);
        await empty.body?.cancel();
    });

    it('never follows a redirect with the forwarded token: 502, and the target is not asked', async () => {
        const res = await fetch(`${proxy.url}/api/moved`, { headers: auth });
        expect(res.status).toBe(502);
        expect(seen.some((r) => r.url === '/api/landed')).toBe(false);
    });

    it('cuts off a body over 1 MB', async () => {
        const status = await new Promise<number | 'reset'>((resolve) => {
            const port = Number(new URL(proxy.url).port);
            const req = request({ host: '127.0.0.1', port, path: '/api/big', method: 'POST', headers: auth }, (res) => resolve(res.statusCode ?? 0));
            req.on('error', () => resolve('reset'));
            req.end(Buffer.alloc(1_048_577, 'x'));
        });
        expect([413, 'reset']).toContain(status);
    });

    it('answers 502 when the Org server is down, and fails to start on a taken port', async () => {
        const dead = await startMcpProxy('http://127.0.0.1:1', 0);
        try {
            dead.allow('t');
            const res = await fetch(`${dead.url}/api/x`, { headers: { authorization: 'Bearer t' } });
            expect(res.status).toBe(502);
            expect(((await res.json()) as { error: string }).error).toMatch(/^Atlas server unreachable: /);
            await expect(startMcpProxy('http://127.0.0.1:1', Number(new URL(dead.url).port))).rejects.toThrow(/EADDRINUSE/);
        } finally {
            await dead.close();
        }
    });
});
