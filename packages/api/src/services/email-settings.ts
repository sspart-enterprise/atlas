// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IEmailSettings, SmtpSecurity, UpdateEmailSettingsSchema } from '@atlas/shared';
import type { z } from 'zod';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { writeAudit } from './audit.js';
import { decrypt, encrypt } from './crypto.js';

// The org mail server (`org_settings.smtp_*`). The password is write-only:
// it leaves the server only decrypted for a send, never in a response, log
// line or audit detail.

export interface ISmtpConfig {
    host: string;
    port: number;
    security: SmtpSecurity;
    username: string | null;
    password: string | null;
    from: string;
}

const COLUMNS = [
    'smtp_host',
    'smtp_port',
    'smtp_security',
    'smtp_username',
    'smtp_password_enc',
    'smtp_from',
] as const;
const loadRow = () =>
    db.selectFrom('org_settings').select(COLUMNS).where('id', '=', 1).executeTakeFirstOrThrow();

export async function getEmailSettings(): Promise<IEmailSettings> {
    const row = await loadRow();
    return {
        host: row.smtp_host,
        port: row.smtp_port,
        security: row.smtp_security,
        username: row.smtp_username,
        password_set: !!row.smtp_password_enc,
        from_address: row.smtp_from,
        configured: !!row.smtp_host && !!row.smtp_from,
    };
}

export async function updateEmailSettings(
    input: z.infer<typeof UpdateEmailSettingsSchema>,
    actor: { user_id: string; ip: string | null }
): Promise<IEmailSettings> {
    const current = await loadRow();
    const passwordSet =
        input.password === undefined ? !!current.smtp_password_enc : input.password !== null;
    // A username with no password would only fail at send time; say so now.
    if (input.username && !passwordSet) {
        throw new ApiError('validation_error', 'A username needs a password', 400);
    }
    await db.transaction().execute(async (trx) => {
        await trx
            .updateTable('org_settings')
            .set({
                smtp_host: input.host,
                smtp_port: input.port,
                smtp_security: input.security,
                smtp_username: input.username,
                ...(input.password !== undefined
                    ? {
                          smtp_password_enc:
                              input.password === null ? null : encrypt(input.password),
                      }
                    : {}),
                smtp_from: input.from_address,
                updated_at: new Date().toISOString(),
            })
            .where('id', '=', 1)
            .execute();
        await writeAudit(
            {
                user_id: actor.user_id,
                action: 'email.update',
                target_type: 'org_settings',
                detail: {
                    host: input.host,
                    port: input.port,
                    security: input.security,
                    username: input.username,
                    from_address: input.from_address,
                    password_changed: input.password !== undefined,
                },
                ip: actor.ip,
            },
            trx
        );
    });
    return getEmailSettings();
}

/** Decrypted, for sending. Null until host and from address are set. */
export async function loadSmtp(): Promise<ISmtpConfig | null> {
    const row = await loadRow();
    if (!row.smtp_host || !row.smtp_from) return null;
    return {
        host: row.smtp_host,
        port: row.smtp_port,
        security: row.smtp_security,
        username: row.smtp_username,
        password: row.smtp_password_enc ? decrypt(row.smtp_password_enc) : null,
        from: row.smtp_from,
    };
}
