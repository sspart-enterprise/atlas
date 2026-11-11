import type { Knex } from 'knex';

// The org mail server for Email notifications. The password is stored
// encrypted (services/crypto.ts), like the OIDC client secret. Users may pick
// 'email' as their notification channel.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            ADD COLUMN smtp_host text,
            ADD COLUMN smtp_port integer NOT NULL DEFAULT 587,
            ADD COLUMN smtp_security text NOT NULL DEFAULT 'starttls'
                CONSTRAINT org_settings_smtp_security_check CHECK (smtp_security IN ('starttls', 'tls', 'none')),
            ADD COLUMN smtp_username text,
            ADD COLUMN smtp_password_enc text,
            ADD COLUMN smtp_from text
    `);
    await knex.raw(`ALTER TABLE users DROP CONSTRAINT users_notify_provider_check`);
    await knex.raw(
        `ALTER TABLE users ADD CONSTRAINT users_notify_provider_check CHECK (notify_provider = ANY (ARRAY['telegram'::text, 'teams'::text, 'slack'::text, 'email'::text]))`,
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`UPDATE users SET notify_provider = 'telegram' WHERE notify_provider = 'email'`);
    await knex.raw(`ALTER TABLE users DROP CONSTRAINT users_notify_provider_check`);
    await knex.raw(
        `ALTER TABLE users ADD CONSTRAINT users_notify_provider_check CHECK (notify_provider = ANY (ARRAY['telegram'::text, 'teams'::text, 'slack'::text]))`,
    );
    await knex.raw(`
        ALTER TABLE org_settings
            DROP COLUMN smtp_from,
            DROP COLUMN smtp_password_enc,
            DROP COLUMN smtp_username,
            DROP COLUMN smtp_security,
            DROP COLUMN smtp_port,
            DROP COLUMN smtp_host
    `);
}
