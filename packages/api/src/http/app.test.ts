// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { connect, type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { byPrecedence, createApp, type App } from './app.js';

let app: App;
const make = (o: Parameters<typeof createApp>[0] = {}) =>
    (app = createApp({ logger: false, onError: (err, _req, reply) => reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: (err as Error).message }), ...o }));
afterEach(async () => app?.close());

const upload = (parts: string) => ({
    method: 'POST' as const,
    url: '/up',
    headers: { 'content-type': 'multipart/form-data; boundary=b' },
    payload: `${parts}--b--\r\n`,
});
const filePart = (name: string, body: string) => `--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n${body}\r\n`;

describe('routing', () => {
    it('matches the most specific route whatever the order of declaration', async () => {
        const urls = ['/t/:id', '/t', '/t/export', '/t/:id/runs', '/t/:id.zip', '/t/*rest', '/t/export/all'];
        expect(urls.map((url) => ({ url })).sort(byPrecedence).map((r) => r.url)).toEqual(['/t', '/t/export', '/t/export/all', '/t/:id.zip', '/t/:id', '/t/:id/runs', '/t/*rest']);
        make();
        app.get('/t/:id', async (req) => ({ id: req.params['id'] }));
        app.get('/t', async () => ({ list: true }));
        app.get('/t/export', async () => ({ export: true }));
        expect((await app.inject('/t/export')).json()).toEqual({ export: true });
        expect((await app.inject('/t/a%20b')).json()).toEqual({ id: 'a b' });
        expect((await app.inject('/T/export')).statusCode).toBe(404);
        expect((await app.inject('/t/export/')).statusCode).toBe(404);
    });

    it('refuses a route declared twice, and takes one declared after the first request', async () => {
        make();
        app.get('/a', async () => 'a');
        expect(() => app.get('/a', async () => 'b')).toThrow('declared twice');
        expect((await app.inject('/b')).statusCode).toBe(404);
        app.get('/b', async () => ({ b: 1 }));
        expect((await app.inject('/b')).json()).toEqual({ b: 1 });
    });

    it('runs principal hooks, the route check, then pre-handlers; a reply sent by one stops the rest', async () => {
        make();
        const seen: string[] = [];
        app.onRequest(() => void seen.push('request'));
        app.preHandler(() => void seen.push('rule'));
        app.preHandler(() => void seen.push('scoped'), '/a');
        app.get('/a', { preCheck: () => void seen.push('own') }, async () => void seen.push('handler'));
        app.get('/ab', { preCheck: (_req, reply) => reply.status(503).send({ no: true }) }, async () => void seen.push('never'));
        // The handler of /a answers nothing itself.
        void app.inject('/a');
        await expect.poll(() => seen).toEqual(['request', 'own', 'rule', 'scoped', 'handler']);
        seen.length = 0;
        expect((await app.inject('/ab')).statusCode).toBe(503);
        expect(seen).toEqual(['request']);
    });
});

describe('request bodies', () => {
    it('refuses a type no route reads, prototype keys, and a form where none is expected', async () => {
        make();
        app.post('/x', async (req) => ({ body: req.body ?? null }));
        app.post('/form', { form: true }, async (req) => req.body);
        const post = (payload: string, type: string, url = '/x') => app.inject({ method: 'POST', url, payload, headers: { 'content-type': type } });
        expect((await post('<a/>', 'application/xml')).statusCode).toBe(415);
        expect((await post('a=1', 'application/x-www-form-urlencoded')).statusCode).toBe(415);
        expect((await post('a=1', 'application/x-www-form-urlencoded', '/form')).json()).toEqual({ a: '1' });
        expect((await post('{"__proto__":{"admin":true}}', 'application/json')).statusCode).toBe(400);
        expect((await post('{"constructor":{"prototype":{}}}', 'application/json')).statusCode).toBe(400);
        expect((await post('{"constructor":"ok"}', 'application/json')).json()).toEqual({ body: { constructor: 'ok' } });
        expect((await post(JSON.stringify('x'.repeat(1024 * 1024)), 'application/json')).statusCode).toBe(413);
        expect((await app.inject({ method: 'POST', url: '/x' })).json()).toEqual({ body: null });
    });

    it('reads one uploaded file with its fields, wherever they stand; over the limit is a 413', async () => {
        make();
        app.post('/up', async (req) => {
            const part = await req.file(10);
            return part ? { ...part, text: String(await part.toBuffer()) } : { none: true };
        });
        const field = '--b\r\nContent-Disposition: form-data; name="project_id"\r\n\r\np1\r\n';
        expect((await app.inject(upload(filePart('C:\\\\tmp\\\\a.txt', 'hi') + field))).json()).toEqual({ filename: 'a.txt', mimetype: 'text/plain', fields: { project_id: 'p1' }, text: 'hi' });
        expect((await app.inject(upload(field))).json()).toEqual({ none: true });
        expect((await app.inject(upload(filePart('a', 'x'.repeat(11))))).statusCode).toBe(413);
        expect((await app.inject(upload(filePart('a', 'x'.repeat(100_000))))).statusCode).toBe(413);
        expect((await app.inject({ ...upload(''), payload: 'garbage' })).statusCode).toBe(400);
    });
});

describe('answers', () => {
    it('sends a string as text, never HTML; null as JSON; nothing as an empty body', async () => {
        make();
        app.get('/text', async (_req, reply) => reply.send('<b>x</b>'));
        app.get('/null', async (_req, reply) => reply.send(null));
        app.get('/none', async (_req, reply) => reply.status(204).send());
        expect((await app.inject('/text')).headers['content-type']).toMatch(/^text\/plain/);
        expect((await app.inject('/null')).body).toBe('null');
        expect((await app.inject('/none')).body).toBe('');
        expect((await app.inject('/text')).headers['x-powered-by']).toBeUndefined();
        expect((await app.inject('/text')).headers['etag']).toBeUndefined();
    });

    it('cuts the connection and logs when a stream fails halfway', async () => {
        const lines: string[] = [];
        make({ logger: { stream: { write: (l) => void lines.push(l) } }, logRequests: true });
        app.get('/s', async (_req, reply) =>
            reply.send(
                new Readable({
                    read() {
                        this.destroy(new Error('disk gone'));
                    },
                }),
            ),
        );
        app.get('/ok', async () => ({ ok: true }));
        await app.listen({ port: 0, host: '127.0.0.1' });
        const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
        await expect(fetch(`${base}/s`).then((r) => r.text())).rejects.toThrow();
        expect(lines.join('')).toContain('disk gone');
        await fetch(`${base}/ok`);
        await expect.poll(() => lines.join('')).toContain('request completed');
    });
});

describe('WebSockets', () => {
    it('upgrades, answers a refusal in HTTP, and is a 404 without an upgrade', async () => {
        make();
        app.websocket('/ws/:id', { preCheck: (req, reply) => (req.params['id'] === 'no' ? reply.status(403).send({ no: true }) : undefined) }, (s, req) => s.on('message', () => s.send(req.params['id']!)));
        const ws = await app.injectWS('/ws/a');
        ws.send('?');
        expect(await new Promise((r) => ws.once('message', (m) => r(String(m))))).toBe('a');
        await expect(app.injectWS('/ws/no')).rejects.toThrow(/403/);
        await expect(app.injectWS('/elsewhere')).rejects.toThrow(/404/);
        expect((await app.inject('/ws/a')).statusCode).toBe(404);
    });

    it('survives a client that resets mid-upgrade', async () => {
        make();
        app.websocket('/ws', { preCheck: () => new Promise((r) => setTimeout(r, 50)) }, (s) => s.close());
        await app.listen({ port: 0, host: '127.0.0.1' });
        const sock = connect((app.server.address() as AddressInfo).port, '127.0.0.1');
        sock.write('GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
        setTimeout(() => sock.resetAndDestroy(), 20);
        await new Promise((r) => setTimeout(r, 100));
        app.get('/alive', async () => ({ ok: true }));
        expect((await app.inject('/alive')).statusCode).toBe(200);
    });
});
