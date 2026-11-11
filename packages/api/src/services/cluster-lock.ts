import pg from 'pg';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { loadConfig } from '../config.js';

// Work that must run once across every API replica.

/**
 * Claim this round of a periodic job: true for exactly one caller per
 * `minGapMs`, on the database clock so a replica whose clock lags cannot
 * claim the same round again.
 */
export async function claimTick(name: string, minGapMs: number): Promise<boolean> {
    const won = await sql<{ name: string }>`
        INSERT INTO cluster_ticks (name, last_run_at) VALUES (${name}, now())
        ON CONFLICT (name) DO UPDATE SET last_run_at = now()
        WHERE cluster_ticks.last_run_at <= now() - make_interval(secs => ${minGapMs} / 1000.0)
        RETURNING name`.execute(db);
    return won.rows.length > 0;
}

// Lock sessions come from their own small pool (wave-5 preflight D1): a lock
// holder's `fn` queries the main pool, so if the locks held main-pool
// connections, ten held locks would leave `fn` no connection and wait forever.
// ponytail: at most 8 locks held per replica at once; a ninth waits for a free lock session.
let lockPool: pg.Pool | null = null;

function locks(): pg.Pool {
    if (!lockPool) {
        lockPool = new pg.Pool({
            connectionString: loadConfig().databaseUrl,
            max: 8,
            idleTimeoutMillis: 30_000,
            allowExitOnIdle: true,
            application_name: 'atlas-locks',
        });
        lockPool.on('error', (err) => {
            process.stderr.write(`[cluster-lock] idle connection lost: ${err.message}\n`);
        });
    }
    return lockPool;
}

const logLost = (err: Error) => {
    process.stderr.write(`[cluster-lock] lock connection lost: ${err.message}\n`);
};

/**
 * Run `fn` while holding the session advisory lock `key`, waiting for any
 * other session (on this or another replica) that holds it. `fn`'s own
 * queries use the main pool as usual.
 */
export async function withAdvisoryLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const conn = await locks().connect();
    conn.on('error', logLost);
    let healthy = false;
    try {
        await conn.query('select pg_advisory_lock(hashtext($1))', [key]);
        try {
            return await fn();
        } finally {
            await conn.query('select pg_advisory_unlock(hashtext($1))', [key]).then(
                () => {
                    healthy = true;
                },
                () => undefined,
            );
        }
    } finally {
        conn.off('error', logLost);
        // A connection whose unlock did not run may still hold the lock: close
        // it, which releases every lock of its session.
        conn.release(!healthy);
    }
}
