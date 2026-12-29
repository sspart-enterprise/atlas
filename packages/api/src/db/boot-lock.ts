// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import pg from 'pg';

/**
 * Runs `fn` while holding the cluster-wide boot lock: two replicas booting at
 * once migrate and seed one after the other. The transaction-scoped lock goes
 * with the transaction, or with the connection if the process dies.
 */
export async function withBootLock<T>(url: string, fn: () => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('atlas:boot'))`);
        return await fn();
    } finally {
        // Ends the transaction, and the lock with it.
        await client.end();
    }
}
