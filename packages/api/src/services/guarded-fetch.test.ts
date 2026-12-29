// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { guardedFetch } from './guarded-fetch.js';

let server: Server;
let base = '';

beforeAll(async () => {
    server = createServer((req, res) => {
        if (req.url === '/hop') return res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
        let body = '';
        req.on('data', (c: Buffer) => (body += c.toString()));
        req.on('end', () => res.writeHead(req.url === '/none' ? 204 : 201, { 'content-type': 'text/plain' }).end(req.url === '/none' ? undefined : `${req.method} ${req.headers['x-k']} ${body}`));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const ORIGINAL_ENV = process.env['NODE_ENV'];
afterEach(() => {
    process.env['NODE_ENV'] = ORIGINAL_ENV;
});

describe('guardedFetch', () => {
    it('sends the method, headers and body and hands back a Response (loopback on a test run)', async () => {
        const res = await guardedFetch(`${base}/x`, { method: 'POST', headers: { 'x-k': 'v' }, body: 'hi', timeoutMs: 5000 });
        expect(res.status).toBe(201);
        expect(res.headers.get('content-type')).toBe('text/plain');
        expect(await res.text()).toBe('POST v hi');
        expect((await guardedFetch(`${base}/none`, { timeoutMs: 5000 })).status).toBe(204);
    });

    it('never follows a redirect', async () => {
        await expect(guardedFetch(`${base}/hop`, { timeoutMs: 5000 })).rejects.toThrow('redirects are not followed (HTTP 302)');
    });

    it.each([
        ['http to a non-loopback host', 'http://hooks.example.com/x', /not an https:\/\/ URL/],
        ['credentials in the URL', 'https://u:p@hooks.example.com/x', /not an https:\/\/ URL/],
        ['cloud metadata', 'https://169.254.169.254/latest/meta-data/', /link-local/],
        ['a hex-spelled metadata IP', 'https://0xa9fea9fe/', /link-local/],
        ['IPv4-mapped loopback in production', 'https://[::ffff:127.0.0.1]/', /loopback/],
    ])('refuses %s', async (_label, url, why) => {
        if (url.includes('127.0.0.1')) process.env['NODE_ENV'] = 'production';
        await expect(guardedFetch(url, { timeoutMs: 5000 })).rejects.toThrow(why);
    });

    it('refuses loopback outside a test run, even by name (checked at connect time)', async () => {
        process.env['NODE_ENV'] = 'production';
        await expect(guardedFetch(`${base}/x`, { timeoutMs: 5000 })).rejects.toThrow(/not an https:\/\/ URL/);
        await expect(guardedFetch('https://localhost:1/x', { timeoutMs: 5000 })).rejects.toThrow(/loopback/);
    });
});
