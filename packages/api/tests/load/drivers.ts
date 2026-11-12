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
