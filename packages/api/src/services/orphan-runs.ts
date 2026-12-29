// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { asAgentCli } from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { runOutputRegistry } from './agent-runner.js';
import { parseCostFromOutput } from './cli-dialects.js';
import { liveReplicaIds, replicaId } from './replica.js';
import { indexRunTranscript } from './transcript-search.js';
import { onStepFinished } from './workflow-engine.js';

// A `queued`/`in_progress` run whose CLI is gone would hold its item and its
// workflow run forever. Each run carries the replica that drives it
// (`agent_runs.replica_id`), so a replica reaps only what can no longer be
// alive: a dead replica's runs (from its dead hook), its own zombies, and
// rows from before the column existed.

const LIVE = ['queued', 'in_progress'] as const;
// The retry classifier and the Owner-facing text read this line; keep it exact.
const RESTART_LINE = '\n[ERROR] API restarted before run completed';

/** Every live run of a replica that is gone, any age. Registered on `replicaHooks.dead` in main.ts. */
export async function reapRunsOf(replica: string): Promise<number> {
    const rows = await db.selectFrom('agent_runs').select('id').where('replica_id', '=', replica).where('status', 'in', LIVE).execute();
    return reap(rows.map((r) => r.id));
}

/**
 * This replica's runs older than the cutoff whose CLI this process no longer
 * holds: the registry entry is set at spawn and deleted on close and on error,
 * so a run still in it is alive (reaping it would race completeRun).
 */
export async function reapOwnZombies(cutoffMs: number): Promise<number> {
    const rows = await db
        .selectFrom('agent_runs')
        .select('id')
        .where('replica_id', '=', replicaId())
        .where('status', 'in', LIVE)
        .where('started_at', '<', new Date(Date.now() - cutoffMs).toISOString())
        .execute();
    return reap(rows.map((r) => r.id).filter((id) => !runOutputRegistry.has(id)));
}

/**
 * Rows written before `agent_runs.replica_id` existed. Only a replica that is
 * alone can know nobody drives them; beside a peer they wait for the next boot alone.
 */
// ponytail: pre-023 NULL rows are reaped only when a replica boots alone; a rolling
// upgrade with ≥2 replicas leaves them live until then. Upgrade path: boot one
// replica alone once after upgrading, or reap NULL rows when no peer existed before 023.
export async function reapUnownedRuns(cutoffMs: number): Promise<number> {
    if (liveReplicaIds().length !== 1) return 0;
    const rows = await db
        .selectFrom('agent_runs')
        .select('id')
        .where('replica_id', 'is', null)
        .where('status', 'in', LIVE)
        .where('started_at', '<', new Date(Date.now() - cutoffMs).toISOString())
        .execute();
    return reap(rows.map((r) => r.id));
}

async function reap(candidates: string[]): Promise<number> {
    if (candidates.length === 0) return 0;
    // Two survivors can reap the same dead replica at once: only the rows this
    // UPDATE flipped are priced, indexed and reported.
    const reaped = await db
        .updateTable('agent_runs')
        .set({
            status: 'error',
            output_text: sql<string>`coalesce(output_text, '') || ${RESTART_LINE}`,
            completed_at: new Date().toISOString(),
        })
        .where('id', 'in', candidates)
        .where('status', 'in', LIVE)
        .returning(['id', 'cli', 'output_text', 'total_cost_usd'])
        .execute();
    if (reaped.length > 0) console.log(`[api] orphaned runs cleaned up: ${reaped.length}`);
    for (const r of reaped) {
        const cli = asAgentCli(r.cli);
        // A dead run was still billed for every turn its last flush captured.
        // One row that cannot be priced must not cost the batch its step reports below.
        if (r.total_cost_usd === null) {
            try {
                const cost = parseCostFromOutput(r.output_text ?? '', cli);
                if (cost) await db.updateTable('agent_runs').set(cost).where('id', '=', r.id).execute();
            } catch (err) {
                console.warn(`[api] orphan reaper: cost not recorded for ${r.id}: ${(err as Error).message}`);
            }
        }
        await indexRunTranscript(r.id, r.output_text, cli);
        // ADR 0014 — the workflow engine owns the item, the worktree and
        // delivery. Reporting the dead step retries it once or parks its
        // workflow run with the Owner (worktree kept, committed work intact).
        await onStepFinished(r.id).catch((err: unknown) => {
            console.warn(`[api] orphan reaper: step report failed for ${r.id}: ${(err as Error).message}`);
        });
    }
    return reaped.length;
}
