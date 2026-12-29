// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Every `sampleMs`: each replica's `/api/_perf/process`, one Postgres line and
// one harness line, appended to `samples.ndjson`; every minute the Book's
// per-minute histograms to `minutes.ndjson`. Keeps running aggregates (maxes,
// a few hundred numbers per replica for the p95s) rather than the lines.
//
// `dead` rejects the moment any replica exits while the sampler runs (not at
// the next tick: pre-flight F18), naming it and the tail of its output.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { sql } from 'kysely';
import type { IProcessStats } from '../../src/services/process-stats.js';
import { testDb } from '../_pg-db.js';
import type { ICluster } from './cluster.js';
import type { ILoadParams } from './params.js';
import type { Book } from './stats.js';

/** The slice of a replica sample the verdicts need after the run (RSS for S1, heap for the slope). */
interface IReplicaSample {
    t: number;
    replica: number;
    rss: number;
    heap: number;
}

interface IReplicaAgg {
    conns_max: number;
    db_waiting_p95: number;
    db_waiting_max: number;
    locks_waiting_max: number;
    bus_queue_max: number;
    bus_queue_end: number;
    notifies_per_s_mean: number;
    notifies_per_s_max: number;
    rss_start: number;
    rss_end: number;
    rss_max: number;
    heap_end: number;
    el_p99_max_ms: number;
    el_max_ms: number;
    runner_sockets_max: number;
    sse_streams_max: number;
}

export interface ISampler {
    stop(): Promise<void>;
    samples: IReplicaSample[];
    dead: Promise<never>;
    /** One `/api/_perf/process` read now, outside the tick (drain and leak checks). */
    read(replica: number): Promise<IProcessStats>;
    replicas(): IReplicaAgg[];
    cluster(): { pg_conns_max: number; pg_conns_by_app_max: Record<string, number>; max_connections: number; conns_over_max: number; notify_queue_usage_max: number; db_size_bytes_end: number };
    harness(): { el_p99_ms: number };
    auditRowsPerS(): number;
    errors: number;
}

const ms = (ns: number): number => Math.round(ns / 1e4) / 100;

function p95(xs: number[]): number {
    if (xs.length === 0) return 0;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)] as number;
}

interface IAcc {
    conns: number;
    waiting: number[];
    locksWaiting: number;
    busMax: number;
    busLast: number;
    rate: { n: number; sum: number; max: number; last: { t: number; notifies: number } | null };
    rssStart: number | null;
    rssEnd: number;
    rssMax: number;
    heapEnd: number;
    elP99: number;
    elMax: number;
    sockets: number;
    sse: number;
}

const newAcc = (): IAcc => ({
    conns: 0,
    waiting: [],
    locksWaiting: 0,
    busMax: 0,
    busLast: 0,
    rate: { n: 0, sum: 0, max: 0, last: null },
    rssStart: null,
    rssEnd: 0,
    rssMax: 0,
    heapEnd: 0,
    elP99: 0,
    elMax: 0,
    sockets: 0,
    sse: 0,
});

async function pgCounts(): Promise<{
    conns: Record<string, number>;
    max_connections: number;
    notify_queue_usage: number;
    audit_rows: number;
    db_size_bytes: number;
    runs: { queued: number; running: number; completed: number; failed: number; parked: number };
}> {
    const conns = await sql<{ app: string; n: string }>`
        SELECT coalesce(nullif(application_name, ''), '(none)') AS app, count(*) AS n
        FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1`.execute(testDb);
    const one = await sql<{ max_connections: string; usage: number; audit_rows: string; db_size: string }>`
        SELECT current_setting('max_connections') AS max_connections,
               pg_notification_queue_usage() AS usage,
               (SELECT count(*) FROM audit_log) AS audit_rows,
               pg_database_size(current_database()) AS db_size`.execute(testDb);
    // Run statuses (pre-flight F3): failed = error + cancelled, parked = waiting_for_owner,
    // queued = ready Tasks on a workflow with no live run.
    const runs = await sql<{ queued: string; running: string; completed: string; failed: string; parked: string }>`
        SELECT
            (SELECT count(*) FROM items i WHERE i.status = 'ready' AND i.workflow_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM workflow_runs w WHERE w.item_id = i.id AND w.status IN ('running', 'waiting_for_owner'))) AS queued,
            count(*) FILTER (WHERE status = 'running') AS running,
            count(*) FILTER (WHERE status = 'completed') AS completed,
            count(*) FILTER (WHERE status IN ('error', 'cancelled')) AS failed,
            count(*) FILTER (WHERE status = 'waiting_for_owner') AS parked
        FROM workflow_runs WHERE parent_workflow_run_id IS NULL`.execute(testDb);
    const r = one.rows[0];
    const s = runs.rows[0];
    return {
        conns: Object.fromEntries(conns.rows.map((c) => [c.app, Number(c.n)])),
        max_connections: Number(r?.max_connections ?? 0),
        notify_queue_usage: Number(r?.usage ?? 0),
        audit_rows: Number(r?.audit_rows ?? 0),
        db_size_bytes: Number(r?.db_size ?? 0),
        runs: { queued: Number(s?.queued ?? 0), running: Number(s?.running ?? 0), completed: Number(s?.completed ?? 0), failed: Number(s?.failed ?? 0), parked: Number(s?.parked ?? 0) },
    };
}

export function startSampler(c: ICluster, p: ILoadParams, dir: string, book: Book): ISampler {
    const samplesFile = join(dir, 'samples.ndjson');
    const minutesFile = join(dir, 'minutes.ndjson');
    const line = (file: string, o: unknown): void => appendFileSync(file, `${JSON.stringify(o)}\n`);
    const accs = c.replicas.map(newAcc);
    const samples: IReplicaSample[] = [];
    const cl = { pgMax: 0, byApp: {} as Record<string, number>, maxConn: 0, notifyMax: 0, dbSize: 0 };
    const audit: { first: { t: number; n: number } | null; last: { t: number; n: number } | null } = { first: null, last: null };
    let errors = 0;
    let stopping = false;

    // The harness's own loop: per tick, and over the whole run after warm-up (T12).
    const tickLoop = monitorEventLoopDelay({ resolution: 10 });
    const runLoop = monitorEventLoopDelay({ resolution: 10 });
    tickLoop.enable();
    let runLoopOn = false;

    let rejectDead: (e: Error) => void = () => undefined;
    const dead = new Promise<never>((_, reject) => {
        rejectDead = reject;
    });
    // Marked handled here; whoever races it still sees the rejection.
    dead.catch(() => undefined);
    c.replicas.forEach((r, i) => {
        void r.exited.then(() => {
            if (!stopping) rejectDead(new Error(`replica ${i} exited\n${r.out().slice(-4000)}`));
        });
    });

    const read = async (i: number): Promise<IProcessStats> => {
        const r = c.replicas[i] as ICluster['replicas'][number];
        const res = await fetch(`${r.url}/api/_perf/process`, { headers: { cookie: c.adminCookie }, signal: AbortSignal.timeout(Math.max(5000, p.sampleMs)) });
        if (res.status !== 200) throw new Error(`replica ${i} /api/_perf/process → ${res.status}`);
        return (await res.json()) as IProcessStats;
    };

    const onReplica = (i: number, t: number, s: IProcessStats): void => {
        line(samplesFile, { t, kind: 'replica', replica: i, ...s });
        samples.push({ t, replica: i, rss: s.rss_bytes, heap: s.heap_used_bytes });
        if (t < book.from) return;
        const a = accs[i] as IAcc;
        a.conns = Math.max(a.conns, s.db.total + s.locks.total + 1);
        a.waiting.push(s.db.waiting);
        a.locksWaiting = Math.max(a.locksWaiting, s.locks.waiting);
        a.busMax = Math.max(a.busMax, s.bus.queue);
        a.busLast = s.bus.queue;
        if (a.rate.last && t > a.rate.last.t) {
            const rate = ((s.bus.notifies - a.rate.last.notifies) * 1000) / (t - a.rate.last.t);
            a.rate.n++;
            a.rate.sum += rate;
            a.rate.max = Math.max(a.rate.max, rate);
        }
        a.rate.last = { t, notifies: s.bus.notifies };
        a.rssStart ??= s.rss_bytes;
        a.rssEnd = s.rss_bytes;
        a.rssMax = Math.max(a.rssMax, s.rss_bytes);
        a.heapEnd = s.heap_used_bytes;
        a.elP99 = Math.max(a.elP99, s.event_loop.p99_ms);
        a.elMax = Math.max(a.elMax, s.event_loop.max_ms);
        a.sockets = Math.max(a.sockets, s.runner_sockets);
        a.sse = Math.max(a.sse, s.sse_streams);
    };

    const tick = async (): Promise<void> => {
        const t = Date.now();
        if (!runLoopOn && t >= book.from) {
            runLoop.enable();
            runLoopOn = true;
        }
        await Promise.all(
            c.replicas.map(async (_r, i) => {
                try {
                    onReplica(i, t, await read(i));
                } catch {
                    errors++;
                }
            }),
        );
        try {
            const pg = await pgCounts();
            line(samplesFile, { t, kind: 'pg', ...pg });
            if (t >= book.from) {
                const total = Object.values(pg.conns).reduce((x, y) => x + y, 0);
                cl.pgMax = Math.max(cl.pgMax, total);
                for (const [app, n] of Object.entries(pg.conns)) cl.byApp[app] = Math.max(cl.byApp[app] ?? 0, n);
                cl.notifyMax = Math.max(cl.notifyMax, pg.notify_queue_usage);
                audit.first ??= { t, n: pg.audit_rows };
                audit.last = { t, n: pg.audit_rows };
            }
            cl.maxConn = pg.max_connections;
            cl.dbSize = pg.db_size_bytes;
        } catch {
            errors++;
        }
        const has = tickLoop.count > 0;
        line(samplesFile, { t, kind: 'harness', el_p99_ms: has ? ms(tickLoop.percentile(99)) : 0, el_max_ms: has ? ms(tickLoop.max) : 0 });
        tickLoop.reset();
    };

    let timer: NodeJS.Timeout | null = null;
    let inFlight: Promise<void> = Promise.resolve();
    const loop = (): void => {
        if (stopping) return;
        inFlight = tick().finally(() => {
            if (!stopping) timer = setTimeout(loop, p.sampleMs);
        });
    };
    loop();
    const minutes = setInterval(() => line(minutesFile, { t: Date.now(), ...book.takeMinute() }), 60_000);

    return {
        samples,
        dead,
        read,
        get errors() {
            return errors;
        },
        async stop() {
            stopping = true;
            if (timer) clearTimeout(timer);
            clearInterval(minutes);
            await inFlight;
            line(minutesFile, { t: Date.now(), ...book.takeMinute() });
            tickLoop.disable();
            runLoop.disable();
        },
        replicas: () =>
            accs.map((a) => ({
                conns_max: a.conns,
                db_waiting_p95: p95(a.waiting),
                db_waiting_max: a.waiting.length ? Math.max(...a.waiting) : 0,
                locks_waiting_max: a.locksWaiting,
                bus_queue_max: a.busMax,
                bus_queue_end: a.busLast,
                notifies_per_s_mean: a.rate.n ? Math.round((a.rate.sum / a.rate.n) * 10) / 10 : 0,
                notifies_per_s_max: Math.round(a.rate.max * 10) / 10,
                rss_start: a.rssStart ?? 0,
                rss_end: a.rssEnd,
                rss_max: a.rssMax,
                heap_end: a.heapEnd,
                el_p99_max_ms: a.elP99,
                el_max_ms: a.elMax,
                runner_sockets_max: a.sockets,
                sse_streams_max: a.sse,
            })),
        cluster: () => ({
            pg_conns_max: cl.pgMax,
            pg_conns_by_app_max: cl.byApp,
            max_connections: cl.maxConn,
            conns_over_max: cl.maxConn ? Math.round((cl.pgMax / cl.maxConn) * 1000) / 1000 : 0,
            notify_queue_usage_max: cl.notifyMax,
            db_size_bytes_end: cl.dbSize,
        }),
        harness: () => ({ el_p99_ms: runLoopOn && runLoop.count > 0 ? ms(runLoop.percentile(99)) : 0 }),
        auditRowsPerS: () => (audit.first && audit.last && audit.last.t > audit.first.t ? Math.round(((audit.last.n - audit.first.n) * 1000 * 10) / (audit.last.t - audit.first.t)) / 10 : 0),
    };
}

/** S3: rows the run should have left terminal. Read after the drain and after terminals stop. */
export async function dbEnd(): Promise<{ runner_jobs_open: number; cli_sessions_open: number; runs_stuck: number; agent_runs_open: number }> {
    const r = await sql<{ runner_jobs_open: string; cli_sessions_open: string; runs_stuck: string; agent_runs_open: string }>`
        SELECT
            (SELECT count(*) FROM runner_jobs WHERE status IN ('queued', 'sent', 'running')) AS runner_jobs_open,
            (SELECT count(*) FROM cli_sessions WHERE status IN ('active', 'paused')) AS cli_sessions_open,
            (SELECT count(*) FROM workflow_runs WHERE status = 'running') AS runs_stuck,
            (SELECT count(*) FROM agent_runs WHERE status IN ('queued', 'in_progress')) AS agent_runs_open`.execute(testDb);
    const row = r.rows[0];
    return {
        runner_jobs_open: Number(row?.runner_jobs_open ?? 0),
        cli_sessions_open: Number(row?.cli_sessions_open ?? 0),
        runs_stuck: Number(row?.runs_stuck ?? 0),
        agent_runs_open: Number(row?.agent_runs_open ?? 0),
    };
}

/** Least-squares slope of one replica's heap after `from`, in MB per hour (recorded, no threshold). */
export function heapSlopeMbPerH(samples: readonly IReplicaSample[], replica: number, from: number): number {
    const pts = samples.filter((s) => s.replica === replica && s.t >= from);
    if (pts.length < 2) return 0;
    const xs = pts.map((s) => s.t / 3_600_000);
    const ys = pts.map((s) => s.heap / 2 ** 20);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let num = 0;
    let den = 0;
    for (let i = 0; i < xs.length; i++) {
        num += ((xs[i] as number) - mx) * ((ys[i] as number) - my);
        den += ((xs[i] as number) - mx) ** 2;
    }
    return den ? Math.round((num / den) * 100) / 100 : 0;
}
