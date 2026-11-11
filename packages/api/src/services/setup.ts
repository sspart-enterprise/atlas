import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { ISetupStatus, SetupSchema } from '@atlas/shared';
import { isTrial } from '../config.js';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { writeAudit } from './audit.js';
import { deriveSubkey, encrypt } from './crypto.js';
import { installId, installLicense, reloadLicenseEverywhere } from './license.js';
import { hashPassword } from './passwords.js';
import { createSession } from './sessions.js';
import { countUsers, createUser, type UserRow } from './users.js';

// On first boot with no users the server prints a setup token (like
// Jenkins's initial admin password). It is derived from ATLAS_MASTER_KEY and
// the install id, so every replica prints the same one and a restart does not
// change it; it stops working once the first user exists.
async function setupToken(): Promise<string> {
    return createHmac('sha256', deriveSubkey('setup-token')).update(await installId()).digest('base64url').slice(0, 32);
}

function digest(token: string): Buffer {
    return createHash('sha256').update(token).digest();
}

export async function ensureSetupToken(log: { warn: (msg: string) => void }): Promise<string | null> {
    if ((await countUsers()) > 0) return null;
    const token = await setupToken();
    log.warn(`[setup] No users yet. Open /setup and enter this one-time setup token: ${token}`);
    if (isTrial()) {
        // Fragment, not query: it never reaches a server, a proxy log or a Referer header.
        const base = (process.env['ATLAS_PUBLIC_URL'] ?? 'http://localhost:4000').replace(/\/+$/, '');
        log.warn(`[trial] Open ${base}/setup#token=${token} to create your account. Agent output in this stack is simulated.`);
    }
    return token;
}

export async function getSetupStatus(): Promise<ISetupStatus> {
    return { needs_setup: (await countUsers()) === 0 };
}

export async function completeSetup(
    input: z.infer<typeof SetupSchema>,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ user: UserRow; session: { token: string; expires_at: Date } }> {
    // Outside the transaction: `installId()` may write the row it locks.
    const expected = digest(await setupToken());
    const user = await db.transaction().execute(async (trx) => {
        // Serialises concurrent setups on the singleton row: the loser waits,
        // then sees the winner's admin and gets 409.
        await sql`SELECT id FROM org_settings WHERE id = 1 FOR UPDATE`.execute(trx);
        if ((await countUsers(trx)) > 0) throw new ApiError('conflict', 'Setup is already complete', 409);
        if (!timingSafeEqual(digest(input.setup_token), expected)) {
            throw new ApiError('unauthorized', 'Invalid setup token', 401);
        }
        const admin = await createUser(
            {
                email: input.admin.email,
                display_name: input.admin.display_name,
                org_role: 'admin',
                password_hash: await hashPassword(input.admin.password),
            },
            trx,
        );
        await trx
            .updateTable('org_settings')
            .set({
                org_name: input.org_name,
                scheduling_timezone: input.scheduling_timezone,
                ...(input.oidc
                    ? {
                          oidc_issuer: input.oidc.issuer,
                          oidc_client_id: input.oidc.client_id,
                          oidc_client_secret_enc: encrypt(input.oidc.client_secret),
                          oidc_allowed_domains: input.oidc.allowed_domains.map((d) => d.toLowerCase()),
                          oidc_admin_group: input.oidc.admin_group,
                          ...(input.oidc.groups_scope !== undefined ? { oidc_groups_scope: input.oidc.groups_scope } : {}),
                          ...(input.oidc.groups_claim !== undefined ? { oidc_groups_claim: input.oidc.groups_claim } : {}),
                      }
                    : {}),
                updated_at: new Date().toISOString(),
            })
            .where('id', '=', 1)
            .execute();
        await writeAudit(
            {
                user_id: admin.id,
                action: 'setup.complete',
                target_type: 'user',
                target_id: admin.id,
                detail: { org_name: input.org_name, oidc_configured: !!input.oidc, license_installed: !!input.license },
                ip: meta.ip,
            },
            trx,
        );
        // An invalid licence throws 400 here and rolls back the whole setup.
        if (input.license) await installLicense(input.license, { user_id: admin.id, ip: meta.ip }, 'setup', trx);
        return admin;
    });
    if (input.license) await reloadLicenseEverywhere();
    return { user, session: await createSession(user.id, meta) };
}
