// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Load drivers. Each talks to the replicas directly (the harness is the
// balancer, so every sample knows which replica served it) and every cookie
// POST carries `origin: front.url`, the children's ATLAS_PUBLIC_URL (F19).
// State is bounded: open runs and per-run counters are dropped once booked
// (F15); latencies go to the Book's histograms.
import { sql } from 'kysely';
import { testDb } from '../_pg-db.js';
import type { ICluster } from './cluster.js';
import type { ILoadParams } from './params.js';
import type { Book } from './stats.js';

const DRAIN_MS = 5 * 60_000;

function postInit(c: ICluster, body: unknown, cookie = c.adminCookie): RequestInit {
    return { method: 'POST', headers: { cookie, origin: c.front.url, 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

// ── Tasks ────────────────────────────────────────────────────────────────────

export interface ITaskDriver {
    stop(): Promise<void>;
    /** Stop at once, without the drain (a failed run). */
    abort(): void;
    created: number;
    completed: number;
    /** error + cancelled (F3). */
    failed: number;
    /** waiting_for_owner: a park under load counts toward T11 (F3). */
    parked: number;
    /** Created and not finished when the drain gave up. */
    unfinished: number;
    createErrors: number;
    /** Completions between the end of warm-up and stop(), per minute. */
    runsPerMin(): number;
}

/**
 * Opening burst: `tasks` concurrent `POST /api/tasks`, alternating replicas;
 * then a closed loop that tops up to `tasks` unfinished runs every second, and
 * every `burstEveryMin` `burst` more at once. Dispatch latency per run is
 * `workflow_runs.started_at − items.created_at` (both on the database clock),
 * read when the run finishes.
 */
export function startTaskDriver(c: ICluster, p: ILoadParams, book: Book): ITaskDriver {
    /** item id → harness time it was created. Bounded by the Tasks in flight. */
    const open = new Map<string, number>();
    let created = 0;
    let completed = 0;
    let failed = 0;
    let parked = 0;
    let createErrors = 0;
    let inWindow = 0;
    let stoppedAt: number | null = null;
    let creating = true;
    let next = 0;
    let projectTurn = 0;

    const createOne = async (): Promise<void> => {
        const replica = c.replicas[next++ % c.replicas.length] as ICluster['replicas'][number];
        const project = c.projects[projectTurn++ % c.projects.length] as ICluster['projects'][number];
        try {
            const res = await fetch(
                `${replica.url}/api/tasks`,
                postInit(c, { project_id: project.id, title: `load ${created + 1}`, repo_ids: [project.repoId], workflow_id: project.workflowId }),
            );
            if (res.status !== 201) {
                createErrors++;
                return;
            }
            open.set(((await res.json()) as { id: string }).id, Date.now());
            created++;
            book.count('tasks_created');
        } catch {
            createErrors++;
        }
    };
    const createMany = (n: number) => Promise.all(Array.from({ length: Math.max(0, n) }, createOne));

    const reap = async (): Promise<void> => {
        if (open.size === 0) return;
        const rows = await sql<{ item_id: string; status: string; dispatch_ms: number | null }>`
            SELECT w.item_id, w.status, EXTRACT(EPOCH FROM (w.started_at - i.created_at)) * 1000 AS dispatch_ms
            FROM workflow_runs w JOIN items i ON i.id = w.item_id
            WHERE w.parent_workflow_run_id IS NULL
              AND w.item_id IN (${sql.join([...open.keys()])})
              AND w.status IN ('completed', 'error', 'cancelled', 'waiting_for_owner')`.execute(testDb);
        const now = Date.now();
        for (const r of rows.rows) {
            const at = open.get(r.item_id);
            if (at === undefined) continue;
            open.delete(r.item_id);
            if (r.dispatch_ms !== null) book.record('dispatch_ms', Number(r.dispatch_ms), at);
            if (r.status === 'completed') {
                completed++;
                book.count('runs_completed');
                if (now >= book.from && stoppedAt === null) inWindow++;
            } else if (r.status === 'waiting_for_owner') {
                parked++;
                book.count('runs_parked');
            } else {
                failed++;
                book.count('runs_failed');
            }
        }
    };

    let timer: NodeJS.Timeout | null = null;
    let running = true;
    const loop = async (): Promise<void> => {
        try {
            await reap();
            if (creating) await createMany(p.tasks - open.size);
        } catch {
            /* a failed poll is retried next second */
        }
        if (running) timer = setTimeout(() => void loop(), 1000);
    };
    void loop();
    const burst = creating && p.burstEveryMin > 0 ? setInterval(() => void (creating ? createMany(p.burst) : undefined), p.burstEveryMin * 60_000) : null;

    return {
        get created() {
            return created;
        },
        get completed() {
            return completed;
        },
        get failed() {
            return failed;
        },
        get parked() {
            return parked;
        },
        get unfinished() {
            return open.size;
        },
        get createErrors() {
            return createErrors;
        },
        abort() {
            creating = false;
            running = false;
            stoppedAt ??= Date.now();
            if (burst) clearInterval(burst);
            if (timer) clearTimeout(timer);
        },
        runsPerMin: () => {
            const end = stoppedAt ?? Date.now();
            const minutes = (end - book.from) / 60_000;
            return minutes > 0 ? Math.round((inWindow / minutes) * 10) / 10 : 0;
        },
        async stop() {
            creating = false;
            stoppedAt ??= Date.now();
            if (burst) clearInterval(burst);
            const deadline = Date.now() + DRAIN_MS;
            while (open.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1000));
            running = false;
            if (timer) clearTimeout(timer);
            await reap().catch(() => undefined);
        },
    };
}

// ── SSE ──────────────────────────────────────────────────────────────────────

const LOAD_LINE = /^load (\S+) (\d+) (\d+)$/;

export interface ISseDriver {
    /** Every stream answered 200. */
    ready: Promise<void>;
    stop(): Promise<void>;
    /** Lines missing from finished (completed) agent runs, summed over clients (F20). */
    lost(): number;
    /** Σ max(0, completed − notification_created seen) over clients. */
    notifyLost(completedRunsSinceConnect: number): number;
    /** Streams that ended before stop(). */
    dropped: number;
}

interface ISseClient {
    replica: number;
    connectedAt: number;
    /** run id → distinct line seqs seen; deleted once the run is booked (F15). */
    seen: Map<string, Set<number>>;
    notifications: number;
    abort: AbortController;
}

/**
 * `p.sse` streams on `GET /api/events` (admin), client j straight at
 * `replicas[j % count]`. A `load <run> <i> <ms>` line's latency is runner
 * send → client receive (one clock: the fake runner is in this process), so it
 * includes the holder → caller bus hop. It is filed by hops (F4):
 * (holder ≠ caller) + (caller ≠ client), where holder = the runner's
 * `connected_replica` and caller = `agent_runs.replica_id`, both read once
 * per run. 0 hops → `sse_same_ms`, ≥ 1 → `sse_cross_ms` (2 hops also go to
 * `sse_cross2_ms` for the ledger).
 */
export function startSseClients(c: ICluster, p: ILoadParams, book: Book): ISseDriver {
    const clients: ISseClient[] = [];
    let dropped = 0;
    let lost = 0;
    let stopping = false;
    /** run id → its caller and holder replica ids; dropped when booked. */
    const runs = new Map<string, Promise<{ caller: string | null; holder: string | null }>>();
    const where = (runId: string) => {
        let w = runs.get(runId);
        if (!w) {
            w = testDb
                .selectFrom('agent_runs')
                .leftJoin('runner_jobs', 'runner_jobs.agent_run_id', 'agent_runs.id')
                .leftJoin('runners', 'runners.id', 'runner_jobs.runner_id')
                .select(['agent_runs.replica_id as caller', 'runners.connected_replica as holder'])
                .where('agent_runs.id', '=', runId)
                .executeTakeFirst()
                .then((r) => ({ caller: r?.caller ?? null, holder: r?.holder ?? null }))
                .catch(() => ({ caller: null, holder: null }));
            runs.set(runId, w);
        }
        return w;
    };

    const onEvent = (cl: ISseClient, ev: { type?: string; output?: string }): void => {
        if (ev.type === 'notification_created') {
            cl.notifications++;
            return;
        }
        if (ev.type !== 'agent_output' || typeof ev.output !== 'string') return;
        const m = LOAD_LINE.exec(ev.output);
        if (!m) return;
        const now = Date.now();
        const [, runId, seq, sent] = m as unknown as [string, string, string, string];
        let s = cl.seen.get(runId);
        if (!s) cl.seen.set(runId, (s = new Set()));
        s.add(Number(seq));
        const ms = now - Number(sent);
        const client = c.replicaIds[cl.replica] ?? null;
        void where(runId).then(({ caller, holder }) => {
            const hops = (holder !== null && holder !== caller ? 1 : 0) + (caller !== client ? 1 : 0);
            book.record(hops === 0 ? 'sse_same_ms' : 'sse_cross_ms', ms, now);
            if (hops === 2) book.record('sse_cross2_ms', ms, now);
        });
    };

    const open = async (j: number): Promise<void> => {
        const replica = j % c.replicas.length;
        const cl: ISseClient = { replica, connectedAt: Date.now(), seen: new Map(), notifications: 0, abort: new AbortController() };
        const res = await fetch(`${(c.replicas[replica] as ICluster['replicas'][number]).url}/api/events`, { headers: { cookie: c.adminCookie }, signal: cl.abort.signal });
        if (res.status !== 200 || !res.body) throw new Error(`SSE client ${j}: GET /api/events → ${res.status}`);
        clients.push(cl);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        void (async () => {
            let buf = '';
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buf += dec.decode(value, { stream: true });
                    for (let i = buf.indexOf('\n\n'); i !== -1; i = buf.indexOf('\n\n')) {
                        const chunk = buf.slice(0, i);
                        buf = buf.slice(i + 2);
                        for (const ln of chunk.split('\n')) {
                            if (!ln.startsWith('data: ')) continue;
                            try {
                                onEvent(cl, JSON.parse(ln.slice(6)) as { type?: string; output?: string });
                            } catch {
                                /* not JSON */
                            }
                        }
                    }
                }
            } catch {
                /* aborted, or the replica went away */
            }
            if (!stopping) dropped++;
        })();
    };

    // Book agent runs that finished (completed, ≥ 2 s ago: F20): each client that was connected
    // when the run started should have seen all `p.lines` of it.
    let cursor: string | null = null;
    const book_ = async (): Promise<void> => {
        cursor ??= (await sql<{ now: string }>`SELECT now()::text AS now`.execute(testDb)).rows[0]?.now ?? null;
        if (cursor === null) return;
        const done = await sql<{ id: string; started: number | null; completed_at: string }>`
            SELECT id, EXTRACT(EPOCH FROM started_at) * 1000 AS started, completed_at::text AS completed_at
            FROM agent_runs
            WHERE status = 'completed' AND completed_at > ${cursor}::timestamptz AND completed_at <= now() - interval '2 seconds'
            ORDER BY completed_at`.execute(testDb);
        for (const r of done.rows) {
            const started = r.started === null ? 0 : Number(r.started);
            for (const cl of clients) {
                if (cl.connectedAt <= started) lost += Math.max(0, p.lines - (cl.seen.get(r.id)?.size ?? 0));
                cl.seen.delete(r.id);
            }
            runs.delete(r.id);
            cursor = r.completed_at;
        }
    };
    let timer: NodeJS.Timeout | null = null;
    const loop = (): void => {
        void book_()
            .catch(() => undefined)
            .finally(() => {
                if (!stopping) timer = setTimeout(loop, 2000);
            });
    };
    const ready = Promise.all(Array.from({ length: p.sse }, (_x, j) => open(j))).then(loop);
    ready.catch(() => undefined);

    return {
        ready,
        get dropped() {
            return dropped;
        },
        lost: () => lost,
        notifyLost: (completed) => clients.reduce((n, cl) => n + Math.max(0, completed - cl.notifications), 0),
        async stop() {
            await ready.catch(() => undefined);
            // The grace F20 allows, then one last booking before the streams close.
            await new Promise((r) => setTimeout(r, 2500));
            stopping = true;
            if (timer) clearTimeout(timer);
            await book_().catch(() => undefined);
            for (const cl of clients) {
                cl.abort.abort();
                cl.seen.clear();
            }
            runs.clear();
        },
    };
}

// ── Terminals ────────────────────────────────────────────────────────────────

const KEY_LINE = /k (\S+) (\d+) (\d+)/g;

export interface ITerminalDriver {
    /** Every session created and its viewer socket opened. */
    ready: Promise<void>;
    stop(): Promise<void>;
    /** Typed − echoed, after a 5 s grace at stop. */
    lost(): number;
}

/**
 * `p.terminals` sessions (`POST /api/cli/sessions`, admin, on one of the
 * admin's runners), each viewed over `/api/cli/sessions/:id/stream` straight at
 * `replicas[k % count]`. Types `k <session> <seq> <ms>\r` at `keysPerSec`;
 * each echo's latency is filed same/cross by the viewer's replica vs the
 * session runner's `connected_replica`.
 */
export function startTerminals(c: ICluster, p: ILoadParams, book: Book): ITerminalDriver {
    let typed = 0;
    let echoed = 0;
    const sessions: Array<{ id: string; replica: number; ws: WebSocket | null; timer: NodeJS.Timeout | null }> = [];

    const one = async (k: number): Promise<void> => {
        const replica = k % c.replicas.length;
        const r = c.replicas[replica] as ICluster['replicas'][number];
        const project = c.projects[k % c.projects.length] as ICluster['projects'][number];
        const res = await fetch(`${r.url}/api/cli/sessions`, postInit(c, { project_id: project.id, repo_id: project.repoId }));
        if (res.status !== 201) throw new Error(`terminal ${k}: POST /api/cli/sessions → ${res.status} ${await res.text()}`);
        const id = ((await res.json()) as { id: string }).id;
        const s = { id, replica, ws: null as WebSocket | null, timer: null as NodeJS.Timeout | null };
        sessions.push(s);
        const row = await testDb
            .selectFrom('cli_sessions')
            .innerJoin('runners', 'runners.id', 'cli_sessions.runner_id')
            .select('runners.connected_replica as holder')
            .where('cli_sessions.id', '=', id)
            .executeTakeFirst();
        const cross = (row?.holder ?? null) !== c.replicaIds[replica];
        const ws = new WebSocket(`${r.url.replace(/^http/, 'ws')}/api/cli/sessions/${id}/stream`, { headers: { cookie: c.adminCookie, origin: c.front.url } } as unknown as string[]);
        ws.binaryType = 'arraybuffer';
        s.ws = ws;
        let seq = 0;
        ws.onmessage = (ev) => {
            const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString('utf8');
            const now = Date.now();
            for (const m of text.matchAll(KEY_LINE)) {
                if (m[1] !== id) continue;
                echoed++;
                book.record(cross ? 'term_cross_ms' : 'term_same_ms', now - Number(m[3]), now);
            }
            // The first frame is the attach snapshot: the runner knows this viewer, so typing can start.
            s.timer ??= setInterval(() => {
                if (ws.readyState !== WebSocket.OPEN) return;
                ws.send(`k ${id} ${seq++} ${Date.now()}\r`);
                typed++;
            }, Math.max(1, Math.round(1000 / p.keysPerSec)));
        };
        ws.onerror = () => undefined;
    };
    const ready = Promise.all(Array.from({ length: p.terminals }, (_x, k) => one(k))).then(() => undefined);
    ready.catch(() => undefined);

    return {
        ready,
        lost: () => Math.max(0, typed - echoed),
        async stop() {
            await ready.catch(() => undefined);
            for (const s of sessions) if (s.timer) clearInterval(s.timer);
            await new Promise((r) => setTimeout(r, 5000));
            for (const s of sessions) s.ws?.close();
            await Promise.all(
                sessions.map((s) =>
                    fetch(`${(c.replicas[s.replica] as ICluster['replicas'][number]).url}/api/cli/sessions/${s.id}/stop`, postInit(c, { open_pull_request: false })).catch(() => undefined),
                ),
            );
        },
    };
}

// ── API reads ────────────────────────────────────────────────────────────────

/** `p.apiRps` reads per second over five list/detail routes, alternating replicas (open loop). */
export function startApiDriver(c: ICluster, p: ILoadParams, book: Book): { stop(): Promise<void>; errors: number } {
    let errors = 0;
    let n = 0;
    let recentTask: string | null = null;
    const inFlight = new Set<Promise<void>>();
    const refresh = async () => {
        const r = await testDb.selectFrom('items').select('id').where('type', '=', 'task').orderBy('created_at', 'desc').limit(1).executeTakeFirst();
        recentTask = r?.id ?? null;
    };
    const paths = () => ['/api/tasks', '/api/counts', '/api/notifications', '/api/projects/task-summary', ...(recentTask ? [`/api/tasks/${recentTask}/full`] : [])];
    const fire = (): void => {
        const list = paths();
        const path = list[n % list.length] as string;
        const r = c.replicas[n % c.replicas.length] as ICluster['replicas'][number];
        n++;
        const t0 = Date.now();
        const req = fetch(`${r.url}${path}`, { headers: { cookie: c.adminCookie }, signal: AbortSignal.timeout(30_000) })
            .then(async (res) => {
                await res.arrayBuffer();
                book.record('api_ms', Date.now() - t0, t0);
                if (res.status < 200 || res.status >= 300) errors++;
            })
            .catch(() => {
                errors++;
            })
            .finally(() => inFlight.delete(req));
        inFlight.add(req);
    };
    const tick = p.apiRps > 0 ? setInterval(fire, Math.max(1, Math.round(1000 / p.apiRps))) : null;
    const refresher = setInterval(() => void refresh().catch(() => undefined), 5000);
    void refresh().catch(() => undefined);
    return {
        get errors() {
            return errors;
        },
        async stop() {
            if (tick) clearInterval(tick);
            clearInterval(refresher);
            await Promise.all(inFlight);
        },
    };
}

// ── Audit fan-out ────────────────────────────────────────────────────────────

/**
 * Every `p.fanoutMs`, the member logs in and out on alternating replicas: two
 * `audit_log` rows each (the sampler's delta gives `audit_rows_per_s`).
 * Notification fan-out is the per-run owner notification the SSE clients count.
 */
export function startFanout(c: ICluster, p: ILoadParams): { stop(): Promise<void>; errors: number } {
    let errors = 0;
    let n = 0;
    // One login/logout at a time: a tick that finds the previous one still going is skipped, so nothing queues up.
    let busy: Promise<void> | null = null;
    const once = async (): Promise<void> => {
        const r = c.replicas[n++ % c.replicas.length] as ICluster['replicas'][number];
        const login = await fetch(`${r.url}/api/auth/login`, { method: 'POST', headers: { origin: c.front.url, 'content-type': 'application/json' }, body: JSON.stringify(c.memberCreds) });
        await login.arrayBuffer();
        const cookie = login.headers.getSetCookie()[0]?.split(';')[0];
        if (login.status !== 200 || !cookie) {
            errors++;
            return;
        }
        const out = await fetch(`${r.url}/api/auth/logout`, { method: 'POST', headers: { cookie, origin: c.front.url } });
        await out.arrayBuffer();
        if (out.status !== 204) errors++;
    };
    const tick =
        p.fanoutMs > 0
            ? setInterval(() => {
                  busy ??= once()
                      .catch(() => void errors++)
                      .finally(() => {
                          busy = null;
                      });
              }, p.fanoutMs)
            : null;
    return {
        get errors() {
            return errors;
        },
        async stop() {
            if (tick) clearInterval(tick);
            await busy;
        },
    };
}
