// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Req } from '../http/app.js';
import { sql } from 'kysely';
import type { IScimToken, IScimTokenCreated } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { iso, isoAt } from '../utils/iso.js';
import { auditFrom } from './audit.js';
import { requireUser } from './principal.js';

// Decision 12: `atsc_` + 32 random bytes base64url, stored as sha256 hex.
// No other bearer's prefix (`atrn_` runner, `atr_` run, `ats_` terminal)
// matches an `atsc_` token, nor the reverse, so no token passes for another kind.
const TOKEN_PREFIX = 'atsc_';

export interface ScimTokenRow {
    id: string;
    label: string;
    last_used_at: Date | string | null;
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');


export function isScimToken(token: string): boolean {
    return token.startsWith(TOKEN_PREFIX);
}

/** The active token behind a bearer secret. A hash lookup, so no timing leak on the secret. */
export async function scimTokenByToken(token: string): Promise<ScimTokenRow | null> {
    if (!isScimToken(token)) return null;
    const row = await db
        .selectFrom('scim_tokens')
        .select(['id', 'label', 'last_used_at'])
        .where('token_hash', '=', hashToken(token))
        .where('revoked_at', 'is', null)
        .executeTakeFirst();
    return row ?? null;
}

/** Called by authz once the token has passed the `scim` rule (M7): a refused probe is not a use. */
export async function touchScimToken(row: ScimTokenRow): Promise<void> {
    const last = row.last_used_at ? new Date(row.last_used_at).getTime() : 0;
    if (Date.now() - last > 60_000) {
        // The WHERE repeats the minute check, so concurrent requests on several replicas write once.
        await db
            .updateTable('scim_tokens')
            .set({ last_used_at: sql<string>`now()` })
            .where('id', '=', row.id)
            .where((eb) => eb.or([eb('last_used_at', 'is', null), eb('last_used_at', '<', sql<string>`now() - interval '60 seconds'`)]))
            .execute();
    }
}

export async function listScimTokens(): Promise<IScimToken[]> {
    const rows = await db
        .selectFrom('scim_tokens')
        .select(['id', 'label', 'created_by', 'created_at', 'last_used_at'])
        .where('revoked_at', 'is', null)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .execute();
    return rows.map((r) => ({ ...r, created_at: isoAt(r.created_at), last_used_at: iso(r.last_used_at) }));
}

export async function createScimToken(req: Req, label: string): Promise<IScimTokenCreated> {
    const user = requireUser(req);
    const secret = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const row = await db
        .insertInto('scim_tokens')
        .values({ id: randomUUID(), label, token_hash: hashToken(secret), created_by: user.id })
        .returning(['id', 'label', 'created_by', 'created_at', 'last_used_at'])
        .executeTakeFirstOrThrow();
    await auditFrom(req, 'scim_token.create', { type: 'scim_token', id: row.id }, { label });
    return { token: { ...row, created_at: isoAt(row.created_at), last_used_at: iso(row.last_used_at) }, secret };
}

export async function revokeScimToken(req: Req, id: string): Promise<void> {
    const row = await db
        .updateTable('scim_tokens')
        .set({ revoked_at: sql<string>`now()` })
        .where('id', '=', id)
        .where('revoked_at', 'is', null)
        .returning('label')
        .executeTakeFirst();
    if (!row) throw new ApiError('not_found', 'SCIM token not found', 404);
    await auditFrom(req, 'scim_token.revoke', { type: 'scim_token', id }, { label: row.label });
}
