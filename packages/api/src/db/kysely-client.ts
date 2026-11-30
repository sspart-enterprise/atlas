import { Kysely, PostgresDialect } from 'kysely';
import type { LogEvent as KyselyLogEvent } from 'kysely';
import pg from 'pg';
import { loadConfig } from '../config.js';
import type { DB } from './types.js';

const { Pool } = pg;

function createPool(): pg.Pool {
    const config = loadConfig();
    const p = new Pool({
        connectionString: config.databaseUrl,
        max: 10,
        idleTimeoutMillis: 30_000,
        application_name: 'atlas-api',
    });
    // A Postgres restart or failover kills idle pooled connections; pg-pool
    // reports that as an 'error' event, which crashes the process unless
    // something listens. The pool already drops the dead client and opens a
    // new one on the next query, so logging is all that is needed.
    p.on('error', (err) => {
        process.stderr.write(`[db] idle connection lost: ${err.message}\n`);
    });
    // The work-scope predicates (`coalesce((select …))` in services/authz.ts)
    // inflate plan costs past jit_above_cost, so Postgres JIT-compiles ordinary
    // list queries and spends 100–450 ms compiling to save a few. A SET (not the
    // `options` startup parameter) so a session-mode pooler accepts it; it is
    // queued ahead of the client's first query.
    p.on('connect', (client) => {
        client.query('SET jit = off').catch((err: Error) => {
            process.stderr.write(`[db] SET jit = off failed: ${err.message}\n`);
        });
    });
    return p;
}

let pool: pg.Pool | null = null;
let kysely: Kysely<DB> | null = null;

function getPool(): pg.Pool {
    if (!pool) pool = createPool();
    return pool;
}

export interface IPoolStats {
    total: number;
    idle: number;
    waiting: number;
}

/** Zeros before the pool exists. */
export function mainPoolStats(): IPoolStats {
    return pool ? { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } : { total: 0, idle: 0, waiting: 0 };
}

function getDb(): Kysely<DB> {
    if (!kysely) {
        kysely = new Kysely<DB>({
            dialect: new PostgresDialect({ pool: getPool() }),
            log: buildKyselyLog(),
        });
    }
    return kysely;
}

// Audit 2026-06-09 — Kysely query-timing log.
//
// Two modes:
//   - ATLAS_PERF=1: log every query (level=query) at info via stderr.
//   - ATLAS_SLOW_QUERY_MS=<n> (default 100): always log queries
//     ≥ n ms at warn via stderr regardless of ATLAS_PERF.
//
// Writes structured JSON so it can be grepped + fed back into the
// baseline ndjson. No pino here — kysely-client is initialized once
// at boot before the fastify logger exists.
export function buildKyselyLog(): (event: KyselyLogEvent) => void {
    const perfEnabled = process.env['ATLAS_PERF'] === '1';
    const slowThresholdMs = Number(process.env['ATLAS_SLOW_QUERY_MS'] ?? 100);
    return (event) => {
        const durationMs = Math.round(event.queryDurationMillis * 100) / 100;
        const slow = durationMs >= slowThresholdMs;
        if (event.level === 'query' && !perfEnabled && !slow) return;
        const sql = event.query.sql;
        const truncatedSql = sql.length > 400 ? `${sql.slice(0, 400)}…` : sql;
        const fields = {
            tag: 'atlas:perf:query',
            level: event.level,
            duration_ms: durationMs,
            slow,
            sql: truncatedSql,
            params: event.query.parameters.slice(0, 10),
        };
        process.stderr.write(`${JSON.stringify(fields)}\n`);
    };
}

// Kysely uses class-private fields, which a generic Proxy can't forward. Make
// `db` a lazy getter so the first import doesn't connect, but subsequent
// `db.selectFrom(...)` calls go directly to the underlying instance.
let _dbCache: Kysely<DB> | null = null;

/** Destroys the pool; the next use of `db` opens a new one (the load harness seeds once per scenario). */
export async function closeDb(): Promise<void> {
    if (kysely) {
        await kysely.destroy();
        kysely = null;
    }
    pool = null;
    _dbCache = null;
}

export const db: Kysely<DB> = new Proxy({} as Kysely<DB>, {
    get(_t, prop) {
        if (!_dbCache) _dbCache = getDb();
        const v = (_dbCache as unknown as Record<string | symbol, unknown>)[prop];
        return typeof v === 'function' ? (v as (...args: unknown[]) => unknown).bind(_dbCache) : v;
    },
});
