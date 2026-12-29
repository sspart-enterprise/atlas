// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { TEST_ORIGIN, addMember, createTestUser, runAs } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { notificationsService } from '../services/notifications.js';

// Tasks have a human owner, people are named on comments
// and events, notifications are one row per recipient.

let app: App;

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

const send = (cookie: string, method: 'POST' | 'PATCH', url: string, payload: object) =>
    app.inject({ method, url, payload, headers: { cookie, origin: TEST_ORIGIN } });

describe('owners and authorship', () => {
    it('a Task is owned and reported by its creator; its sub-tasks inherit the owner', async () => {
        await insertProject('p1', 'PRO');
        const ann = await createTestUser({ display_name: 'Ann' });
        await addMember('p1', ann.user.id, 'member');
        const task = (await send(ann.cookie, 'POST', '/api/tasks', { project_id: 'p1', title: 'T' })).json();
        expect(task.owner_user_id).toBe(ann.user.id);
        const row = await testDb.selectFrom('items').select(['reporter_user_id']).where('id', '=', task.id).executeTakeFirstOrThrow();
        expect(row.reporter_user_id).toBe(ann.user.id);
        const sub = (await send(ann.cookie, 'POST', `/api/tasks/${task.id}/sub-tasks`, { title: 'S' })).json();
        expect(sub.owner_user_id).toBe(ann.user.id);
        const created = await testDb.selectFrom('issue_events').selectAll().where('item_id', '=', task.id).where('event_type', '=', 'created').executeTakeFirstOrThrow();
        expect(created.actor_user_id).toBe(ann.user.id);
    });

    it('names the person on their comment, and an agent run token comments as its agent', async () => {
        await insertProject('p1', 'PRO');
        await insertAgent({ id: 'agent-coder' });
        const taskId = await insertItem({ type: 'task', project_id: 'p1' });
        const ann = await createTestUser();
        await addMember('p1', ann.user.id, 'member');
        await testDb.updateTable('items').set({ owner_user_id: ann.user.id }).where('id', '=', taskId).execute();
        const mine = await send(ann.cookie, 'POST', '/api/comments', { issue_type: 'task', issue_id: taskId, body: 'hi', author: 'agent', agent_id: 'agent-coder' });
        expect(mine.json()).toMatchObject({ author: 'owner', agent_id: null, author_user_id: ann.user.id });
        const { authorization } = await runAs('agent-coder', 'p1');
        const agent = await app.inject({ method: 'POST', url: '/api/comments', headers: { authorization }, payload: { issue_type: 'task', issue_id: taskId, body: 'done', author: 'owner' } });
        expect(agent.json()).toMatchObject({ author: 'agent', agent_id: 'agent-coder', author_user_id: null });
    });

    it('only a project admin reassigns the owner, and only to someone who can work the project', async () => {
        await insertProject('p1', 'PRO');
        const admin = await createTestUser();
        const ann = await createTestUser();
        const viewer = await createTestUser();
        await addMember('p1', admin.user.id, 'admin');
        await addMember('p1', ann.user.id, 'member');
        await addMember('p1', viewer.user.id, 'viewer');
        const task = (await send(ann.cookie, 'POST', '/api/tasks', { project_id: 'p1', title: 'T' })).json();
        expect((await send(ann.cookie, 'PATCH', `/api/tasks/${task.id}`, { owner_user_id: admin.user.id })).statusCode).toBe(403);
        expect((await send(admin.cookie, 'PATCH', `/api/tasks/${task.id}`, { owner_user_id: viewer.user.id })).statusCode).toBe(400);
        const ok = await send(admin.cookie, 'PATCH', `/api/tasks/${task.id}`, { owner_user_id: admin.user.id });
        expect(ok.json().owner_user_id).toBe(admin.user.id);
    });

    it("a member cannot stop or override runs on another member's Task: it is 404 to them (ADR 0058)", async () => {
        await insertProject('p1', 'PRO');
        const ann = await createTestUser();
        const bob = await createTestUser();
        await addMember('p1', ann.user.id, 'member');
        await addMember('p1', bob.user.id, 'member');
        const task = (await send(ann.cookie, 'POST', '/api/tasks', { project_id: 'p1', title: 'T' })).json();
        await testDb.insertInto('workflows').values({ id: 'wf1', project_id: 'p1', name: 'W' } as never).execute();
        await testDb.insertInto('workflow_runs').values({ id: 'wr1', workflow_id: 'wf1', item_id: task.id, project_id: 'p1', status: 'running', graph_snapshot: '{}' } as never).execute();
        const stop = await send(bob.cookie, 'POST', '/api/workflow-runs/wr1/stop', {});
        expect(stop.statusCode).toBe(404);
        const override = await send(bob.cookie, 'PATCH', `/api/tasks/${task.id}/status?override=1`, { status: 'done' });
        expect(override.statusCode).toBe(404);
    });
});

describe('notification recipients', () => {
    it('an item event goes to the Task owner only (sub-tasks too)', async () => {
        await insertProject('p1', 'PRO');
        const ann = await createTestUser();
        const other = await createTestUser({ org_role: 'admin' });
        const taskId = await insertItem({ type: 'task', project_id: 'p1' });
        const subId = await insertItem({ type: 'sub_task', project_id: 'p1', parent_id: taskId, parent_type: 'task' });
        await testDb.updateTable('items').set({ owner_user_id: ann.user.id }).where('id', '=', taskId).execute();
        const rows = await notificationsService.create({ event_type: 'x', message: 'm', issue_id: subId });
        expect(rows).toHaveLength(1);
        expect(await notificationsService.list(ann.user.id)).toHaveLength(1);
        expect(await notificationsService.list(other.user.id)).toHaveLength(0);
    });

    it('a project event goes to the project admins, else the org admins', async () => {
        await insertProject('p1', 'PRO');
        const pa = await createTestUser();
        const oa = await createTestUser({ org_role: 'admin' });
        await addMember('p1', pa.user.id, 'admin');
        const rows = await notificationsService.create({ event_type: 'x', message: 'm', project_id: 'p1' });
        expect(rows.map((r) => r.id)).toHaveLength(1);
        expect(await notificationsService.countUnread(pa.user.id)).toBe(1);
        const org = await notificationsService.create({ event_type: 'y', message: 'n' });
        expect(org).toHaveLength(1);
        expect(await notificationsService.countUnread(oa.user.id)).toBe(1);
    });

    it('a person reads and marks only their own notifications', async () => {
        const ann = await createTestUser();
        const bob = await createTestUser();
        const [mine] = await notificationsService.create({ event_type: 'x', message: 'for ann', user_id: ann.user.id });
        const res = await app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: bob.cookie } });
        expect(res.json()).toEqual([]);
        const mark = await app.inject({ method: 'POST', url: `/api/notifications/${mine?.id}/read`, headers: { cookie: bob.cookie, origin: TEST_ORIGIN } });
        expect(mark.json()).toEqual({ ok: true, changed: false });
    });
});
