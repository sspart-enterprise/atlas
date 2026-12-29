// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { TEST_ORIGIN, addMember, createTestUser } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { checkBudgetAlerts } from '../services/budgets.js';

// Admin → Budgets and Project → Setup → Monthly budget.

let app: App;
let admin: { cookie: string; user: { id: string } };

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    admin = await createTestUser({ org_role: 'admin' });
    await insertProject('p1', 'ONE', { name: 'Apollo' });
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

type Method = 'GET' | 'PUT';
const call = (cookie: string, method: Method, url: string, payload?: object) =>
    app.inject({ method, url, headers: { cookie, origin: TEST_ORIGIN }, ...(payload ? { payload } : {}) });
const audits = () => testDb.selectFrom('audit_log').select(['action', 'target_type', 'target_id', 'detail']).where('action', '=', 'budget.update').orderBy('id').execute();

describe('budgets routes', () => {
    it('a) an org admin sets, lists and removes an org budget', async () => {
        expect((await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: 500 })).statusCode).toBe(204);
        expect((await call(admin.cookie, 'GET', '/api/budgets')).json()).toEqual([
            { id: expect.any(Number), scope: 'org', scope_id: null, monthly_usd: 500, spent_usd: 0, updated_at: expect.any(String) },
        ]);
        expect((await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: null })).statusCode).toBe(204);
        expect((await call(admin.cookie, 'GET', '/api/budgets')).json()).toEqual([]);
    });

    it('lists org first, then projects, then users', async () => {
        const ann = await createTestUser({ display_name: 'Ann' });
        await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'user', scope_id: ann.user.id, monthly_usd: 5 });
        await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'project', scope_id: 'p1', monthly_usd: 50 });
        await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: 500 });
        const rows = (await call(admin.cookie, 'GET', '/api/budgets')).json() as Array<{ scope: string; scope_id: string | null }>;
        expect(rows.map((r) => [r.scope, r.scope_id])).toEqual([
            ['org', null],
            ['project', 'p1'],
            ['user', ann.user.id],
        ]);
    });

    it('b) refuses a mismatched body', async () => {
        for (const body of [
            { scope: 'org', scope_id: 'x', monthly_usd: 5 },
            { scope: 'user', scope_id: null, monthly_usd: 5 },
            { scope: 'org', scope_id: null, monthly_usd: 0 },
        ]) {
            expect((await call(admin.cookie, 'PUT', '/api/budgets', body)).statusCode, JSON.stringify(body)).toBe(400);
        }
    });

    it('c) unknown project or user → 404', async () => {
        const p = await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'project', scope_id: 'nope', monthly_usd: 5 });
        expect(p.statusCode).toBe(404);
        expect(p.json().error).toBe('Project not found');
        const u = await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'user', scope_id: 'nope', monthly_usd: 5 });
        expect(u.statusCode).toBe(404);
        expect(u.json().error).toBe('User not found');
    });

    it('d) a member gets 403 on /api/budgets', async () => {
        const m = await createTestUser();
        expect((await call(m.cookie, 'GET', '/api/budgets')).statusCode).toBe(403);
        expect((await call(m.cookie, 'PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: 5 })).statusCode).toBe(403);
    });

    it('e) a project admin sets their project budget; a project member gets 403; a non-member 404', async () => {
        const pa = await createTestUser();
        const pm = await createTestUser();
        const out = await createTestUser();
        await addMember('p1', pa.user.id, 'admin');
        await addMember('p1', pm.user.id, 'member');
        expect((await call(pa.cookie, 'GET', '/api/projects/p1/budget')).json()).toBeNull();
        expect((await call(pa.cookie, 'PUT', '/api/projects/p1/budget', { monthly_usd: 40 })).statusCode).toBe(204);
        expect((await call(pa.cookie, 'GET', '/api/projects/p1/budget')).json()).toMatchObject({ scope: 'project', scope_id: 'p1', monthly_usd: 40, spent_usd: 0 });
        expect((await call(pm.cookie, 'GET', '/api/projects/p1/budget')).statusCode).toBe(403);
        expect((await call(pm.cookie, 'PUT', '/api/projects/p1/budget', { monthly_usd: 1 })).statusCode).toBe(403);
        expect((await call(out.cookie, 'PUT', '/api/projects/p1/budget', { monthly_usd: 1 })).statusCode).toBe(404);
        expect((await call(pa.cookie, 'PUT', '/api/projects/p1/budget', { monthly_usd: null })).statusCode).toBe(204);
        expect((await call(pa.cookie, 'GET', '/api/projects/p1/budget')).json()).toBeNull();
    });

    it('f) a change writes budget.update with from and to; a no-op save writes nothing', async () => {
        await call(admin.cookie, 'PUT', '/api/projects/p1/budget', { monthly_usd: 25 });
        await call(admin.cookie, 'PUT', '/api/projects/p1/budget', { monthly_usd: 25 });
        await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: null });
        const rows = await audits();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ target_type: 'budget', target_id: 'p1' });
        expect(rows[0]!.detail).toEqual({ scope: 'project', from: null, to: 25 });
        await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'project', scope_id: 'p1', monthly_usd: null });
        expect((await audits())[1]!.detail).toEqual({ scope: 'project', from: 25, to: null });
    });

    it('a first save racing another first save for the same target gets 409, not 500', async () => {
        // Another request's first save holds the new org row uncommitted; this one's insert waits on the unique index.
        let pending: ReturnType<typeof call> | undefined;
        await testDb.transaction().execute(async (trx) => {
            await trx.insertInto('budgets').values({ scope: 'org', project_id: null, user_id: null, monthly_usd: 7 }).execute();
            pending = call(admin.cookie, 'PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: 9 });
            await new Promise((r) => setTimeout(r, 300));
        });
        // Assigned inside the transaction callback, which has finished by now.
        const res = await pending!;
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ kind: 'conflict', error: 'Budget changed, try again' });
    });

    it('g) setting a budget re-arms alerts', async () => {
        await insertAgent();
        const item = await insertItem({ type: 'task', project_id: 'p1' });
        await testDb
            .insertInto('agent_runs')
            .values({ id: 'r1', agent_id: 'agent-coder', item_id: item, status: 'completed', total_cost_usd: 9, completed_at: new Date().toISOString() })
            .execute();
        await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: 10 });
        expect(await checkBudgetAlerts()).toBe(1);
        expect(await checkBudgetAlerts()).toBe(0);
        await call(admin.cookie, 'PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: 11 });
        expect(await checkBudgetAlerts()).toBe(1);
    });
});
