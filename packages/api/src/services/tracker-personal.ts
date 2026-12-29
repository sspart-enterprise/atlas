// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { db } from '../db/kysely-client.js';
import { assertTaskWorkflow } from './tracker-common.js';

// Personal tracker sources (Jira's ADR 0016 shape, reused by Azure DevOps,
// Linear and Asana): an admin's source is only a scope; each project member
// saves their own query on it, run on their own connection, and owns what it
// imports. These are the tracker-agnostic pieces; each bridge keeps its own
// query syntax, validation and fetch.
//
// A bridge's user-query table has these columns (migration 052 is the model):
// id, source_id → <tracker>_sources ON DELETE CASCADE, user_id → users ON DELETE
// CASCADE, <query column> text, workflow_id → workflows ON DELETE SET NULL,
// watermark, last_sync_at, last_sync_ok, last_sync_message, created_at,
// UNIQUE (source_id, user_id). Add the table name to `UserQueryTable`.

export type UserQueryTable = 'azdo_user_queries' | 'asana_user_queries' | 'linear_user_queries';

/** A user-query row with its query text under `query`, whatever the column is called. */
export interface IUserQueryRow {
    source_id: number;
    user_id: string;
    query: string;
    workflow_id: string | null;
    last_sync_at: string | null;
    last_sync_ok: boolean | null;
    last_sync_message: string | null;
    created_at: string;
}

interface PersonalAware {
    id: number;
    personal: boolean;
    owner_user_id: string | null;
    workflow_id: string | null;
}

/**
 * What a pass syncs: each non-personal source as is (`query` null), and each
 * personal source once per member query on it, owned by that member, on their
 * workflow or else the source's. A personal source with no queries yields nothing:
 * it imports nothing for its creator by itself. Source order is kept.
 */
export function expandPersonal<S extends PersonalAware, Q extends Pick<IUserQueryRow, 'source_id' | 'user_id' | 'workflow_id'>>(
    sources: S[],
    queries: Q[],
): (S & { query: Q | null })[] {
    return sources.flatMap((s): (S & { query: Q | null })[] =>
        !s.personal
            ? [{ ...s, query: null }]
            : queries.filter((q) => q.source_id === s.id).map((q) => ({ ...s, owner_user_id: q.user_id, workflow_id: q.workflow_id ?? s.workflow_id, query: q })),
    );
}

const iso = (d: string | Date | null) => (d === null ? null : new Date(d).toISOString());

/** Read/write one bridge's user-query table. `column` is its query text column (`wiql`, `jql`, …). */
export function userQueries(table: UserQueryTable, column: string) {
    // Kysely is shown azdo_user_queries for every table: they share every column but the query one, read via `column`.
    const t = table as 'azdo_user_queries';
    type Raw = { [K in 'source_id' | 'user_id' | 'workflow_id' | 'last_sync_at' | 'last_sync_ok' | 'last_sync_message' | 'created_at']: unknown } & Record<string, unknown>;
    const toRow = (r: Raw): IUserQueryRow => ({
        source_id: r.source_id as number,
        user_id: r.user_id as string,
        query: r[column] as string,
        workflow_id: r.workflow_id as string | null,
        last_sync_at: iso(r.last_sync_at as Date | null),
        last_sync_ok: r.last_sync_ok as boolean | null,
        last_sync_message: r.last_sync_message as string | null,
        created_at: iso(r.created_at as Date) ?? '',
    });
    const select = () => db.selectFrom(t).selectAll();

    return {
        /** Every member's query on these sources (all of them when omitted), in id order. */
        async list(sourceIds?: number[]): Promise<IUserQueryRow[]> {
            if (sourceIds?.length === 0) return [];
            const rows = await select()
                .$if(sourceIds !== undefined, (q) => q.where('source_id', 'in', sourceIds as number[]))
                .orderBy('id')
                .execute();
            return rows.map((r) => toRow(r as unknown as Raw));
        },

        async get(userId: string, sourceId: number): Promise<IUserQueryRow | null> {
            const r = await select().where('source_id', '=', sourceId).where('user_id', '=', userId).executeTakeFirst();
            return r ? toRow(r as unknown as Raw) : null;
        },

        /**
         * Upsert the caller's query. `workflowId` undefined keeps the saved choice, null is the
         * source's team workflow, an id must be a Task workflow of the source's project.
         * `validate` (the tracker's own check, e.g. a dry-run search) runs before the write.
         */
        async set(
            userId: string,
            source: { id: number; project_id: string },
            query: string,
            workflowId: string | null | undefined,
            validate: () => Promise<void>,
        ): Promise<IUserQueryRow> {
            // ponytail: workflows have no owner, so "my own workflow" is any Task workflow in the project.
            if (workflowId) await assertTaskWorkflow(source.project_id, workflowId);
            await validate();
            const wf = workflowId === undefined ? {} : { workflow_id: workflowId };
            // A changed query starts over: its watermark belonged to the old one.
            const values = { [column]: query, ...wf } as unknown as { wiql: string };
            const r = await db
                .insertInto(t)
                .values({ source_id: source.id, user_id: userId, ...values })
                .onConflict((oc) => oc.columns(['source_id', 'user_id']).doUpdateSet({ ...values, watermark: null }))
                .returningAll()
                .executeTakeFirstOrThrow();
            return toRow(r as unknown as Raw);
        },

        async remove(userId: string, sourceId: number): Promise<boolean> {
            const res = await db.deleteFrom(t).where('source_id', '=', sourceId).where('user_id', '=', userId).executeTakeFirst();
            return res.numDeletedRows > 0n;
        },

        /** The query's watermark (an ISO string) or null before its first good pass. */
        async watermark(userId: string, sourceId: number): Promise<string | null> {
            const r = await db.selectFrom(t).select('watermark').where('source_id', '=', sourceId).where('user_id', '=', userId).executeTakeFirst();
            return iso(r?.watermark ?? null);
        },

        /** A member's pass: its status, and on success the watermark moves to the pass's start. */
        async record(userId: string, sourceId: number, ok: boolean, message: string, startedAt: Date): Promise<void> {
            await db
                .updateTable(t)
                .set({
                    last_sync_at: startedAt.toISOString(),
                    last_sync_ok: ok,
                    last_sync_message: message.slice(0, 2_000),
                    ...(ok ? { watermark: startedAt.toISOString() } : {}),
                })
                .where('source_id', '=', sourceId)
                .where('user_id', '=', userId)
                .execute();
        },
    };
}

/**
 * One issue is one Task: of `keys` (values of `keyColumn` in the bridge's issues table),
 * the ones already imported as a Task someone other than `userId` owns, keyed by
 * `String(key)`, with the owner's display name.
 */
export async function ownersOf(
    issuesTable: 'azdo_issues' | 'jira_issues' | 'linear_issues' | 'asana_tasks',
    keyColumn: string,
    keys: (string | number)[],
    userId: string,
): Promise<Map<string, string>> {
    if (keys.length === 0) return new Map();
    // Kysely is shown azdo_issues for every table: each has item_id, and the key is read via `keyColumn`.
    const rows = await db
        .selectFrom(`${issuesTable} as g` as 'azdo_issues as g')
        .innerJoin('items as i', 'i.id', 'g.item_id')
        .leftJoin('users as u', 'u.id', 'i.owner_user_id')
        // Aliased so the row's key reads as work_item_id whatever the column is called (a bare `g.linear_id` comes back as linear_id).
        .select([`g.${keyColumn} as work_item_id` as 'g.work_item_id', 'i.owner_user_id', 'u.display_name'])
        .where(`g.${keyColumn}` as 'g.work_item_id', 'in', keys as number[])
        .execute();
    return new Map(
        rows.flatMap((r) => (r.owner_user_id && r.owner_user_id !== userId ? [[String(r.work_item_id), r.display_name ?? 'someone else'] as const] : [])),
    );
}
