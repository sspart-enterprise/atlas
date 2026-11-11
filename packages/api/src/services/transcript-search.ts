import type { AgentCli } from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { extractSearchText } from './cli-dialects.js';

// The search index holds an extract of what was stored (already masked,
// invariant X10), never the live in-memory output.

async function index(col: 'run_id' | 'cli_session_id', id: string, stored: string | null, cli: AgentCli | null): Promise<void> {
    try {
        await db
            .insertInto('transcript_search')
            .values({ [col]: id, body: extractSearchText(stored, cli) })
            .onConflict((oc) => oc.column(col).doUpdateSet({ body: (eb) => eb.ref('excluded.body'), indexed_at: sql<string>`now()` }))
            .execute();
    } catch (err) {
        // Search is a convenience: a failed index write must never fail the run or the ingest.
        console.warn(`[transcript-search] index failed for ${col === 'run_id' ? 'run' : 'session'} ${id}: ${(err as Error).message}`);
    }
}

export function indexRunTranscript(runId: string, stored: string | null, cli: AgentCli | null): Promise<void> {
    return index('run_id', runId, stored, cli);
}

export function indexSessionTranscript(sessionId: string, stored: string | null, cli: AgentCli | null): Promise<void> {
    return index('cli_session_id', sessionId, stored, cli);
}

// Indexes up to `batch` finished runs and `batch` sessions that have no row yet;
// returns the rows it wrote. Replicas racing on the same rows collide on the
// UNIQUE columns and skip, so running it twice at once is safe.
export async function backfillTranscriptSearch(batch = 25): Promise<number> {
    const runs = await db
        .selectFrom('agent_runs as r')
        .leftJoin('agents as a', 'a.id', 'r.agent_id')
        .select(['r.id', 'r.output_text', sql<AgentCli | null>`coalesce(r.cli, a.cli)`.as('cli')])
        .where('r.output_text', 'is not', null)
        .where('r.status', 'not in', ['queued', 'in_progress'])
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom('transcript_search as t').select('t.id').whereRef('t.run_id', '=', 'r.id'))))
        .orderBy('r.id')
        .limit(batch)
        .execute();
    const sessions = await db
        .selectFrom('cli_sessions as s')
        .select(['s.id', 's.transcript_jsonl', 's.cli'])
        .where('s.transcript_jsonl', 'is not', null)
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom('transcript_search as t').select('t.id').whereRef('t.cli_session_id', '=', 's.id'))))
        .orderBy('s.id')
        .limit(batch)
        .execute();
    const rows = [
        ...runs.map((r) => ({ run_id: r.id, cli_session_id: null, body: extractSearchText(r.output_text, r.cli) })),
        ...sessions.map((s) => ({ run_id: null, cli_session_id: s.id, body: extractSearchText(s.transcript_jsonl, s.cli) })),
    ];
    let written = 0;
    for (const row of rows) {
        try {
            const res = await db.insertInto('transcript_search').values(row).onConflict((oc) => oc.doNothing()).executeTakeFirst();
            written += Number(res.numInsertedOrUpdatedRows ?? 0);
        } catch (err) {
            // A source deleted since the select fails its FK; the rest of the batch still goes in.
            console.warn(`[transcript-search] backfill skipped ${row.run_id ?? row.cli_session_id}: ${(err as Error).message}`);
        }
    }
    return written;
}
