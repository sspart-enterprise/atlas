import type { AgentCli } from '@atlas/shared';
import { sql, type RawBuilder } from 'kysely';
import { db } from '../db/kysely-client.js';
import { extractSearchText } from './cli-dialects.js';
import { visibleWhere } from './authz.js';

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

export interface TranscriptHit {
    kind: 'run' | 'terminal';
    id: string;
    /** run: the Task or Sub-task title, else 'Ad-hoc run'. terminal: the session title. */
    title: string;
    snippet: string;
    status: string;
    project_id: string | null;
    agent_id: string | null;
    item_id: string | null;
    updated_at: string;
    rank: number;
}

interface TranscriptSearchOpts {
    q: string;
    kinds: Array<'run' | 'terminal'>;
    /** From `visibleProjectIds`; null = every project. */
    visible: readonly string[] | null;
    /** The signed-in person; null for a run token (no terminal hits). */
    userId: string | null;
    projectIds?: string[];
    agentIds?: string[];
    updatedAfter?: string;
    updatedBefore?: string;
    limit: number;
}

type HitRow = Omit<TranscriptHit, 'kind' | 'updated_at'> & { updated_at: Date | string };

// A run is visible by its Task's project, else its own (the rule of GET /api/run);
// a run with neither is org-level. Export authorises through the same expression (D12).
const RUN_PROJECT = 'coalesce(i.project_id, r.project_id)';

function narrow(o: TranscriptSearchOpts, projectExpr: string, updatedExpr: string): RawBuilder<boolean> {
    const col = sql.raw(projectExpr);
    const upd = sql.raw(updatedExpr);
    const conds: RawBuilder<boolean>[] = [sql<boolean>`t.tsv @@ query`];
    if (o.projectIds?.length) conds.push(sql<boolean>`${col} in (${sql.join(o.projectIds)})`);
    if (o.updatedAfter) conds.push(sql<boolean>`${upd} >= ${o.updatedAfter}`);
    if (o.updatedBefore) conds.push(sql<boolean>`${upd} < ${o.updatedBefore}`);
    return sql<boolean>`${sql.join(conds, sql` and `)}`;
}

// The headline runs in the outer select, so only the `limit` rows kept pay for it.
async function hits(o: TranscriptSearchOpts, inner: RawBuilder<HitRow>): Promise<HitRow[]> {
    const { rows } = await sql<HitRow>`
        select h.id, h.title, h.status, h.project_id, h.agent_id, h.item_id, h.updated_at, h.rank,
               ts_headline('english', h.body, websearch_to_tsquery('english', ${o.q}), 'MaxFragments=1, MaxWords=30, MinWords=10') as snippet
        from (${inner} order by rank desc, updated_at desc limit ${o.limit}) h
    `.execute(db);
    return rows;
}

export async function searchTranscripts(o: TranscriptSearchOpts): Promise<TranscriptHit[]> {
    const out: TranscriptHit[] = [];
    const push = (kind: TranscriptHit['kind'], rows: HitRow[]) => {
        for (const r of rows) {
            out.push({ ...r, kind, rank: Number(r.rank), updated_at: new Date(r.updated_at).toISOString(), snippet: r.snippet.replace(/<\/?b>/g, '') });
        }
    };
    if (o.kinds.includes('run')) {
        const updated = 'coalesce(r.completed_at, r.created_at)';
        const agents = o.agentIds?.length ? sql<boolean>`r.agent_id in (${sql.join(o.agentIds)})` : sql<boolean>`true`;
        push('run', await hits(o, sql<HitRow>`
            select r.id, coalesce(i.title, 'Ad-hoc run') as title, r.status, ${sql.raw(RUN_PROJECT)} as project_id,
                   r.agent_id, r.item_id, ${sql.raw(updated)} as updated_at, ts_rank(t.tsv, query) as rank, t.body
            from transcript_search t
            join agent_runs r on r.id = t.run_id
            left join items i on i.id = r.item_id
            cross join websearch_to_tsquery('english', ${o.q}) query
            where ${narrow(o, RUN_PROJECT, updated)} and ${visibleWhere(RUN_PROJECT, o.visible, true)} and ${agents}
        `));
    }
    // Terminal sessions are personal (ownCliSession): only the owner's, never a run token's.
    if (o.kinds.includes('terminal') && o.userId && !o.agentIds?.length) {
        const updated = 'coalesce(s.closed_at, s.created_at)';
        push('terminal', await hits(o, sql<HitRow>`
            select s.id, s.title, s.status, s.project_id, null as agent_id, s.item_id, ${sql.raw(updated)} as updated_at,
                   ts_rank(t.tsv, query) as rank, t.body
            from transcript_search t
            join cli_sessions s on s.id = t.cli_session_id
            cross join websearch_to_tsquery('english', ${o.q}) query
            where ${narrow(o, 's.project_id', updated)} and s.user_id = ${o.userId}
        `));
    }
    return out.sort((a, b) => b.rank - a.rank || b.updated_at.localeCompare(a.updated_at));
}
