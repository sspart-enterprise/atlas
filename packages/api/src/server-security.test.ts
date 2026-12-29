// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './server.js';
import { inlineScriptHashes, registerStaticWeb } from './plugins/static-web.js';

// Needs no database: none of these requests reaches one.

const ORIGIN = 'http://localhost:4000';
const repo = fileURLToPath(new URL('../../../', import.meta.url));

afterEach(() => {
    vi.unstubAllEnvs();
});

describe('security headers', () => {
    it('keeps the web app and the API out of frames, on the SPA shell and on a refused /api request alike', async () => {
        const dist = mkdtempSync(join(tmpdir(), 'atlas-web-dist-'));
        writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Atlas</title>');
        const app = await buildApp({ logger: false });
        await registerStaticWeb(app, dist);
        for (const url of ['/', '/tasks/abc', '/api/projects']) {
            const res = await app.inject({ method: 'GET', url });
            expect(res.headers['content-security-policy'], url).toContain("frame-ancestors 'none'");
            expect(res.headers['x-frame-options'], url).toBe('DENY');
            expect(res.headers['x-content-type-options'], url).toBe('nosniff');
            expect(res.headers['referrer-policy'], url).toBe('strict-origin-when-cross-origin');
            expect(res.headers['strict-transport-security'], url).toBeUndefined();
        }
        const csp = String((await app.inject({ method: 'GET', url: '/' })).headers['content-security-policy']);
        expect(csp).toContain("connect-src 'self' ws://localhost:4000");
        expect(csp).not.toContain('upgrade-insecure-requests');
        expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
        await app.close();
    });

    it('adds HSTS and upgrade-insecure-requests only on an https public URL', async () => {
        vi.stubEnv('ATLAS_PUBLIC_URL', 'https://atlas.example.com');
        const app = await buildApp({ logger: false });
        const res = await app.inject({ method: 'GET', url: '/api/health' });
        expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
        expect(res.headers['content-security-policy']).toContain("connect-src 'self' wss://atlas.example.com");
        expect(res.headers['content-security-policy']).toContain('upgrade-insecure-requests');
        await app.close();
    });

    it('reports the release in /api/health', async () => {
        const app = await buildApp({ logger: false });
        const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { version: string };
        expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toMatchObject({ version });
        await app.close();
    });

    it("admits index.html's inline theme script by hash, in the API's CSP and in the web Caddyfile", () => {
        const hashes = inlineScriptHashes(join(repo, 'packages/web'));
        expect(hashes).toHaveLength(1);
        expect(readFileSync(join(repo, 'packages/web/Caddyfile'), 'utf8')).toContain(`script-src 'self' ${hashes[0]};`);
    });
});

describe('public endpoint rate limits', () => {
    const login = (app: Awaited<ReturnType<typeof buildApp>>, remoteAddress: string) =>
        // An empty body fails validation before any database work; the limit counts it all the same.
        app.inject({ method: 'POST', url: '/api/auth/login', payload: {}, headers: { origin: ORIGIN }, remoteAddress });

    it('answers 429 after 30 sign-in attempts a minute from one address, and not to another address', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        const app = await buildApp({ logger: false });
        for (let i = 0; i < 30; i++) expect((await login(app, '198.51.100.1')).statusCode).toBe(400);
        const limited = await login(app, '198.51.100.1');
        expect(limited.statusCode).toBe(429);
        expect(limited.headers['retry-after']).toBeDefined();
        expect((await login(app, '198.51.100.2')).statusCode).toBe(400);
        await app.close();
    });

    it('is off on a test run, where the api tests and e2e sign in constantly', async () => {
        const app = await buildApp({ logger: false });
        for (let i = 0; i < 31; i++) expect((await login(app, '198.51.100.1')).statusCode).toBe(400);
        await app.close();
    });
});

describe('error bodies', () => {
    it('keeps a 5xx message (SQL, paths, hosts) in the log, and a 4xx message for the caller', async () => {
        const app = await buildApp({ logger: false });
        app.get('/boom', async () => {
            throw new Error('relation "secret_table" does not exist at /srv/atlas/db.ts');
        });
        app.get('/teapot', async () => {
            throw Object.assign(new Error('Body is too large'), { statusCode: 413 });
        });
        const boom = await app.inject({ method: 'GET', url: '/boom' });
        expect(boom.statusCode).toBe(500);
        expect(boom.json()).toEqual({ error: 'Internal server error', kind: 'internal_error' });
        const teapot = await app.inject({ method: 'GET', url: '/teapot' });
        expect(teapot.statusCode).toBe(413);
        expect(teapot.json().error).toBe('Body is too large');
        await app.close();
    });
});
