// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterAll, vi } from 'vitest';
import type { App } from '../http/app.js';

vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => {
        /* no-op */
    },
    broadcastSSE: vi.fn(),
}));

import { buildTestApp } from '../../tests/_auth.js';
import { truncateAll, closeTestDb } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';

let app: App;

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL');
    if (!app) {
        app = await buildTestApp({ logger: false });
        await app.ready();
    }
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

describe('GET /api/issues/tree', () => {
    it('returns 200 with empty tree on fresh DB', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/issues/tree',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body) as {
            projects: unknown[];
            agents: unknown[];
            tree: unknown[];
            tasks: unknown[];
        };
        expect(body.tree).toEqual([]);
        expect(Array.isArray(body.projects)).toBe(true);
        expect(body.tasks).toEqual([]);
        expect(body).not.toHaveProperty('epics');
    });

    it('returns 200 filtered by project_id query param', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/issues/tree?project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body) as { tree: unknown[] };
        expect(Array.isArray(body.tree)).toBe(true);
    });

    it('returns 200 for an unknown project_id (no items, not 404)', async () => {
        // The route does not validate project existence — it returns an empty tree.
        const res = await app.inject({
            method: 'GET',
            url: '/api/issues/tree?project_id=no-such-project',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body) as { tree: unknown[] };
        expect(body.tree).toHaveLength(0);
    });

});
