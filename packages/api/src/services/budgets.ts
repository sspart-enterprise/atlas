// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { Req } from '../http/app.js';
import type { BudgetScope, IBudget, IFailureHint } from '@atlas/shared';
import type { ExpressionBuilder } from 'kysely';
import { db } from '../db/kysely-client.js';
import type { DB } from '../db/types.js';
import { ApiError } from '../utils/errors.js';
import { auditFrom } from './audit.js';
import { failureHint } from './failure-hints.js';
import { finishedRun, finishedSession, notTestRun, resolveWindow } from './analytics-window.js';
import { sendExternalForEach } from './external-notifications.js';
import { notificationsService } from './notifications.js';
import { currentUserId, runSpendCols, spendWhere, type ISpendScope } from './authz.js';

/** Who a piece of work is charged to: a user and a project (decision 4). */
export interface IBudgetSubject {
    userId: string | null;
    projectId: string | null;
}

export class OverBudgetError extends ApiError {
    /** `hint` (ADR 0049) goes out as `details.hint`. */
    constructor(reason: string, hint?: IFailureHint | null) {
        super('forbidden', `${reason}. New work starts next month, or when an admin raises the budget.`, 403, hint ? { hint } : undefined);
        this.name = 'OverBudgetError';
    }
}

/**
 * The user and project a workflow run is charged to, matching `runSpendCols`:
 * whoever started it, else the Task owner, else the workflow's run-as user;
 * the Task's project, else the workflow's.
 */
export function budgetSubjectFor(
    task: { owner_user_id: string | null; project_id: string } | null | undefined,
    workflow: { run_as_user_id: string | null; project_id: string | null },
    startedByUserId: string | null = null,
): IBudgetSubject {
    return {
        userId: startedByUserId ?? task?.owner_user_id ?? workflow.run_as_user_id,
        projectId: task?.project_id ?? workflow.project_id,
    };
}

/** Start of the budget month: the calendar month in the org's scheduling timezone (decision 1). */
async function budgetMonthStart(now: Date): Promise<string> {
    const org = await db.selectFrom('org_settings').select('scheduling_timezone').where('id', '=', 1).executeTakeFirst();
    return (await resolveWindow(org?.scheduling_timezone || 'UTC', 'month', now)).start;
}

/** Spend since `monthStart`, counted exactly as the Dashboard counts it (`countsService.getDashboardKpis`). */
export async function monthSpend(scope: ISpendScope | null, monthStart: string): Promise<number> {
    const [runs, sessions] = await Promise.all([
        db
            .selectFrom('agent_runs')
            .select(({ fn }) => fn.sum<string | null>('total_cost_usd').as('usd'))
            .where(finishedRun())
            .where(notTestRun('agent_runs.item_id'))
            .where('completed_at', '>=', monthStart)
            .where(spendWhere(scope, ...runSpendCols('agent_runs')))
            .executeTakeFirstOrThrow(),
        db
            .selectFrom('cli_sessions')
            .select(({ fn }) => fn.sum<string | null>('total_cost_usd').as('usd'))
            .where(finishedSession())
            .where('closed_at', '>=', monthStart)
            .where(spendWhere(scope, 'cli_sessions.user_id', 'cli_sessions.project_id'))
            .executeTakeFirstOrThrow(),
    ]);
    return Number(runs.usd ?? 0) + Number(sessions.usd ?? 0);
}

const usd = (n: number): string => `$${n.toFixed(2)}`;
interface IBudgetRow {
    scope: BudgetScope;
    project_id: string | null;
    user_id: string | null;
    project_name: string | null;
    display_name: string | null;
}

function scopeOf(b: Pick<IBudgetRow, 'scope' | 'project_id' | 'user_id'>): ISpendScope | null {
    // The target check constraint guarantees the id matching the scope is set.
    return b.scope === 'org' ? null : b.scope === 'project' ? { userId: null, projectIds: [b.project_id!] } : { userId: b.user_id!, projectIds: [] };
}

function labelOf(b: IBudgetRow): string | null {
    return b.scope === 'org' ? 'the organisation' : b.scope === 'project' ? `project ${b.project_name}` : b.display_name;
}

const RANK = { org: 0, project: 1, user: 2 } as const;

/** Why new work for `who` may not start (the first budget at or over its cap: org, project, user), or null. */
export async function budgetBlock(who: IBudgetSubject, now: Date = new Date()): Promise<string | null> {
    const rows = await db
        .selectFrom('budgets as b')
        .leftJoin('projects as p', 'p.id', 'b.project_id')
        .leftJoin('users as u', 'u.id', 'b.user_id')
        .select(['b.scope', 'b.project_id', 'b.user_id', 'b.monthly_usd', 'p.name as project_name', 'u.display_name'])
        .where((eb) =>
            eb.or([
                eb('b.scope', '=', 'org'),
                ...(who.projectId ? [eb('b.project_id', '=', who.projectId)] : []),
                ...(who.userId ? [eb('b.user_id', '=', who.userId)] : []),
            ]),
        )
        .execute();
    if (rows.length === 0) return null;
    rows.sort((a, b) => RANK[a.scope] - RANK[b.scope]);
    const start = await budgetMonthStart(now);
    for (const b of rows) {
        const scope = scopeOf(b);
        const spent = await monthSpend(scope, start);
        if (spent < b.monthly_usd) continue;
        // No amounts: every Queue viewer sees this, and spend is admin-only (Analytics); the alerts carry them.
        return `Over budget: ${labelOf(b)}'s monthly budget is used up`;
    }
    return null;
}

export async function assertWithinBudget(who: IBudgetSubject, now?: Date): Promise<void> {
    const reason = await budgetBlock(who, now);
    if (!reason) return;
    // The hint is for whoever made the request (an admin gets the Budgets link, a member the admins'
    // names); dispatch, with nobody to read it, skips the lookups.
    const viewer = currentUserId();
    if (!viewer) throw new OverBudgetError(reason);
    const role = (await db.selectFrom('users').select('org_role').where('id', '=', viewer).executeTakeFirst())?.org_role;
    // Loaded on use: the hint context reads runners and the provider records.
    const { loadHintContext } = await import('./failure-hint-context.js');
    throw new OverBudgetError(reason, failureHint(reason, await loadHintContext({ viewerOrgAdmin: role === 'admin', ownerUserId: null })));
}

/** Sends the 80% and 100% alerts due now (each once per budget per month); returns how many went out. */
export async function checkBudgetAlerts(now: Date = new Date()): Promise<number> {
    const start = await budgetMonthStart(now);
    const budgets = await db
        .selectFrom('budgets as b')
        .leftJoin('projects as p', 'p.id', 'b.project_id')
        .leftJoin('users as u', 'u.id', 'b.user_id')
        .select(['b.id', 'b.scope', 'b.project_id', 'b.user_id', 'b.monthly_usd', 'b.alerted_month', 'b.alerted_pct', 'p.name as project_name', 'u.display_name'])
        .execute();
    let sent = 0;
    for (const b of budgets) {
        try {
            // ponytail: two spend queries per budget per minute; group by project and user in one query when an org sets hundreds
            const spent = await monthSpend(scopeOf(b), start);
            const pct = spent >= b.monthly_usd ? 100 : spent >= 0.8 * b.monthly_usd ? 80 : 0;
            if (pct === 0) continue;
            // One statement claims the threshold, so overlapping ticks cannot both alert.
            const claimed = await db
                .updateTable('budgets')
                .set({ alerted_month: start, alerted_pct: pct })
                .where('id', '=', b.id)
                .where((eb) => eb.or([eb('alerted_month', 'is', null), eb('alerted_month', '!=', start), eb('alerted_pct', '<', pct)]))
                .returning('id')
                .executeTakeFirst();
            if (!claimed) continue;
            const label = labelOf(b);
            const message =
                pct === 100
                    ? `Budget reached: ${label} has spent ${usd(spent)} of its ${usd(b.monthly_usd)} monthly budget. New work waits until next month or until the budget is raised.`
                    : `Budget alert: ${label} has spent ${usd(spent)} of its ${usd(b.monthly_usd)} monthly budget (80%).`;
            const rows = await notificationsService
                .create({
                    event_type: 'budget',
                    event_key: 'budget.alert',
                    kind: 'system',
                    message,
                    link_url: b.scope === 'org' ? '/admin/budgets' : b.scope === 'project' ? `/projects/${b.project_id}?tab=setup` : '/analytics',
                    ...(b.scope === 'project' ? { project_id: b.project_id } : {}),
                    ...(b.scope === 'user' ? { user_id: b.user_id } : {}),
                })
                .catch(async (err: unknown) => {
                    // Nothing was sent: give the claim back so the next tick tries again.
                    await db.updateTable('budgets').set({ alerted_month: b.alerted_month, alerted_pct: b.alerted_pct }).where('id', '=', b.id).execute();
                    throw err;
                });
            sent++;
            await sendExternalForEach(rows, 'budget.alert');
        } catch (err) {
            console.warn(`[budgets] alert for budget ${b.id} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    return sent;
}

const budgetCols = ['b.id', 'b.scope', 'b.project_id', 'b.user_id', 'b.monthly_usd', 'b.updated_at'] as const;

async function withSpend(rows: Array<{ id: number; scope: BudgetScope; project_id: string | null; user_id: string | null; monthly_usd: number; updated_at: string }>): Promise<IBudget[]> {
    if (rows.length === 0) return [];
    const start = await budgetMonthStart(new Date());
    return Promise.all(
        rows.map(async (b) => ({
            id: b.id,
            scope: b.scope,
            scope_id: b.project_id ?? b.user_id,
            monthly_usd: b.monthly_usd,
            spent_usd: await monthSpend(scopeOf(b), start),
            updated_at: b.updated_at,
        })),
    );
}

export const budgetsService = {
    /** Every budget with this month's spend: org first, then projects, then users. */
    async list(): Promise<IBudget[]> {
        const rows = await db.selectFrom('budgets as b').select(budgetCols).orderBy('b.id').execute();
        rows.sort((a, b) => RANK[a.scope] - RANK[b.scope]);
        return withSpend(rows);
    },

    async forProject(projectId: string): Promise<IBudget | null> {
        const rows = await db.selectFrom('budgets as b').select(budgetCols).where('b.project_id', '=', projectId).execute();
        return (await withSpend(rows))[0] ?? null;
    },

    /** Replaces the target's budget (null removes it). A new row starts with no alert sent, so both thresholds re-arm (decision 7). */
    async set(req: Req, scope: BudgetScope, scopeId: string | null, monthlyUsd: number | null): Promise<void> {
        const col = scope === 'project' ? 'project_id' : 'user_id';
        if (scope !== 'org') {
            const table = scope === 'project' ? 'projects' : 'users';
            const found = await db.selectFrom(table).select('id').where('id', '=', scopeId ?? '').executeTakeFirst();
            if (!found) throw new ApiError('not_found', scope === 'project' ? 'Project not found' : 'User not found', 404);
        }
        const target = (eb: ExpressionBuilder<DB, 'budgets'>) => (scope === 'org' ? eb('scope', '=', 'org') : eb(col, '=', scopeId));
        const from = await db.transaction().execute(async (trx) => {
            const old = await trx.selectFrom('budgets').select('monthly_usd').where(target).forUpdate().executeTakeFirst();
            const before = old?.monthly_usd ?? null;
            if (before === monthlyUsd) return before;
            await trx.deleteFrom('budgets').where(target).execute();
            if (monthlyUsd !== null) {
                await trx
                    .insertInto('budgets')
                    .values({ scope, project_id: scope === 'project' ? scopeId : null, user_id: scope === 'user' ? scopeId : null, monthly_usd: monthlyUsd })
                    .execute();
            }
            return before;
        }).catch((err: unknown) => {
            // Two first saves for one target: the loser's insert hits the partial unique index.
            if ((err as { code?: string }).code === '23505') throw new ApiError('conflict', 'Budget changed, try again', 409);
            throw err;
        });
        if (from === monthlyUsd) return;
        await auditFrom(req, 'budget.update', { type: 'budget', id: scopeId ?? 'org' }, { scope, from, to: monthlyUsd });
    },
};
