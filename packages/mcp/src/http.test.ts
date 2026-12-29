// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './http.js';
import { listenMcp, type IMcpListener } from './http-listener.js';

const open: IMcpListener[] = [];
afterEach(async () => {
    for (const l of open.splice(0)) {
        l.server.closeAllConnections();
        await new Promise((r) => l.server.close(r));
        await l.mcp.close();
    }
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

async function start() {
    const onError = vi.fn();
    const l = await listenMcp({ apiBase: 'http://127.0.0.1:1', requestTimeoutMs: 1000, port: 0, host: '127.0.0.1', onError });
    open.push(l);
    const { port } = l.server.address() as AddressInfo;
    return { l, onError, port, url: `http://127.0.0.1:${port}/mcp` };
}
const rpc = (url: string, body: string) =>
    fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body,
    });
const LIST = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

describe('main', () => {
    it('serves the tools on ATLAS_MCP_PORT, and rejects when that port is taken', async () => {
        const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        // A port that was free a moment ago.
        const probe = await start();
        await new Promise((r) => probe.l.server.close(r));
        open.pop();
        vi.stubEnv('ATLAS_MCP_PORT', String(probe.port));
        vi.stubEnv('ATLAS_API_BASE', 'http://127.0.0.1:1');

        const l = await main();
        open.push(l);
        expect(said.mock.calls[0]?.[0]).toContain(`listening at ${probe.url} (api base: http://127.0.0.1:1)`);
        const res = await rpc(probe.url, LIST);
        expect(res.status).toBe(200);
        expect(await res.text()).toContain('search_tools');
        await expect(main()).rejects.toMatchObject({ code: 'EADDRINUSE' });

        vi.spyOn(l.mcp, 'handle').mockRejectedValueOnce(new Error('boom'));
        expect((await fetch(probe.url)).status).toBe(500);
        expect(said.mock.calls.at(-1)?.[0]).toBe('[mcp] handler failed');
    });

    it('falls back to port 4500', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.stubEnv('ATLAS_MCP_PORT', '');
        const { Server } = await import('node:net');
        const listen = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: InstanceType<typeof Server>, ...args: unknown[]) {
            (args.at(-1) as () => void)();
            return this;
        });
        await main();
        expect(listen.mock.calls[0]?.slice(0, 2)).toEqual([4500, '127.0.0.1']);
    });
});

describe('listenMcp', () => {
    it('answers only /mcp, and only GET, POST and DELETE', async () => {
        const { url } = await start();
        expect((await fetch(url.replace('/mcp', '/other'))).status).toBe(404);
        const put = await fetch(`${url}?a=1`, { method: 'PUT' });
        expect([put.status, put.headers.get('allow')]).toEqual([405, 'GET, POST, DELETE']);
    });

    it('refuses a body that is not JSON', async () => {
        const { url } = await start();
        const res = await rpc(url, '{nope');
        expect([res.status, await res.json()]).toEqual([400, { error: 'invalid JSON body' }]);
    });

    it('hands an empty body on, for the transport to refuse', async () => {
        const { url } = await start();
        expect((await rpc(url, '')).status).toBe(400);
    });

    // Fed by hand: a client may see the reset before the 413, and cannot time
    // what Node still hands over after a destroy, or when a stream fails.
    it('refuses a body over 1 MiB and ignores what follows, and answers a broken stream once', async () => {
        const { l, onError } = await start();
        const handle = vi.spyOn(l.mcp, 'handle');
        const req = Object.assign(new EventEmitter(), { url: '/mcp', method: 'POST', destroy: vi.fn() });
        const res = { statusCode: 200, headersSent: false, setHeader: vi.fn(), end: vi.fn(() => (res.headersSent = true)) };
        l.server.emit('request', req, res);
        req.emit('data', Buffer.alloc(1_048_577));
        req.emit('data', Buffer.alloc(1));
        req.emit('end');
        req.emit('error', new Error('after'));
        expect([res.statusCode, res.end.mock.calls.length, handle.mock.calls.length]).toEqual([413, 1, 0]);

        const broken = Object.assign(new EventEmitter(), { url: '/mcp', method: 'POST' });
        const answer = { statusCode: 200, headersSent: false, end: vi.fn() };
        l.server.emit('request', broken, answer);
        broken.emit('error', new Error('reset'));
        expect([answer.statusCode, answer.end.mock.calls.length, onError.mock.calls.length]).toEqual([400, 1, 2]);
    });

    it.each(['GET', 'POST'])('answers 500 when a %s fails, unless the answer has begun', async (method) => {
        const { l, url, onError } = await start();
        const handle = vi.spyOn(l.mcp, 'handle').mockRejectedValueOnce(new Error('boom'));
        expect((await fetch(url, { method })).status).toBe(500);
        handle.mockImplementationOnce(async (_req, res) => {
            res.end('begun');
            throw new Error('late');
        });
        expect((await fetch(url, { method })).status).toBe(200);
        expect(onError).toHaveBeenCalledTimes(2);
    });
});
