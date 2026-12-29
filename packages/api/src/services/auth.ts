// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { executionMode } from './runner-exec.js';
import type { z } from 'zod';
import type { IAuthConfig, IOrgSettings, UpdateSsoSchema } from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { writeAudit } from './audit.js';
import { encrypt } from './crypto.js';
import { getOrgSettings } from './org-settings.js';
import { parseIdpMetadata, samlCertInfo } from './saml-metadata.js';
import { hashPassword, needsRehash, verifyPassword } from './passwords.js';
import { createSession, deleteUserSessions } from './sessions.js';
import { findUserByEmail, type UserRow } from './users.js';

const INVALID_LOGIN = 'Invalid email or password';

// Break-glass login is a password on the open internet: after 10 failures
// for one email from one address in 15 minutes, refuse further attempts
// (even correct ones) until the window passes. In a table, so the limit holds
// across replicas and restarts (ADR 0041 decision 10).
const MAX_FAILURES = 10;
// One address spraying a password across many emails is capped per address,
// not per email: a per-email lock would let anyone lock out a named account
// (the break-glass admin included) without knowing its password.
const MAX_ADDRESS_FAILURES = 50;
const FAILURE_WINDOW = sql`now() - interval '15 minutes'`;

interface IFailureKeys {
    ip: string;
    address: string;
}

function failureKeys(ip: string | null, email: string): IFailureKeys {
    // `*` is never an email (LoginSchema), so the address key cannot collide with an email key.
    return { ip: `${ip ?? '-'}|${email}`, address: `${ip ?? '-'}|*` };
}

async function recentFailures(key: string): Promise<number> {
    const row = await db
        .selectFrom('login_failures')
        .select(({ fn }) => fn.countAll<string>().as('n'))
        .where('key', '=', key)
        .where('failed_at', '>', FAILURE_WINDOW as never)
        .executeTakeFirstOrThrow();
    return Number(row.n);
}

async function lockedOut(keys: IFailureKeys): Promise<boolean> {
    const [byIp, byAddress] = await Promise.all([recentFailures(keys.ip), recentFailures(keys.address)]);
    return byIp >= MAX_FAILURES || byAddress >= MAX_ADDRESS_FAILURES;
}

async function recordFailure(keys: IFailureKeys): Promise<void> {
    // Pruning on write keeps the table to one window of failures.
    await db.deleteFrom('login_failures').where('failed_at', '<=', FAILURE_WINDOW as never).execute();
    await db.insertInto('login_failures').values([{ key: keys.ip }, { key: keys.address }]).execute();
}

// A real scrypt hash to verify against when the email is unknown, so a miss
// costs the same time as a wrong password and response timing doesn't reveal
// which emails exist.
let dummyHash: Promise<string> | null = null;

export async function getAuthConfig(): Promise<IAuthConfig> {
    const row = await db
        .selectFrom('org_settings')
        .select([
            'org_name',
            'local_login_enabled',
            'sso_protocol',
            'oidc_issuer',
            'oidc_client_id',
            'oidc_client_secret_enc',
            'saml_idp_entity_id',
            'saml_idp_sso_url',
            'saml_idp_certs',
        ])
        .where('id', '=', 1)
        .executeTakeFirstOrThrow();
    return {
        org_name: row.org_name,
        local_login_enabled: row.local_login_enabled,
        oidc_enabled: row.sso_protocol === 'oidc' && !!(row.oidc_issuer && row.oidc_client_id && row.oidc_client_secret_enc),
        saml_enabled:
            row.sso_protocol === 'saml' && !!(row.saml_idp_entity_id && row.saml_idp_sso_url && row.saml_idp_certs.length > 0),
        execution: executionMode(),
    };
}

/** Break-glass password login. Every failure is the same 401. */
export async function loginLocal(
    email: string,
    password: string,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ user: UserRow; session: { token: string; expires_at: Date } }> {
    const normalized = email.trim().toLowerCase();
    const keys = failureKeys(meta.ip, normalized);
    if (await lockedOut(keys)) {
        throw new ApiError('rate_limited', 'Too many failed sign-ins. Try again in 15 minutes.', 429);
    }
    const [user, config] = await Promise.all([findUserByEmail(email), getAuthConfig()]);
    dummyHash ??= hashPassword('atlas-timing-equaliser');
    const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash));
    if (!user || !user.password_hash || !ok || user.status !== 'active' || !config.local_login_enabled) {
        await recordFailure(keys);
        await writeAudit({ user_id: null, action: 'auth.login_failed', detail: { email: normalized, method: 'local' }, ip: meta.ip });
        throw new ApiError('unauthorized', INVALID_LOGIN, 401);
    }
    if (needsRehash(user.password_hash)) {
        // Only if unchanged: a password reset may have landed meanwhile.
        await db
            .updateTable('users')
            .set({ password_hash: await hashPassword(password) })
            .where('id', '=', user.id)
            .where('password_hash', '=', user.password_hash)
            .execute();
    }
    // The address count stays: one good account must not reset a spray.
    await db.deleteFrom('login_failures').where('key', '=', keys.ip).execute();
    await db.updateTable('users').set({ last_login_at: new Date().toISOString() }).where('id', '=', user.id).execute();
    await writeAudit({ user_id: user.id, action: 'auth.login', detail: { method: 'local' }, ip: meta.ip });
    return { user, session: await createSession(user.id, meta) };
}

/**
 * The signed-in person replaces their own password: the current one is checked
 * (a wrong one counts toward the sign-in lockout), every session ends, and a
 * fresh one is returned so this browser stays signed in.
 */
export async function changePassword(
    user: UserRow,
    current: string,
    next: string,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ token: string; expires_at: Date }> {
    const keys = failureKeys(meta.ip, user.email);
    if (await lockedOut(keys)) {
        throw new ApiError('rate_limited', 'Too many failed attempts. Try again in 15 minutes.', 429);
    }
    if (!user.password_hash) throw new ApiError('conflict', 'You sign in with SSO; there is no password to change', 409);
    if (!(await verifyPassword(current, user.password_hash))) {
        await recordFailure(keys);
        throw new ApiError('validation_error', 'Your current password is wrong', 400);
    }
    if (current === next) throw new ApiError('validation_error', 'Choose a password different from the current one', 400);
    await db
        .updateTable('users')
        .set({ password_hash: await hashPassword(next), must_change_password: false })
        .where('id', '=', user.id)
        .execute();
    await deleteUserSessions(user.id);
    await writeAudit({ user_id: user.id, action: 'auth.password_change', ip: meta.ip });
    return createSession(user.id, meta);
}

export async function updateSso(
    input: z.infer<typeof UpdateSsoSchema>,
    actor: { user_id: string; ip: string | null },
): Promise<IOrgSettings> {
    const current = await db
        .selectFrom('org_settings')
        .select(['oidc_issuer', 'oidc_client_secret_enc', 'local_login_enabled', 'saml_idp_entity_id', 'saml_idp_sso_url', 'saml_idp_certs'])
        .where('id', '=', 1)
        .executeTakeFirstOrThrow();
    const domains = input.allowed_domains.map((d) => d.toLowerCase());
    const now = new Date().toISOString();
    const localLogin = input.local_login_enabled ?? current.local_login_enabled;

    if (input.protocol === 'saml') {
        const idp = input.idp_metadata_xml ? parseIdpMetadata(input.idp_metadata_xml) : null;
        const stored = !!(current.saml_idp_entity_id && current.saml_idp_sso_url && current.saml_idp_certs.length > 0);
        if (!idp && !stored) throw new ApiError('conflict', "Paste your identity provider's metadata XML", 409);
        // The 409 above already guarantees a usable IdP, so turning local login off here cannot lock anyone out.
        const certs = idp?.certs ?? current.saml_idp_certs;
        await db
            .updateTable('org_settings')
            .set({
                sso_protocol: 'saml',
                ...(idp ? { saml_idp_entity_id: idp.entity_id, saml_idp_sso_url: idp.sso_url, saml_idp_certs: idp.certs } : {}),
                oidc_allowed_domains: domains,
                oidc_admin_group: input.admin_group,
                // undefined = unchanged, null = back to the default.
                ...(input.email_attribute !== undefined ? { saml_email_attribute: input.email_attribute } : {}),
                ...(input.name_attribute !== undefined ? { saml_name_attribute: input.name_attribute } : {}),
                ...(input.groups_attribute !== undefined ? { saml_groups_attribute: input.groups_attribute } : {}),
                ...(input.idp_initiated !== undefined ? { saml_idp_initiated: input.idp_initiated } : {}),
                ...(input.local_login_enabled !== undefined ? { local_login_enabled: input.local_login_enabled } : {}),
                updated_at: now,
            })
            .where('id', '=', 1)
            .execute();
        await writeAudit({
            user_id: actor.user_id,
            action: 'sso.update',
            target_type: 'org_settings',
            detail: {
                protocol: 'saml',
                idp_entity_id: idp?.entity_id ?? current.saml_idp_entity_id,
                sso_url: idp?.sso_url ?? current.saml_idp_sso_url,
                cert_sha256: certs.flatMap((pem) => {
                    try {
                        return [samlCertInfo(pem).sha256];
                    } catch {
                        return [];
                    }
                }),
                metadata_changed: !!idp,
                ...(input.email_attribute !== undefined ? { email_attribute: input.email_attribute } : {}),
                ...(input.name_attribute !== undefined ? { name_attribute: input.name_attribute } : {}),
                ...(input.groups_attribute !== undefined ? { groups_attribute: input.groups_attribute } : {}),
                ...(input.idp_initiated !== undefined ? { idp_initiated: input.idp_initiated } : {}),
                allowed_domains: domains,
                admin_group: input.admin_group,
                ...(input.local_login_enabled !== undefined ? { local_login_enabled: input.local_login_enabled } : {}),
            },
            ip: actor.ip,
        });
        return getOrgSettings();
    }

    const secretSet = !!input.client_secret || !!current.oidc_client_secret_enc;
    // Turning off the break-glass door before SSO can open is a lockout.
    if (!localLogin && !secretSet) {
        throw new ApiError('conflict', 'Configure single sign-on (including the client secret) before disabling local login', 409);
    }
    if (current.oidc_issuer && current.oidc_issuer !== input.issuer) {
        // A bare legacy `sub` came from the old issuer: scope it to that one, so the new IdP issuing the same `sub` cannot match it.
        await db
            .updateTable('users')
            .set({ oidc_subject: sql<string>`${current.oidc_issuer} || '|' || oidc_subject` })
            .where('oidc_subject', 'is not', null)
            .where(sql<boolean>`position('|' in oidc_subject) = 0`)
            .execute();
    }
    await db
        .updateTable('org_settings')
        .set({
            sso_protocol: 'oidc',
            oidc_issuer: input.issuer,
            oidc_client_id: input.client_id,
            ...(input.client_secret ? { oidc_client_secret_enc: encrypt(input.client_secret) } : {}),
            oidc_allowed_domains: domains,
            oidc_admin_group: input.admin_group,
            ...(input.groups_scope !== undefined ? { oidc_groups_scope: input.groups_scope } : {}),
            ...(input.groups_claim !== undefined ? { oidc_groups_claim: input.groups_claim } : {}),
            ...(input.local_login_enabled !== undefined ? { local_login_enabled: input.local_login_enabled } : {}),
            updated_at: now,
        })
        .where('id', '=', 1)
        .execute();
    await writeAudit({
        user_id: actor.user_id,
        action: 'sso.update',
        target_type: 'org_settings',
        detail: {
            protocol: 'oidc',
            issuer: input.issuer,
            client_id: input.client_id,
            allowed_domains: domains,
            admin_group: input.admin_group,
            client_secret_changed: !!input.client_secret,
            ...(input.groups_scope !== undefined ? { groups_scope: input.groups_scope } : {}),
            ...(input.groups_claim !== undefined ? { groups_claim: input.groups_claim } : {}),
            ...(input.local_login_enabled !== undefined ? { local_login_enabled: input.local_login_enabled } : {}),
        },
        ip: actor.ip,
    });
    return getOrgSettings();
}
