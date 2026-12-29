// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../server.js';
import { registerStaticWeb } from './static-web.js';

// One origin — the API serves the built web bundle itself.

let app: App;
const dist = mkdtempSync(join(tmpdir(), 'atlas-web-dist-'));
writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Atlas</title>');
mkdirSync(join(dist, 'assets'));
writeFileSync(join(dist, 'assets', 'app.js'), 'console.info(1)');

beforeAll(async () => {
    app = await buildApp({ logger: false });
    expect(await registerStaticWeb(app, dist)).toBe(true);
    await app.ready();
});
afterAll(async () => {
    await app.close();
});

describe('static web bundle on the API origin', () => {
    it('serves index.html at /', async () => {
        const res = await app.inject({ method: 'GET', url: '/' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('text/html');
        expect(res.body).toContain('<title>Atlas</title>');
    });

    it('serves assets', async () => {
        const res = await app.inject({ method: 'GET', url: '/assets/app.js' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toBe('console.info(1)');
    });

    it('falls back to index.html for client-side routes', async () => {
        const res = await app.inject({ method: 'GET', url: '/tasks/abc-123' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toContain('<title>Atlas</title>');
    });

    it('never answers an /api path with HTML', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/nope' });
        expect(res.statusCode).toBe(401);
        expect(res.headers['content-type']).toContain('application/json');
    });

    it('is a no-op without a built bundle', async () => {
        const bare = await buildApp({ logger: false });
        expect(await registerStaticWeb(bare, join(dist, 'missing'))).toBe(false);
        await bare.close();
    });
});
