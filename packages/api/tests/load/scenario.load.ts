// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The load scenario (Wave 9): `pnpm -F @atlas/api test:load`. One `it` per
// replica count in LOAD_REPLICAS (cluster → drivers → sampler → steady phase →
// drain → results → stop), then the verdict across them. Never part of
// `pnpm test` or CI. One scenario at a time, on atlas_test_load only, never
// alongside `pnpm e2e` or `test:runner-e2e` on the same Postgres.
//
// Results: <LOAD_OUT>/<ISO time>-<1r|2r>[-soak]/ with samples.ndjson,
// minutes.ndjson, summary.json and pids.json (the children's PIDs, for a
// `ps -p` hygiene check; never kill by name or port).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { closeTestDb, testDb } from '../_pg-db.js';
import { sleep } from '../runner-e2e/_replicas.js';
import { startCluster, type ICluster } from './cluster.js';
import { startApiDriver, startFanout, startSseClients, startTaskDriver, startTerminals } from './drivers.js';
import { readLoadParams, type ILoadParams } from './params.js';
import { dbEnd, heapSlopeMbPerH, startSampler, type ISampler } from './sampler.js';
import { Book, baselineDrift, evaluate, rssVerdict, verdict, type IThresholdResult } from './stats.js';
import { THRESHOLDS } from './thresholds.js';

const p = readLoadParams(process.env);
const SELFTEST = !!process.env['LOAD_SELFTEST_KILL'];
const STEP_TIMEOUT = (p.warmupMin + p.durationMin + 15) * 60_000;

interface IScenarioResult {
    dir: string;
    metrics: Record<string, unknown> & {
        runs_completed: number;
        runs_failed: number;
        runs_per_min: number;
        runner_reconnects: number;
        sse_lost: number;
        notify_lost: number;
        term_lost: number;
        api_errors: number;
    };
    counts: { sse_same: number; sse_cross: number; term: number };
    created: number;
    replicaLines: number[];
    thresholds: IThresholdResult[];
}

/** Every cluster not yet stopped: a timed-out scenario's promise is never cancelled, so its cluster may outlive its `it`. */
const live = new Set<ICluster>();

async function machine(): Promise<Record<string, unknown>> {
    const v = await sql<{ version: string; max_connections: string }>`SELECT current_setting('server_version') AS version, current_setting('max_connections') AS max_connections`.execute(testDb);
    return {
        os: `${platform()} ${release()}`,
        arch: arch(),
        cpus: cpus().length,
        mem_gb: Math.round(totalmem() / 2 ** 30),
        node: process.version,
        pg_version: v.rows[0]?.version ?? null,
        max_connections: Number(v.rows[0]?.max_connections ?? 0),
    };
}

function gitSha(): string | null {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    } catch {
        return null;
    }
}

/** Races `work` against the sampler's `dead`, so a replica exit fails the run at once. */
const watch = <T>(s: ISampler, work: Promise<T>): Promise<T> => Promise.race([work, s.dead]);

async function runScenario(params: ILoadParams, count: 1 | 2, opts: { kill?: { afterMs: number; at: number; failedAt: number } } = {}): Promise<IScenarioResult> {
    const startedAt = new Date();
    const dir = join(params.outDir, `${startedAt.toISOString().replace(/[:.]/g, '-')}-${count}r${params.soak ? '-soak' : ''}`);
    mkdirSync(dir, { recursive: true });
    // One scenario at a time on the load DB: stop any cluster a timed-out scenario left running before truncating under it.
    await Promise.all([...live].map((c) => c.stop()));
    live.clear();
    const c = await startCluster(params, count, dir);
    live.add(c);
    let killTimer: NodeJS.Timeout | null = null;
    /** Best-effort stops for a run that fails part way: no drain, just no timers left behind. */
    const halt: Array<() => unknown> = [];
    try {
        const book = new Book();
        const steadyStart = Date.now();
        book.from = steadyStart + params.warmupMin * 60_000;
        const sampler = startSampler(c, params, dir, book);
        // Streams and terminals first, so they see every run from the opening burst on.
        halt.push(() => sampler.stop());
        const sse = params.sse > 0 ? startSseClients(c, params, book) : null;
        const terms = params.terminals > 0 ? startTerminals(c, params, book) : null;
        halt.push(() => sse?.stop(), () => terms?.stop());
        await watch(sampler, Promise.all([sse?.ready, terms?.ready]));
        const tasks = startTaskDriver(c, params, book);
        const api = startApiDriver(c, params, book);
        const fanout = startFanout(c, params);
        halt.push(() => tasks.abort(), () => api.stop(), () => fanout.stop());
        const kill = opts.kill;
        if (kill) {
            killTimer = setTimeout(() => {
                kill.at = Date.now();
                c.replicas[0]?.kill();
            }, kill.afterMs);
        }

        await watch(sampler, sleep(params.durationMin * 60_000));
        await watch(sampler, Promise.all([api.stop(), fanout.stop()]));
        await watch(sampler, tasks.stop());
        // S2 / T7, first half: after the drain, the job and output registries are empty and the bus
        // queue reaches 0 within 5 s.
        const readAll = () => watch(sampler, Promise.all(c.replicas.map((_r, i) => sampler.read(i))));
        let end = await readAll();
        for (const deadline = Date.now() + 5000; end.some((e) => e.bus.queue > 0) && Date.now() < deadline; end = await readAll()) await sleep(500);
        await watch(sampler, Promise.all([sse?.stop(), terms?.stop()]));
        // S2, second half: once the clients close, the SSE streams and terminal viewers reach 0 (≤ 30 s).
        let closed = await readAll();
        for (const deadline = Date.now() + 30_000; closed.some((e) => e.sse_streams > 0 || e.terminal_viewers > 0) && Date.now() < deadline; closed = await readAll()) await sleep(1000);
        // S3: a Task's or terminal's last job (a terminal's kill, then its checkout cleanup) is answered just
        // after the HTTP call that caused it returns, so let in-flight jobs settle (≤ 30 s) before reading.
        let db_end = await dbEnd();
        for (const deadline = Date.now() + 30_000; Object.values(db_end).some((n) => n > 0) && Date.now() < deadline; db_end = await dbEnd()) await sleep(1000);
        await sampler.stop();

        const replicas = sampler.replicas().map((r, i) => ({ ...r, bus_queue_end: end[i]?.bus.queue ?? r.bus_queue_end }));
        const soak = {
            // S1 only in a soak: 5-minute RSS medians after warm-up, each ≤ 1.10 × the first (times in ms: F16).
            ...(params.soak
                ? {
                      rss: c.replicas.map((_r, i) => {
                          const v = rssVerdict(
                              sampler.samples.filter((x) => x.replica === i).map((x) => ({ t: x.t, rss: x.rss })),
                              steadyStart,
                              params.warmupMin * 60_000,
                              5 * 60_000,
                              0.1,
                          );
                          return { replica: i, pass: v.pass, baseline: v.baseline, worst: v.worst, ratio: v.baseline ? Math.round((v.worst / v.baseline) * 1000) / 1000 : null, windows: v.windows.length };
                      }),
                  }
                : {}),
            leaks: c.replicas.map((_r, i) => ({
                replica: i,
                pending_jobs: end[i]?.pending_jobs ?? -1,
                run_output_entries: end[i]?.run_output_entries ?? -1,
                bus_queue: end[i]?.bus.queue ?? -1,
                sse_streams: closed[i]?.sse_streams ?? -1,
                terminal_viewers: closed[i]?.terminal_viewers ?? -1,
            })),
            db_end,
            heap_slope_mb_per_h: c.replicas.map((_r, i) => heapSlopeMbPerH(sampler.samples, i, book.from)),
        };
        // A latency with no samples is absent (its thresholds read null), not a vacuous 0.
        const hist = (name: string) => (book.hist(name).count > 0 ? { [name]: book.hist(name).summary() } : {});
        const metrics = {
            runs_completed: tasks.completed,
            runs_failed: tasks.failed,
            runs_parked: tasks.parked,
            runs_unfinished: tasks.unfinished,
            task_create_errors: tasks.createErrors,
            runs_per_min: tasks.runsPerMin(),
            dispatch_ms: book.hist('dispatch_ms').summary(),
            ...hist('api_ms'),
            api_errors: api.errors,
            fanout_errors: fanout.errors,
            ...hist('sse_same_ms'),
            ...hist('sse_cross_ms'),
            ...hist('sse_cross2_ms'),
            sse_lost: sse?.lost() ?? 0,
            sse_streams_dropped: sse?.dropped ?? 0,
            notify_lost: sse?.notifyLost(tasks.completed) ?? 0,
            ...hist('term_same_ms'),
            ...hist('term_cross_ms'),
            term_lost: terms?.lost() ?? 0,
            audit_rows_per_s: sampler.auditRowsPerS(),
            runner_reconnects: c.runners.reduce((n, r) => n + r.reconnects, 0),
            sample_errors: sampler.errors,
            replicas,
            cluster: sampler.cluster(),
            harness: sampler.harness(),
            soak,
        };
        const thresholds = evaluate(metrics, THRESHOLDS);
        const notes = [
            'Log-sink drain (W8): every replica runs a 5 s startLogSinkDrain timer plus tryWithAdvisoryLock per due sink. No sinks are configured under load, so its cost is one main-pool query per 5 s per replica (pre-flight F22).',
            ...(tasks.unfinished ? [`${tasks.unfinished} Task run(s) still unfinished after the 5-minute drain.`] : []),
            ...(params.soak ? ['After a soak, drop the database: dropdb atlas_test_load (pre-flight F26).'] : []),
        ];
        let drift: ReturnType<typeof baselineDrift> = [];
        if (params.baseline) {
            const b = JSON.parse(readFileSync(params.baseline, 'utf8')) as Record<string, Record<string, unknown> | undefined>;
            const base = b[`${count}r`] ?? b;
            drift = baselineDrift(metrics, (base['metrics'] as Record<string, unknown> | undefined) ?? base);
        }
        writeFileSync(
            join(dir, 'summary.json'),
            JSON.stringify(
                {
                    scenario: `${count}r`,
                    params,
                    machine: await machine(),
                    git_sha: gitSha(),
                    started_at: startedAt.toISOString(),
                    duration_s: Math.round((Date.now() - startedAt.getTime()) / 1000),
                    metrics,
                    thresholds,
                    verdict: verdict(thresholds),
                    baseline_drift: drift,
                    notes,
                },
                null,
                2,
            ),
        );
        const replicaLines = c.replicas.map((_r, i) => sampler.samples.filter((s) => s.replica === i).length);
        const counts = { sse_same: book.hist('sse_same_ms').count, sse_cross: book.hist('sse_cross_ms').count, term: book.hist('term_same_ms').count + book.hist('term_cross_ms').count };
        return { dir, metrics, created: tasks.created, replicaLines, thresholds, counts };
    } catch (err) {
        if (opts.kill) opts.kill.failedAt = Date.now();
        for (const h of halt) {
            try {
                void Promise.resolve(h()).catch(() => undefined);
            } catch {
                /* best effort */
            }
        }
        throw err;
    } finally {
        if (killTimer) clearTimeout(killTimer);
        await c.stop();
        live.delete(c);
    }
}

function table(results: IThresholdResult[]): string {
    return results.map((r) => `${r.pass === null ? ' -- ' : r.pass ? 'pass' : 'FAIL'}  ${r.id.padEnd(4)} ${r.metric.padEnd(36)} ${String(r.value ?? 'n/a').padStart(12)}  limit ${r.limit}`).join('\n');
}

const ran = new Map<1 | 2, IScenarioResult>();

describe('load', () => {
    afterAll(async () => {
        await Promise.all([...live].map((c) => c.stop()));
        await closeTestDb();
    });

    for (const count of p.replicas) {
        it.skipIf(SELFTEST)(
            `${count} replica${count === 2 ? 's' : ''}`,
            async () => {
                const r = await runScenario(p, count);
                ran.set(count, r);
                expect(r.metrics.runs_failed).toBe(0);
                expect(r.metrics.runs_completed).toBe(r.created);
                expect(r.metrics.runner_reconnects).toBe(0);
                for (const n of r.replicaLines) expect(n).toBeGreaterThanOrEqual(1);
                // Soak checks run in every scenario; S1 (RSS) only in a soak.
                expect(r.metrics['soak']).toBeDefined();
                const of = (id: string) => r.thresholds.filter((t) => t.id === id);
                for (const id of ['S2', 'S3', 'S4']) expect(of(id).every((t) => t.pass !== null)).toBe(true);
                expect(of('S1').every((t) => (p.soak ? t.pass !== null : t.pass === null))).toBe(true);
                expect(r.metrics.sse_lost).toBe(0);
                expect(r.metrics.notify_lost).toBe(0);
                expect(r.metrics.term_lost).toBe(0);
                expect(r.metrics.api_errors).toBe(0);
                if (count === 2) {
                    // Review Focus 5: both classes of SSE sample exist, so neither can hide the other.
                    if (p.sse > 0) expect(r.counts.sse_same > 0 && r.counts.sse_cross > 0).toBe(true);
                    if (p.terminals > 0) expect(r.counts.term).toBeGreaterThan(0);
                }
            },
            STEP_TIMEOUT,
        );
    }

    it.skipIf(SELFTEST)('verdict', () => {
        const extra: IThresholdResult[] = [];
        const one = ran.get(1);
        const two = ran.get(2);
        if (one && two && one.metrics.runs_per_min > 0) {
            extra.push(...evaluate({ ratio: { runs_per_min_2_over_1: Math.round((two.metrics.runs_per_min / one.metrics.runs_per_min) * 100) / 100 } }, THRESHOLDS.filter((t) => t.id === 'T9')));
        }
        const all = [...[...ran.entries()].flatMap(([n, r]) => r.thresholds.map((t) => ({ ...t, metric: `${n}r ${t.metric}` }))), ...extra];
        console.log(`\nload verdict: ${verdict(all)}\n${table(all)}\nresults: ${[...ran.values()].map((r) => r.dir).join(', ')}\n`);
        expect(ran.size).toBe(p.replicas.length);
        expect(verdict(all)).toBe('pass');
    });

    // Review Focus 3: a replica that dies mid-run fails the run at once, naming it.
    it.runIf(SELFTEST)(
        'aborts when a replica exits',
        async () => {
            const kill = { afterMs: 20_000, at: 0, failedAt: 0 };
            const err = await runScenario({ ...p, replicas: [1] }, 1, { kill }).then(
                () => null,
                (e: unknown) => e as Error,
            );
            expect(err?.message).toMatch(/replica 0 exited/);
            expect(kill.at).toBeGreaterThan(0);
            expect(kill.failedAt - kill.at).toBeLessThanOrEqual(2 * p.sampleMs);
        },
        STEP_TIMEOUT,
    );
});
