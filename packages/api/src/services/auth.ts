import type { z } from 'zod';
import type { IAuthConfig, IOrgSettings, UpdateSsoSchema } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { writeAudit } from './audit.js';
import { encrypt } from './crypto.js';
import { getOrgSettings } from './org-settings.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { createSession } from './sessions.js';
import { findUserByEmail, type UserRow } from './users.js';

const INVALID_LOGIN = 'Invalid email or password';

// A real scrypt hash to verify against when the email is unknown, so a miss
// costs the same time as a wrong password and response timing doesn't reveal
// which emails exist.
let dummyHash: Promise<string> | null = null;

export async function getAuthConfig(): Promise<IAuthConfig> {
    const row = await db
        .selectFrom('org_settings')
        .select(['org_name', 'local_login_enabled', 'oidc_issuer', 'oidc_client_id', 'oidc_client_secret_enc'])
        .where('id', '=', 1)
        .executeTakeFirstOrThrow();
    return {
        org_name: row.org_name,
        local_login_enabled: row.local_login_enabled,
        oidc_enabled: !!(row.oidc_issuer && row.oidc_client_id && row.oidc_client_secret_enc),
    };
}

/** Break-glass password login (spec §3.2). Every failure is the same 401. */
export async function loginLocal(
    email: string,
    password: string,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ user: UserRow; session: { token: string; expires_at: Date } }> {
    const [user, config] = await Promise.all([findUserByEmail(email), getAuthConfig()]);
    dummyHash ??= hashPassword('atlas-timing-equaliser');
    const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash));
    if (!user || !user.password_hash || !ok || user.status !== 'active' || !config.local_login_enabled) {
        throw new ApiError('unauthorized', INVALID_LOGIN, 401);
    }
    await db.updateTable('users').set({ last_login_at: new Date().toISOString() }).where('id', '=', user.id).execute();
    await writeAudit({ user_id: user.id, action: 'auth.login', detail: { method: 'local' }, ip: meta.ip });
    return { user, session: await createSession(user.id, meta) };
}

export async function updateSso(
    input: z.infer<typeof UpdateSsoSchema>,
    actor: { user_id: string; ip: string | null },
): Promise<IOrgSettings> {
    const current = await db.selectFrom('org_settings').select('oidc_client_secret_enc').where('id', '=', 1).executeTakeFirstOrThrow();
    const secretSet = !!input.client_secret || !!current.oidc_client_secret_enc;
    // Turning off the break-glass door before SSO can open is a lockout.
    if (input.local_login_enabled === false && !secretSet) {
        throw new ApiError('conflict', 'Configure single sign-on (including the client secret) before disabling local login', 409);
    }
    const domains = input.allowed_domains.map((d) => d.toLowerCase());
    await db
        .updateTable('org_settings')
        .set({
            oidc_issuer: input.issuer,
            oidc_client_id: input.client_id,
            ...(input.client_secret ? { oidc_client_secret_enc: encrypt(input.client_secret) } : {}),
            oidc_allowed_domains: domains,
            oidc_admin_group: input.admin_group,
            ...(input.local_login_enabled !== undefined ? { local_login_enabled: input.local_login_enabled } : {}),
            updated_at: new Date().toISOString(),
        })
        .where('id', '=', 1)
        .execute();
    await writeAudit({
        user_id: actor.user_id,
        action: 'sso.update',
        target_type: 'org_settings',
        detail: {
            issuer: input.issuer,
            client_id: input.client_id,
            allowed_domains: domains,
            admin_group: input.admin_group,
            client_secret_changed: !!input.client_secret,
            ...(input.local_login_enabled !== undefined ? { local_login_enabled: input.local_login_enabled } : {}),
        },
        ip: actor.ip,
    });
    return getOrgSettings();
}
