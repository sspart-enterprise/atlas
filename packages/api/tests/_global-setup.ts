// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Vitest globalSetup. Runs ONCE before any test file loads. Responsible for:
//   1. Computing the test DATABASE_URL (default: atlas_test on the local PG).
//   2. Ensuring the test DB exists (CREATE DATABASE if missing).
//   3. Running the migrations against it.
//
// The actual `DATABASE_URL` override is set by vitest.config.ts `test.env`
// so it lands in the test process's `process.env` BEFORE any service module
// imports `kysely-client.ts`. This setup just ensures the DB on the other
// end is ready.

import pg from 'pg';
import { migrateLatest } from '../src/db/migrate.js';

const { Client } = pg;

const DEFAULT_TEST_URL = 'postgres://atlas:atlas@localhost:5500/atlas_test';

function parseDbName(url: string): { adminUrl: string; dbName: string } {
    // postgres://user:pass@host:port/dbname
    const u = new URL(url);
    const dbName = u.pathname.replace(/^\//, '');
    u.pathname = '/postgres'; // connect to maintenance DB for CREATE DATABASE
    return { adminUrl: u.toString(), dbName };
}

async function ensureDatabase(testUrl: string): Promise<void> {
    const { adminUrl, dbName } = parseDbName(testUrl);
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
        const r = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
        if (r.rowCount === 0) {
            // CREATE DATABASE can't be parameterised; safe because dbName is from
            // our own DATABASE_URL, not user input.
            await admin.query(`CREATE DATABASE "${dbName}"`);
        }
    } finally {
        await admin.end();
    }
}

// The test DB persists between runs, so one migrated before a baseline squash
// records migrations that no longer exist on disk, or that changed on a branch,
// and is refused. Squashes are fresh installs by design: rebuild the DB.
async function migrateOrRebuild(testUrl: string): Promise<void> {
    try {
        await migrateLatest(testUrl, () => {});
    } catch (err) {
        if (!/does not have|was edited/.test(err instanceof Error ? err.message : String(err))) throw err;
        const { adminUrl, dbName } = parseDbName(testUrl);
        const admin = new Client({ connectionString: adminUrl });
        await admin.connect();
        try {
            await admin.query(`DROP DATABASE "${dbName}" WITH (FORCE)`);
        } finally {
            await admin.end();
        }
        await ensureDatabase(testUrl);
        await migrateLatest(testUrl, () => {});
    }
}

// One clone of the migrated DB per worker (`tests/_worker-db.ts` names them
// `<db>_w<N>`). CREATE DATABASE … TEMPLATE copies schema and seed rows in one
// file-level copy, far faster than migrating each. Rebuilt every run so a
// clone never lags a new migration.
async function cloneWorkerDatabases(testUrl: string, workers: number): Promise<void> {
    if (workers < 2) return;
    const { adminUrl, dbName } = parseDbName(testUrl);
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    try {
        for (let i = 1; i <= workers; i++) {
            await admin.query(`DROP DATABASE IF EXISTS "${dbName}_w${i}" WITH (FORCE)`);
            await admin.query(`CREATE DATABASE "${dbName}_w${i}" TEMPLATE "${dbName}"`);
        }
    } finally {
        await admin.end();
    }
}

export default async function setup(): Promise<() => Promise<void>> {
    // The same precedence as vitest.config.ts's test.env, which the workers get.
    // Not DATABASE_URL: importing migrate.js loads the root .env, so that is the dev DB.
    const testUrl = process.env['TEST_DATABASE_URL'] ?? DEFAULT_TEST_URL;
    if (!testUrl.includes('_test')) {
        // Guardrail: refuse to nuke a non-test DB by accident.
        throw new Error(
            `vitest globalSetup refuses to run migrations against ${testUrl} — DB name must contain '_test'.`,
        );
    }
    // Two vitest processes on the same test DB TRUNCATE each other's rows
    // mid-test. Hold a session advisory lock (on the maintenance DB, so it
    // doesn't block CREATE DATABASE) for the whole run: a second run waits
    // for the first instead of failing at random.
    const { adminUrl, dbName } = parseDbName(testUrl);
    const runLock = new Client({ connectionString: adminUrl });
    await runLock.connect();
    const lockKey = `atlas-vitest:${dbName}`;
    const got = await runLock.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [lockKey]);
    if (!got.rows[0]?.ok) {
        console.warn(`[vitest] another api test run holds ${dbName}; waiting for it to finish…`);
        await runLock.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey]);
    }

    await ensureDatabase(testUrl);
    await migrateOrRebuild(testUrl);
    await cloneWorkerDatabases(testUrl, Number(process.env['ATLAS_TEST_WORKERS']) || 1);

    return async () => {
        // The test DB persists between runs so reruns skip the CREATE/migrate
        // cost; ending the session releases the run lock.
        await runLock.end();
    };
}
