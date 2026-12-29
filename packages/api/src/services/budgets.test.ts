// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterAll, vi } from 'vitest';
import type * as Authz from './authz.js';

// The request's user, as authz's request context would give it (null = background work such as dispatch).
const viewer = vi.hoisted(() => ({ id: null as string | null }));
vi.mock('./authz.js', async (importOriginal) => ({ ...(await importOriginal<typeof Authz>()), currentUserId: () => viewer.id }));
import { truncateAll, closeTestDb, testDb } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { addMember, createTestUser } from '../../tests/_auth.js';
import { resolveWindow } from './analytics-window.js';
import { countsService } from './counts.js';
import { assertWithinBudget, budgetBlock, budgetSubjectFor, checkBudgetAlerts, monthSpend } from './budgets.js';
import { notificationsService } from './notifications.js';

let u1: string;
let u2: string;
let t1: string;
let t2: string;
const p1 = 'p1';
const p2 = 'p2';

beforeEach(async () => {
    viewer.id = null;
    await truncateAll();
    u1 = (await createTestUser({ display_name: 'Ada' })).user.id;
    u2 = (await createTestUser({ display_name: 'Bob' })).user.id;
    await insertProject(p1, 'ONE', { name: 'Apollo' });
    await insertProject(p2, 'TWO');
    await insertAgent();
    t1 = await insertItem({ type: 'task', project_id: p1 });
    t2 = await insertItem({ type: 'task', project_id: p2 });
});

afterAll(async () => {
    await closeTestDb();
});

let seq = 0;
async function run(
    cost: number,
    o: { item?: string; user?: string | null; status?: 'completed' | 'in_progress'; at?: string } = {},
): Promise<void> {
    await testDb
        .insertInto('agent_runs')
        .values({
            id: `r-${++seq}`,
            agent_id: 'agent-coder',
            item_id: o.item ?? t1,
            triggered_by_user_id: o.user ?? null,
            status: o.status ?? 'completed',
            total_cost_usd: cost,
            completed_at: o.at ?? new Date().toISOString(),
        })
        .execute();
}

async function session(cost: number, project: string, user: string): Promise<void> {
    await testDb
        .insertInto('cli_sessions')
        .values({
            id: `s-${++seq}`,
            project_id: project,
            user_id: user,
            title: 's',
            status: 'closed',
            model: 'claude-haiku-4-5',
            total_cost_usd: cost,
            closed_at: new Date().toISOString(),
        })
        .execute();
}

async function budget(monthly_usd: number, target: { project?: string; user?: string } = {}): Promise<void> {
    const scope = target.project ? 'project' : target.user ? 'user' : 'org';
    await testDb
        .insertInto('budgets')
        .values({ scope, project_id: target.project ?? null, user_id: target.user ?? null, monthly_usd })
        .execute();
}

describe('budgets', () => {
    it('a) no budgets: nothing is blocked', async () => {
        await run(1000);
        expect(await budgetBlock({ userId: u1, projectId: p1 })).toBeNull();
    });

    it('b) org budget reached blocks everyone, with the exact reason', async () => {
        await budget(10);
        await run(12.5);
        expect(await budgetBlock({ userId: null, projectId: null })).toBe(
            "Over budget: the organisation's monthly budget is used up",
        );
        await expect(assertWithinBudget({ userId: u1, projectId: p1 })).rejects.toMatchObject({
            status: 403,
            kind: 'forbidden',
            message:
                "Over budget: the organisation's monthly budget is used up. New work starts next month, or when an admin raises the budget.",
        });
    });

    it('c) a project budget blocks only that project', async () => {
        await budget(5, { project: p1 });
        await run(6, { item: t1 });
        await run(20, { item: t2 });
        expect(await budgetBlock({ userId: u1, projectId: p1 })).toBe(
            "Over budget: project Apollo's monthly budget is used up",
        );
        expect(await budgetBlock({ userId: u1, projectId: p2 })).toBeNull();
        await expect(assertWithinBudget({ userId: u1, projectId: p2 })).resolves.toBeUndefined();
    });

    it("d) a user budget counts that user's runs and terminal sessions, in any project", async () => {
        await budget(5, { user: u1 });
        await run(3, { item: t1, user: u1 });
        await session(2.5, p2, u1);
        await run(9, { item: t2, user: u2 });
        expect(await budgetBlock({ userId: u1, projectId: null })).toBe(
            "Over budget: Ada's monthly budget is used up",
        );
        expect(await budgetBlock({ userId: u2, projectId: null })).toBeNull();
    });

    it('b2) with org, project and user budgets all reached, the org one is named first; under it, the project one', async () => {
        await budget(5, { user: u1 });
        await budget(5, { project: p1 });
        await budget(5);
        await run(6, { item: t1, user: u1 });
        expect(await budgetBlock({ userId: u1, projectId: p1 })).toBe("Over budget: the organisation's monthly budget is used up");
        await testDb.updateTable('budgets').set({ monthly_usd: 100 }).where('scope', '=', 'org').execute();
        expect(await budgetBlock({ userId: u1, projectId: p1 })).toBe("Over budget: project Apollo's monthly budget is used up");
    });

    it('e) exactly at the cap is over; one cent under is not', async () => {
        await budget(10);
        await run(9.99);
        expect(await budgetBlock({ userId: null, projectId: null })).toBeNull();
        await run(0.01);
        expect(await budgetBlock({ userId: null, projectId: null })).toBe("Over budget: the organisation's monthly budget is used up");
    });

    it('f) in-flight runs, agent-test runs and last month do not count', async () => {
        const start = (await resolveWindow('UTC', 'month')).start;
        await run(50, { status: 'in_progress' });
        const testTask = await insertItem({ type: 'task', project_id: p1 });
        await testDb.updateTable('items').set({ is_test: true }).where('id', '=', testTask).execute();
        await run(50, { item: testTask });
        await run(50, { at: new Date(Date.parse(start) - 3600_000).toISOString() });
        expect(await monthSpend(null, start)).toBe(0);
        await run(1.25);
        expect(await monthSpend(null, start)).toBe(1.25);
    });

    it('g) the month starts in the org timezone', async () => {
        await testDb.updateTable('org_settings').set({ scheduling_timezone: 'Pacific/Auckland' }).where('id', '=', 1).execute();
        const now = new Date('2026-11-30T12:00:00Z');
        await budget(5);
        await run(9, { at: '2026-11-30T10:00:00Z' });
        await run(4, { at: '2026-11-30T11:30:00Z' });
        expect(await budgetBlock({ userId: null, projectId: null }, now)).toBeNull();
        await testDb.updateTable('org_settings').set({ scheduling_timezone: 'UTC' }).where('id', '=', 1).execute();
        expect(await budgetBlock({ userId: null, projectId: null }, now)).toBe("Over budget: the organisation's monthly budget is used up");
    });

    it('h) equals the Dashboard month spend for the same data', async () => {
        const tz = 'UTC';
        const start = (await resolveWindow(tz, 'month')).start;
        await run(3.5, { item: t1, user: u1 });
        await run(2.25, { item: t2 });
        await run(7, { status: 'in_progress' });
        await session(1.125, p2, u2);
        const kpis = await countsService.getDashboardKpis(tz, null, null, null);
        const dashboard = kpis.costSummary30d.total_cost_usd + kpis.terminalCostSummary30d.total_cost_usd;
        expect(dashboard).toBeCloseTo(6.875, 6);
        expect(await monthSpend(null, start)).toBeCloseTo(dashboard, 6);
    });

    it('budgetSubjectFor charges the starter, else the Task owner, else run-as; on the Task project', () => {
        const wf = { run_as_user_id: 'ra', project_id: 'wp' };
        const task = { owner_user_id: 'own', project_id: 'tp' };
        expect(budgetSubjectFor(task, wf, 'st')).toEqual({ userId: 'st', projectId: 'tp' });
        expect(budgetSubjectFor(task, wf)).toEqual({ userId: 'own', projectId: 'tp' });
        expect(budgetSubjectFor({ owner_user_id: null, project_id: 'tp' }, wf, null)).toEqual({ userId: 'ra', projectId: 'tp' });
        expect(budgetSubjectFor(null, wf)).toEqual({ userId: 'ra', projectId: 'wp' });
        expect(budgetSubjectFor(null, { run_as_user_id: null, project_id: null })).toEqual({ userId: null, projectId: null });
    });
});

// Wave 11 (ADR 0049): the refusal carries the fix for whoever made the request.
describe('OverBudgetError hints', () => {
    it('outside a request (dispatch): no details at all', async () => {
        await budget(10);
        await run(12.5);
        const err = await assertWithinBudget({ userId: u1, projectId: p1 }).catch((e: unknown) => e);
        expect(err).toMatchObject({ name: 'OverBudgetError', status: 403, details: undefined });
    });

    it('an org admin gets the Budgets link; a member the admin names and no link', async () => {
        await budget(10);
        await run(12.5);
        const admin = await createTestUser({ org_role: 'admin', display_name: 'Ann' });
        viewer.id = admin.user.id;
        await expect(assertWithinBudget({ userId: u1, projectId: p1 })).rejects.toMatchObject({
            details: {
                hint: {
                    kind: 'budget_blocked',
                    message: "Over budget: the organisation's monthly budget is used up",
                    fix: 'Raise or remove the budget in Admin → Budgets. Queued work starts as soon as spend is under it.',
                    command: null,
                    link: { label: 'Budgets', href: '/admin/budgets' },
                },
            },
        });
        viewer.id = u1;
        await expect(assertWithinBudget({ userId: u1, projectId: p1 })).rejects.toMatchObject({
            details: { hint: { kind: 'budget_blocked', fix: 'Ask an org admin (Ann) to raise it, or wait for next month.', link: null } },
        });
    });
});

describe('checkBudgetAlerts', () => {
    let admin: string;
    const rows = () => testDb.selectFrom('notifications').selectAll().where('event_type', '=', 'budget').orderBy('id').execute();

    beforeEach(async () => {
        admin = (await createTestUser({ org_role: 'admin' })).user.id;
    });

    it('a) 80% alerts once, however many ticks run', async () => {
        await budget(10);
        await run(8);
        expect(await checkBudgetAlerts()).toBe(1);
        expect(await checkBudgetAlerts()).toBe(0);
        const got = await rows();
        expect(got.map((r) => r.user_id)).toEqual([admin]);
        expect(got[0]).toMatchObject({
            message: 'Budget alert: the organisation has spent $8.00 of its $10.00 monthly budget (80%).',
            kind: 'system',
            link_url: '/admin/budgets',
            external_event_key: 'budget.alert',
        });
    });

    it('b) then 100% alerts once', async () => {
        await budget(10);
        await run(8);
        await checkBudgetAlerts();
        await run(2);
        expect(await checkBudgetAlerts()).toBe(1);
        expect(await checkBudgetAlerts()).toBe(0);
        const got = await rows();
        expect(got).toHaveLength(2);
        expect(got[1]?.message).toBe(
            'Budget reached: the organisation has spent $10.00 of its $10.00 monthly budget. New work waits until next month or until the budget is raised.',
        );
    });

    it('c) under 80% straight to over 100% sends only the 100% alert', async () => {
        await budget(10);
        await run(1);
        expect(await checkBudgetAlerts()).toBe(0);
        await run(12);
        expect(await checkBudgetAlerts()).toBe(1);
        const got = await rows();
        expect(got).toHaveLength(1);
        expect(got[0]?.message).toMatch(/^Budget reached: /);
    });

    it('d) a new month alerts again', async () => {
        await budget(10);
        await run(8);
        expect(await checkBudgetAlerts()).toBe(1);
        const later = new Date(Date.now() + 32 * 86_400_000);
        await run(9, { at: later.toISOString() });
        expect(await checkBudgetAlerts(later)).toBe(1);
        expect(await rows()).toHaveLength(2);
    });

    it("e) a project budget goes to that project's admins, a user budget to that user", async () => {
        await addMember(p1, u1, 'admin');
        await budget(5, { project: p1 });
        await budget(5, { user: u2 });
        await run(5, { item: t1, user: u2 });
        expect(await checkBudgetAlerts()).toBe(2);
        const got = await rows();
        const byLink = Object.fromEntries(got.map((r) => [r.link_url, r.user_id]));
        expect(byLink).toEqual({ '/projects/p1?tab=setup': u1, '/analytics': u2 });
        expect(got.find((r) => r.user_id === u1)?.message).toMatch(/^Budget reached: project Apollo /);
        expect(got.find((r) => r.user_id === u2)?.message).toMatch(/^Budget reached: Bob /);
    });

    it('f) one failing send does not stop the others', async () => {
        await budget(5, { project: p1 });
        await budget(5, { project: p2 });
        await run(6, { item: t1 });
        await run(6, { item: t2 });
        const create = vi.spyOn(notificationsService, 'create').mockRejectedValueOnce(new Error('boom'));
        try {
            expect(await checkBudgetAlerts()).toBe(1);
        } finally {
            create.mockRestore();
        }
    });

    it('f2) a failed alert is not claimed, so the next tick sends it', async () => {
        await budget(10);
        await run(8);
        const create = vi.spyOn(notificationsService, 'create').mockRejectedValueOnce(new Error('boom'));
        try {
            expect(await checkBudgetAlerts()).toBe(0);
        } finally {
            create.mockRestore();
        }
        expect(await checkBudgetAlerts()).toBe(1);
        expect(await rows()).toHaveLength(1);
    });
});
