// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, describe, expect, it, beforeEach } from 'vitest';
import { createApp, type App } from '../http/app.js';
import { buildTestApp, ensureTestSession, runAs } from '../../tests/_auth.js';
import { adminRunAs, runnerBearer, scimBearer } from '../../tests/_bearers.js';
import { insertAgent } from '../../tests/_items.js';
import { closeTestDb, truncateAll } from '../../tests/_pg-db.js';
import { perfRoutes } from './perf.js';
import { recordTiming, reset } from '../services/perf-stats.js';

describe('GET /api/_perf/routes', () => {
    beforeEach(() => reset());

    it('returns [] when no timings recorded', async () => {
        const app = createApp({ logger: false });
        await app.register(perfRoutes);
        const res = await app.inject({ method: 'GET', url: '/api/_perf/routes' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual([]);
        await app.close();
    });

    it('surfaces recorded stats sorted slowest p95 first', async () => {
        recordTiming('GET', '/api/one', 200, 10);
        recordTiming('GET', '/api/one', 200, 20);
        recordTiming('GET', '/api/two', 200, 500);
        const app = createApp({ logger: false });
        await app.register(perfRoutes);
        const res = await app.inject({ method: 'GET', url: '/api/_perf/routes' });
        expect(res.statusCode).toBe(200);
        const body = res.json() as Array<{ route: string; p95_ms: number }>;
        expect(body[0]?.route).toBe('/api/two');
        expect(body[1]?.route).toBe('/api/one');
    });
});

describe('GET /api/_perf/process (W9 T1)', () => {
    let app: App;
    beforeAll(async () => {
        app = await buildTestApp({ logger: false });
        await app.ready();
    });
    afterAll(async () => {
        await app.close();
        await closeTestDb();
    });

    it("returns the process stats to an org admin and refuses member, run (even an admin's), runner and SCIM tokens", async () => {
        await truncateAll();
        const res = await app.inject({ method: 'GET', url: '/api/_perf/process', headers: { cookie: await ensureTestSession('admin') } });
        expect(res.statusCode).toBe(200);
        expect(Object.keys(res.json())).toEqual(expect.arrayContaining(['replica_id', 'rss_bytes', 'db', 'locks', 'bus', 'event_loop']));
        expect(res.json()).not.toHaveProperty('pid');
        await insertAgent({ id: 'agent-x' });
        const refused = [{ cookie: await ensureTestSession('member') }, await runAs('agent-x'), await runnerBearer(), await scimBearer()];
        for (const headers of refused) expect((await app.inject({ method: 'GET', url: '/api/_perf/process', headers })).statusCode).toBe(403);
        // org_admin refuses run tokens, an org admin's included.
        expect((await app.inject({ method: 'GET', url: '/api/_perf/process', headers: await adminRunAs('agent-x') })).statusCode).toBe(403);
    });
});
