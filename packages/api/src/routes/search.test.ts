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

import { TEST_ORIGIN, TEST_USER_ID, addMember, buildTestApp, createTestUser, ensureTestSession, runAs } from '../../tests/_auth.js';
import { truncateAll, closeTestDb, testDb } from '../../tests/_pg-db.js';
import { insertAgent, insertProject, insertItem } from '../../tests/_items.js';

let app: App;

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL');
    await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Fix authentication flow' });
    if (!app) {
        app = await buildTestApp({ logger: false });
        await app.ready();
    }
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

describe('GET /api/search', () => {
    it('returns 200 empty array for short query with no filters', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/search?q=a' });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual([]);
    });

    it('returns 200 empty array for no query and no filters', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/search' });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual([]);
    });

    it('returns 200 results for a query matching a seeded item', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?q=authentication',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        // The seeded epic's title includes "authentication"
        const ids = body.map((r: { issue_id: string }) => r.issue_id);
        expect(ids).toContain('ATL-1');
    });

    it('finds an item by its issue key, and by a file name inside its title', async () => {
        await insertItem({ id: 'ATL-2', type: 'task', project_id: 'p1', title: 'Fix src/math.js rounding' });
        const byKey = JSON.parse((await app.inject({ method: 'GET', url: '/api/search?q=atl-1' })).body);
        expect(byKey.map((r: { issue_id: string }) => r.issue_id)).toContain('ATL-1');
        const byFile = JSON.parse((await app.inject({ method: 'GET', url: '/api/search?q=math' })).body);
        expect(byFile.map((r: { issue_id: string }) => r.issue_id)).toContain('ATL-2');
    });

    it('returns 200 results filtered by project_id', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBeGreaterThan(0);
    });

    it('returns 200 results filtered by type', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?type=epic&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
    });

    it('returns 200 for unknown type filter (type ignored, project filter still applies)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?type=unknown_type&project_id=p1',
        });
        // Unknown types are silently dropped; project_id filter still applies
        expect(res.statusCode).toBe(200);
        expect(Array.isArray(JSON.parse(res.body))).toBe(true);
    });

    it('returns 200 results filtered by status', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?status=draft&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
    });

    it('returns 200 with updated date filter today', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?updated=today&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        // Items just inserted should match "today"
        expect(body.length).toBeGreaterThan(0);
    });

    it('returns search results with correct shape', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        if (body.length > 0) {
            expect(body[0]).toMatchObject({
                issue_type: expect.any(String),
                issue_id: expect.any(String),
                title: expect.any(String),
                status: expect.any(String),
                project_id: expect.any(String),
            });
        }
    });

    it('returns 200 with updated=last_7_days filter (updatedRangeBounds last_7_days branch)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?updated=last_7_days&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        // Items inserted in beforeEach should fall within last 7 days
        expect(body.length).toBeGreaterThan(0);
    });

    it('returns 200 with updated=last_30_days filter (updatedRangeBounds last_30_days branch)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?updated=last_30_days&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBeGreaterThan(0);
    });

    it('returns 200 with updated=older filter (updatedRangeBounds older branch)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?updated=older&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        // Items created now are NOT older than 30 days, so this should return empty
        expect(Array.isArray(body)).toBe(true);
    });

    it('ignores an invalid updated filter value (updatedRangeBounds null return branch)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?updated=invalid_range&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        // invalid updated filter is silently ignored — project filter still applies
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
    });

    it('ignores an invalid status filter value (VALID_STATUSES false branch)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?status=invalid_status&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        // invalid status is silently dropped; project filter still applies
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBeGreaterThan(0);
    });

    it('respects custom limit parameter', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?project_id=p1&limit=1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBeLessThanOrEqual(1);
    });

    it('returns 200 with agent_id filter (splitCsv + agent_ids branch)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?agent_id=agent-coder&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
    });

    it('returns 200 with labels filter (labels branch)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/search?labels=frontend&project_id=p1',
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
    });
});

describe('GET /api/search/transcripts', () => {
    type Persona = 'admin' | { cookie: string };
    const admin: Persona = 'admin';
    let mem: Persona;
    let view: Persona;
    let none: Persona;
    const agentId = 'agent-ts';

    const get = (who: Persona, url: string) =>
        app.inject({ method: 'GET', url, ...(who === 'admin' ? {} : { headers: { cookie: who.cookie, origin: TEST_ORIGIN } }) });
    const ids = async (who: Persona, qs = 'q=flamingo') =>
        (await get(who, `/api/search/transcripts?${qs}`))
            .json()
            .map((h: { kind: string; id: string }) => `${h.kind}:${h.id}`)
            .sort();

    const seedRun = async (id: string, project_id: string | null, item_id: string | null, body = 'the agent said flamingo twice') => {
        await testDb.insertInto('agent_runs').values({ id, agent_id: agentId, project_id, item_id, status: 'completed', completed_at: new Date().toISOString() }).execute();
        await testDb.insertInto('transcript_search').values({ run_id: id, body }).execute();
    };
    const seedSession = async (id: string, user_id: string, project_id: string | null) => {
        await testDb.insertInto('cli_sessions').values({ id, user_id, project_id, title: `session ${id}`, status: 'closed', model: 'm', cli: 'claude' }).execute();
        await testDb.insertInto('transcript_search').values({ cli_session_id: id, body: 'typed flamingo into the terminal' }).execute();
    };

    beforeEach(async () => {
        await ensureTestSession('admin');
        await insertProject('P1', 'PRA');
        await insertProject('P2', 'PRB');
        await insertAgent({ id: agentId, status: 'active' });
        const m = await createTestUser();
        const v = await createTestUser();
        const n = await createTestUser();
        await addMember('P1', m.user.id, 'member');
        await addMember('P1', v.user.id, 'viewer');
        mem = m;
        view = v;
        none = n;
        const t1 = await insertItem({ id: 'PRA-1', type: 'task', project_id: 'P1', title: 'Task in P1' });
        const t2 = await insertItem({ id: 'PRB-1', type: 'task', project_id: 'P2', title: 'Task in P2' });
        await seedRun('rP1', null, t1);
        await seedRun('rP2', null, t2);
        await seedRun('rOrg', null, null);
        await seedRun('rMixed', null, t2);
        await seedSession('sMem', m.user.id, 'P1');
        await seedSession('sAdmin', TEST_USER_ID.admin, null);
        // ADR 0058: the member owns PRA-1 (so rP1 is theirs); the outsider started the org-level run.
        await testDb.updateTable('items').set({ owner_user_id: m.user.id }).where('id', '=', t1).execute();
        await testDb.updateTable('agent_runs').set({ triggered_by_user_id: n.user.id }).where('id', '=', 'rOrg').execute();
    });

    it('a) org admin: every run, only their own terminal session', async () => {
        expect(await ids(admin)).toEqual(['run:rMixed', 'run:rOrg', 'run:rP1', 'run:rP2', 'terminal:sAdmin'].sort());
    });
    it("b) project member: runs on their own Tasks and their own session, not another person's org-level run", async () => {
        expect(await ids(mem)).toEqual(['run:rP1', 'terminal:sMem'].sort());
    });
    it("c) project viewer owning nothing reads no one else's runs or sessions", async () => {
        expect(await ids(view)).toEqual([]);
    });
    it('d) a member of no project sees only the org-level run they started', async () => {
        expect(await ids(none)).toEqual(['run:rOrg']);
    });
    it('e) a run token gets no terminal hits', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/search/transcripts?q=flamingo', headers: await runAs(agentId, 'P1') });
        expect(res.statusCode).toBe(200);
        const hits = res.json() as Array<{ kind: string; id: string }>;
        expect(hits.map((h) => h.id).sort()).toEqual(['rOrg', 'rP1']);
        expect(hits.every((h) => h.kind === 'run')).toBe(true);
    });
    it('f) project_id never widens what the caller may see', async () => {
        expect(await ids(mem, 'q=flamingo&project_id=P2')).toEqual([]);
        expect(await ids(mem, 'q=flamingo&project_id=P1')).toEqual(['run:rP1', 'terminal:sMem']);
    });
    it('f2) agent_id narrows runs and drops terminal hits', async () => {
        expect(await ids(admin, `q=flamingo&agent_id=${agentId}`)).toEqual(['run:rMixed', 'run:rOrg', 'run:rP1', 'run:rP2']);
        expect(await ids(admin, 'q=flamingo&agent_id=other')).toEqual([]);
    });
    it('f3) kind and updated filter the hits', async () => {
        expect(await ids(admin, 'q=flamingo&kind=terminal')).toEqual(['terminal:sAdmin']);
        expect(await ids(admin, 'q=flamingo&updated=older')).toEqual([]);
        expect(await ids(admin, 'q=flamingo&updated=today&kind=run')).toHaveLength(4);
    });
    it('g) query syntax in the text never errors', async () => {
        for (const q of ['"unclosed', 'a & | !b', 'foo:*', "it's", 'x'.repeat(5000)]) {
            expect((await get(admin, `/api/search/transcripts?q=${encodeURIComponent(q)}`)).statusCode).toBe(200);
        }
    });
    it('h) a hit carries a snippet around the match and no markup', async () => {
        const hit = (await get(admin, '/api/search/transcripts?q=flamingo&kind=run')).json()[0];
        expect(hit.snippet).toContain('flamingo');
        expect(hit.snippet).not.toMatch(/<b>|<\/b>/);
        expect(hit.snippet.length).toBeLessThan(600);
    });
    it('h2) a run hit carries its Task title and project, an ad-hoc run its fallback title', async () => {
        const hits = (await get(admin, '/api/search/transcripts?q=flamingo&kind=run')).json() as Array<{ id: string; title: string; project_id: string | null }>;
        expect(hits.find((h) => h.id === 'rMixed')).toMatchObject({ title: 'Task in P2', project_id: 'P2' });
        expect(hits.find((h) => h.id === 'rOrg')).toMatchObject({ title: 'Ad-hoc run', project_id: null });
    });
    it('i) q shorter than 2 characters returns []', async () => {
        expect((await get(admin, '/api/search/transcripts?q=f')).json()).toEqual([]);
        expect((await get(admin, '/api/search/transcripts')).json()).toEqual([]);
    });
    it('i2) limit caps the hits', async () => {
        expect((await get(admin, '/api/search/transcripts?q=flamingo&kind=run&limit=2')).json()).toHaveLength(2);
    });
    it('k) item search: a member filtering on a project they cannot see gets nothing; a filter-only search stays in their projects', async () => {
        expect((await get(mem, '/api/search?q=Task&project_id=P2')).json()).toEqual([]);
        const own = (await get(mem, '/api/search?type=task')).json() as Array<{ issue_id: string }>;
        expect(own.map((h) => h.issue_id)).toEqual(['PRA-1']);
        const asked = (await get(mem, '/api/search?q=Task&project_id=P1,P2')).json() as Array<{ issue_id: string }>;
        expect(asked.map((h) => h.issue_id)).toEqual(['PRA-1']);
    });
    it('j) 20 transcripts at the cap answer in under 2 seconds', async () => {
        const big = 'flamingo ' + 'lorem ipsum '.repeat(16_000);
        for (let k = 0; k < 20; k++) await seedRun(`rBig${k}`, null, null, big);
        const t0 = Date.now();
        expect((await get(admin, '/api/search/transcripts?q=flamingo&kind=run')).json()).toHaveLength(20);
        expect(Date.now() - t0).toBeLessThan(2000);
    }, 30_000);
});
