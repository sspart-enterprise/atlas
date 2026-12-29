// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { addMember, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';

// ADR 0058 — a member sees their own work, a project admin their project, an org admin everything.

let app: App;

beforeEach(async () => {
    if (app) await app.close();
    await truncateAll();
    app = await buildTestApp({ logger: false });
    await app.ready();
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

async function seed() {
    const [a, b, lead, boss] = await Promise.all(['a', 'b', 'lead', 'boss'].map((n) => createTestUser({ display_name: n })));
    await testDb.updateTable('users').set({ manager_id: boss!.user.id }).where('id', '=', lead!.user.id).execute();
    await insertProject('p1', 'ONE');
    for (const u of [a, b]) await addMember('p1', u!.user.id, 'member');
    await addMember('p1', lead!.user.id, 'admin');
    const own = async (title: string, owner: string, parent?: string) => {
        const id = await insertItem({ type: parent ? 'sub_task' : 'task', project_id: 'p1', title, status: 'ready', ...(parent ? { parent_id: parent, parent_type: 'task' as const } : {}) });
        // A sub-task carries no owner of its own here: it must follow its Task.
        if (!parent) await testDb.updateTable('items').set({ owner_user_id: owner }).where('id', '=', id).execute();
        return id;
    };
    const ta = await own('A task', a!.user.id);
    const tb = await own('B task', b!.user.id);
    const sb = await own('B sub', b!.user.id, tb);
    return { a: a!, b: b!, lead: lead!, boss: boss!, ta, tb, sb };
}

const get = (url: string, cookie?: string) => app.inject({ method: 'GET', url, ...(cookie ? { headers: { cookie } } : {}) });
const titles = async (cookie?: string) => ((await get('/api/tasks', cookie)).json() as Array<{ title: string }>).map((t) => t.title).sort();

describe('work scope (ADR 0058)', () => {
    it('a member lists only their own Tasks; a project admin, their manager and an org admin see all', async () => {
        const s = await seed();
        expect(await titles(s.a.cookie)).toEqual(['A task']);
        expect(await titles(s.b.cookie)).toEqual(['B task']);
        expect(await titles(s.lead.cookie)).toEqual(['A task', 'B task']);
        // boss is in no project: project visibility still hides p1, whatever the reporting line says.
        expect(await titles(s.boss.cookie)).toEqual([]);
        expect(await titles()).toEqual(['A task', 'B task']);
    });

    it('sub-tasks follow their Task owner, in lists and counts', async () => {
        const s = await seed();
        const subs = async (cookie: string) => ((await get('/api/sub-tasks', cookie)).json() as Array<{ title: string }>).map((t) => t.title);
        expect(await subs(s.a.cookie)).toEqual([]);
        expect(await subs(s.b.cookie)).toEqual(['B sub']);
        const counts = (await get('/api/counts', s.a.cookie)).json();
        expect({ tasks: counts.tasks, sub_tasks: counts.sub_tasks }).toEqual({ tasks: 1, sub_tasks: 0 });
        expect((await get('/api/counts/project/p1', s.a.cookie)).json().open_tasks).toBe(1);
        expect((await get('/api/counts/project/p1', s.lead.cookie)).json().open_tasks).toBe(2);
    });

    it("another member's Task, sub-task and their sub-resources are 404, reads and writes", async () => {
        const s = await seed();
        expect((await get(`/api/tasks/${s.ta}`, s.a.cookie)).statusCode).toBe(200);
        expect((await get(`/api/tasks/${s.tb}`, s.a.cookie)).statusCode).toBe(404);
        expect((await get(`/api/sub-tasks/${s.sb}`, s.a.cookie)).statusCode).toBe(404);
        expect((await get(`/api/comments?issue_id=${s.tb}`, s.a.cookie)).statusCode).toBe(404);
        expect((await get(`/api/items/${s.tb}/workflow-runs`, s.a.cookie)).statusCode).toBe(404);
        const patch = await app.inject({ method: 'PATCH', url: `/api/tasks/${s.tb}`, headers: { cookie: s.a.cookie }, payload: { title: 'mine now' } });
        expect(patch.statusCode).toBe(404);
        // The project admin and an org admin still open it.
        expect((await get(`/api/tasks/${s.tb}`, s.lead.cookie)).statusCode).toBe(200);
        expect((await get(`/api/sub-tasks/${s.sb}`)).statusCode).toBe(200);
    });

    it("another member's run is 404 and missing from the run list", async () => {
        const s = await seed();
        await insertAgent({ id: 'agent-x' });
        for (const [id, item] of [['run-a', s.ta], ['run-b', s.tb]] as const) {
            await testDb.insertInto('agent_runs').values({ id, agent_id: 'agent-x', item_id: item, status: 'completed' } as never).execute();
        }
        const ids = async (cookie: string) => ((await get('/api/run', cookie)).json() as Array<{ id: string }>).map((r) => r.id).sort();
        expect(await ids(s.a.cookie)).toEqual(['run-a']);
        expect(await ids(s.lead.cookie)).toEqual(['run-a', 'run-b']);
        expect((await get('/api/run/run-b', s.a.cookie)).statusCode).toBe(404);
        expect((await get('/api/run/run-a', s.a.cookie)).statusCode).toBe(200);
    });
});
