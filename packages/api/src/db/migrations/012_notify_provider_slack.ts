import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE users DROP CONSTRAINT users_notify_provider_check`);
    await knex.raw(
        `ALTER TABLE users ADD CONSTRAINT users_notify_provider_check CHECK (notify_provider = ANY (ARRAY['telegram'::text, 'teams'::text, 'slack'::text]))`,
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`UPDATE users SET notify_provider = 'telegram' WHERE notify_provider = 'slack'`);
    await knex.raw(`ALTER TABLE users DROP CONSTRAINT users_notify_provider_check`);
    await knex.raw(
        `ALTER TABLE users ADD CONSTRAINT users_notify_provider_check CHECK (notify_provider = ANY (ARRAY['telegram'::text, 'teams'::text]))`,
    );
}
