import type { Knex } from 'knex';

/**
 * Runs `fn` while holding the cluster-wide boot lock: two replicas booting at
 * once migrate and seed one after the other. The transaction-scoped lock goes
 * with the transaction, or with the connection if the process dies.
 */
export async function withBootLock<T>(knex: Knex, fn: () => Promise<T>): Promise<T> {
    return knex.transaction(async (trx) => {
        await trx.raw(`select pg_advisory_xact_lock(hashtext('atlas:boot'))`);
        return fn();
    });
}
