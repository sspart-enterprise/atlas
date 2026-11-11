import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { ISetupStatus, SetupSchema } from '@atlas/shared';
import { isTrial } from '../config.js';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { writeAudit } from './audit.js';
import { encrypt } from './crypto.js';
import { installLicense, loadLicense } from './license.js';
import { hashPassword } from './passwords.js';
import { createSession } from './sessions.js';
import { countUsers, createUser, type UserRow } from './users.js';

// On first boot with no users the server prints a one-time setup
// token (like Jenkins's initial admin password). Only its hash is kept, in
// memory: a restart before setup simply prints a new one.
let tokenHash: Buffer | null = null;

function digest(token: string): Buffer {
    return createHash('sha256').update(token).digest();
}

export async function ensureSetupToken(log: { warn: (msg: string) => void }): Promise<string | null> {
    if ((await countUsers()) > 0) {
        tokenHash = null;
        return null;
    }
    const token = randomBytes(24).toString('base64url');
    tokenHash = digest(token);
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
    const user = await db.transaction().execute(async (trx) => {
        // Serialises concurrent setups on the singleton row: the loser waits,
        // then sees the winner's admin and gets 409.
        await sql`SELECT id FROM org_settings WHERE id = 1 FOR UPDATE`.execute(trx);
        if ((await countUsers(trx)) > 0) throw new ApiError('conflict', 'Setup is already complete', 409);
        const given = digest(input.setup_token);
        if (!tokenHash || !timingSafeEqual(given, tokenHash)) {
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
    tokenHash = null;
    if (input.license) await loadLicense();
    return { user, session: await createSession(user.id, meta) };
}
