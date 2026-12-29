// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { WorkflowParkKind } from '@atlas/shared';
import { db } from '../db/kysely-client.js';

// Migration 024 — the park / resume history `workflow_runs.park_reason` cannot
// keep (every resume nulls it).
//
// **Best-effort by design.** This is a record of what the engine did, written
// from inside the engine's park and resume paths. A failed insert must never
// turn a park into an unparked run or a resume into a stuck one, so every error
// is swallowed here, once, rather than at each call site.
//
// The row is filled from the run itself with INSERT … SELECT: callers only name
// the run, and `item_id` / `node_id` are whatever the run says at the moment of
// the event. `parked_node_id` wins over `current_node_id` because a Task run
// reopened by its sub-task has already cleared `parked_node_id` in the same
// statement, and `current_node_id` still names the Sub-tasks step it waited at.
export function recordRunEvent(runId: string, kind: 'resumed'): Promise<void>;
export function recordRunEvent(runId: string, kind: 'condition', reason: string): Promise<void>;
export function recordRunEvent(runId: string, kind: 'vars_capped', reason: string): Promise<void>;
export function recordRunEvent(runId: string, kind: 'parked', reason: string, parkKind: WorkflowParkKind): Promise<void>;
export async function recordRunEvent(
    runId: string,
    kind: 'parked' | 'resumed' | 'vars_capped' | 'condition',
    reason: string | null = null,
    parkKind: WorkflowParkKind | null = null,
): Promise<void> {
    try {
        await sql`
            INSERT INTO workflow_run_events (id, workflow_run_id, item_id, kind, node_id, reason, park_kind)
            SELECT ${randomUUID()}, id, item_id, ${kind}, COALESCE(parked_node_id, current_node_id), ${reason?.slice(0, 1000) ?? null}, ${parkKind}
            FROM workflow_runs WHERE id = ${runId}
        `.execute(db);
    } catch {
        /* the run's own status is the source of truth; this is only its history */
    }
}

/** A run's park / resume history, oldest first. */
export async function listRunEvents(runId: string): Promise<
    Array<{ id: string; kind: 'parked' | 'resumed'; item_id: string | null; node_id: string | null; reason: string | null; park_kind: WorkflowParkKind | null; created_at: string }>
> {
    const rows = await db
        .selectFrom('workflow_run_events')
        .select(['id', 'kind', 'item_id', 'node_id', 'reason', 'park_kind', 'created_at'])
        .where('workflow_run_id', '=', runId)
        .where('kind', 'in', ['parked', 'resumed'])
        .orderBy('created_at', 'asc')
        .orderBy('id', 'asc')
        .execute();
    return rows.map((r) => ({ ...r, kind: r.kind as 'parked' | 'resumed', created_at: new Date(r.created_at).toISOString() }));
}
