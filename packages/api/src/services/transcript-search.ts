// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { AgentCli } from '@atlas/shared';
import { sql, type RawBuilder } from 'kysely';
import JSZip from 'jszip';
import { db } from '../db/kysely-client.js';
import { extractSearchText } from './cli-dialects.js';
import { runSpendCols, visibleWhere, workWhere, type IWorkScope } from './authz.js';
import { listGateResultsForRun } from './run-gate-results.js';
import { listRunEvents } from './workflow-run-events.js';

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

// Indexes up to `batch` finished runs and `batch` sessions that have no row yet.
// Every row it picks ends up indexed (an extract that throws indexes as '') or
// gone (its source was deleted), so `more` is false once a page comes back short or writes nothing.
// Replicas racing on the same rows collide on the UNIQUE columns and skip.
export async function backfillTranscriptSearch(batch = 25): Promise<{ written: number; more: boolean }> {
    const runs = await db
        .selectFrom('agent_runs as r')
        .leftJoin('agents as a', 'a.id', 'r.agent_id')
        .select(['r.id', 'r.output_text as raw', sql<AgentCli | null>`coalesce(r.cli, a.cli)`.as('cli')])
        .where('r.output_text', 'is not', null)
        .where('r.status', 'not in', ['queued', 'in_progress'])
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom('transcript_search as t').select('t.id').whereRef('t.run_id', '=', 'r.id'))))
        .orderBy('r.id')
        .limit(batch)
        .execute();
    const sessions = await db
        .selectFrom('cli_sessions as s')
        .select(['s.id', 's.transcript_jsonl as raw', 's.cli'])
        .where('s.transcript_jsonl', 'is not', null)
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom('transcript_search as t').select('t.id').whereRef('t.cli_session_id', '=', 's.id'))))
        .orderBy('s.id')
        .limit(batch)
        .execute();
    let written = 0;
    for (const [col, rows] of [['run_id', runs], ['cli_session_id', sessions]] as const) {
        for (const r of rows) {
            let body = '';
            try {
                body = extractSearchText(r.raw, r.cli);
            } catch (err) {
                console.warn(`[transcript-search] backfill could not extract ${r.id}, indexed empty: ${(err as Error).message}`);
            }
            try {
                const res = await db.insertInto('transcript_search').values({ [col]: r.id, body }).onConflict((oc) => oc.doNothing()).executeTakeFirst();
                written += Number(res.numInsertedOrUpdatedRows ?? 0);
            } catch (err) {
                // A source deleted since the select fails its FK; the rest of the batch still goes in.
                console.warn(`[transcript-search] backfill skipped ${r.id}: ${(err as Error).message}`);
            }
        }
    }
    // A page that wrote nothing (every insert failing) must end the loop, not repeat forever.
    return { written, more: written > 0 && (runs.length === batch || sessions.length === batch) };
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
    /** From `workScope`; null = everyone's runs. */
    work?: IWorkScope | null;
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

/** The project a run is read under (`RUN_PROJECT`): null = org-level, undefined = no such run. */
export async function runProject(runId: string): Promise<string | null | undefined> {
    const row = await db
        .selectFrom('agent_runs as r')
        .leftJoin('items as i', 'i.id', 'r.item_id')
        .select(sql<string | null>`${sql.raw(RUN_PROJECT)}`.as('project_id'))
        .where('r.id', '=', runId)
        .executeTakeFirst();
    return row ? row.project_id : undefined;
}

// Header-safe: ids are user-chosen prefixes and agent slugs, never trusted inside a quoted filename.
export const safeFileName = (name: string): string => name.replace(/[^A-Za-z0-9._-]/g, '_');

/** The stored (masked) transcript, never the live registry; undefined = no such run, null = nothing stored. */
export async function runTranscript(runId: string): Promise<string | null | undefined> {
    const row = await db.selectFrom('agent_runs').select('output_text').where('id', '=', runId).executeTakeFirst();
    return row ? row.output_text || null : undefined;
}

const MAX_TASK_EXPORT_BYTES = 50 * 1024 * 1024;

// ponytail: one Task export per process, built in memory (peak ~3x the cap); stream with generateNodeStream if Tasks outgrow 50 MB.
let building = false;

/** Every stored transcript of a Task and its Sub-tasks, oldest first, zipped with a cost-free manifest. */
export async function taskTranscriptZip(
    taskId: string,
    maxBytes = MAX_TASK_EXPORT_BYTES,
): Promise<{ zip: Buffer; runs: number; bytes: number } | 'not_task' | 'empty' | 'too_large' | 'busy'> {
    if (building) return 'busy';
    building = true;
    try {
        return await buildTaskZip(taskId, maxBytes);
    } finally {
        building = false;
    }
}

async function buildTaskZip(taskId: string, maxBytes: number): Promise<{ zip: Buffer; runs: number; bytes: number } | 'not_task' | 'empty' | 'too_large'> {
    const task = await db.selectFrom('items').select('type').where('id', '=', taskId).executeTakeFirst();
    if (task?.type !== 'task') return 'not_task';
    const ofTask = db
        .selectFrom('agent_runs as r')
        .innerJoin('items as i', 'i.id', 'r.item_id')
        .where((eb) => eb.or([eb('i.id', '=', taskId), eb('i.parent_id', '=', taskId)]))
        .where('r.output_text', '<>', '');
    const size = await ofTask
        .select(sql<string>`coalesce(sum(octet_length(r.output_text)), 0)`.as('bytes'))
        .executeTakeFirstOrThrow();
    const wfRuns = await db
        .selectFrom('workflow_runs as w')
        .innerJoin('items as i', 'i.id', 'w.item_id')
        .where((eb) => eb.or([eb('i.id', '=', taskId), eb('i.parent_id', '=', taskId)]))
        .select(['w.id', 'w.item_id', 'w.status'])
        .orderBy('w.started_at')
        .orderBy('w.id')
        .execute();
    // Events and checks are built before the cap check so their bytes count toward it.
    const wfFiles = await Promise.all(
        wfRuns.map(async (w) => {
            const base = `run-${safeFileName(w.id)}`;
            return {
                run_id: w.id,
                item_id: w.item_id,
                status: w.status,
                events_file: `${base}-events.json`,
                checks_file: `${base}-checks.json`,
                events: JSON.stringify(await listRunEvents(w.id), null, 2),
                checks: JSON.stringify(await listGateResultsForRun(w.id), null, 2),
            };
        }),
    );
    const wfBytes = wfFiles.reduce((n, f) => n + Buffer.byteLength(f.events) + Buffer.byteLength(f.checks), 0);
    if (Number(size.bytes) + wfBytes > maxBytes) return 'too_large';
    const rows = await ofTask
        .select(['r.id', 'r.agent_id', 'r.item_id', 'r.status', 'r.started_at', 'r.completed_at', 'r.output_text'])
        .orderBy('r.created_at')
        .orderBy('r.id')
        .execute();
    if (rows.length === 0 && wfFiles.length === 0) return 'empty';
    const zip = new JSZip();
    let bytes = wfBytes;
    const runs = rows.map((r, i) => {
        const file = safeFileName(`${String(i + 1).padStart(3, '0')}-${r.agent_id ?? 'deleted-agent'}-${r.id.slice(0, 8)}.ndjson`);
        const text = r.output_text ?? '';
        bytes += Buffer.byteLength(text);
        zip.file(file, text);
        return { file, run_id: r.id, agent_id: r.agent_id, item_id: r.item_id, status: r.status, started_at: r.started_at, completed_at: r.completed_at };
    });
    const workflow_runs = wfFiles.map(({ events, checks, ...m }) => {
        zip.file(m.events_file, events);
        zip.file(m.checks_file, checks);
        return m;
    });
    zip.file('manifest.json', JSON.stringify({ task_id: taskId, exported_at: new Date().toISOString(), runs, workflow_runs }, null, 2));
    return { zip: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), runs: runs.length, bytes };
}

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
            where ${narrow(o, RUN_PROJECT, updated)} and ${visibleWhere(RUN_PROJECT, o.visible, true)} and ${workWhere(o.work ?? null, ...runSpendCols('r'))} and ${agents}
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
