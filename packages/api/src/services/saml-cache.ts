// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import type { CacheItem, CacheProvider } from '@node-saml/node-saml';
import { db } from '../db/kysely-client.js';
import { deriveSubkey } from './crypto.js';

// SAML request IDs and the assertion replay cache (ADR 0043). Both live in
// Postgres because any replica may receive the ACS POST (ADR 0041). One-time
// use is a single conditional statement, never read-then-write.

export const SAML_REQUEST_TTL_MS = 600_000;
const TTL_SECS = SAML_REQUEST_TTL_MS / 1000;

export class PgSamlCache implements CacheProvider {
    async saveAsync(key: string, value: string): Promise<CacheItem> {
        await sql`INSERT INTO saml_requests (id, value) VALUES (${key}, ${value})
            ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value, created_at = now()`.execute(db);
        return { value, createdAt: Date.now() };
    }

    async getAsync(key: string): Promise<string | null> {
        const r = await sql<{ value: string }>`SELECT value FROM saml_requests
            WHERE id = ${key} AND created_at > now() - make_interval(secs => ${TTL_SECS})`.execute(db);
        return r.rows[0]?.value ?? null;
    }

    // Atomic: of two concurrent copies of one response, only one gets the value.
    async consumeAsync(key: string): Promise<string | null> {
        const r = await sql<{ value: string }>`DELETE FROM saml_requests
            WHERE id = ${key} AND created_at > now() - make_interval(secs => ${TTL_SECS})
            RETURNING value`.execute(db);
        return r.rows[0]?.value ?? null;
    }

    async removeAsync(key: string | null): Promise<string | null> {
        return key === null ? null : this.consumeAsync(key);
    }

    // The replay cache: true only for the first caller while the key is live.
    // `value` is unused on purpose; assertion contents are never stored.
    async saveIfAbsentAsync(key: string, _value: string, expiresAtMs: number): Promise<boolean> {
        const r = await sql`INSERT INTO saml_assertion_ids (key, expires_at) VALUES (${key}, to_timestamp(${expiresAtMs}::double precision / 1000.0))
            ON CONFLICT (key) DO UPDATE SET expires_at = EXCLUDED.expires_at
            WHERE saml_assertion_ids.expires_at < now()
            RETURNING key`.execute(db);
        return r.rows.length > 0;
    }
}

export async function pruneSamlCache(): Promise<number> {
    const a = await sql`DELETE FROM saml_requests WHERE created_at <= now() - make_interval(secs => ${TTL_SECS})`.execute(db);
    const b = await sql`DELETE FROM saml_assertion_ids WHERE expires_at < now()`.execute(db);
    return Number(a.numAffectedRows ?? 0) + Number(b.numAffectedRows ?? 0);
}

// F6 — binds an SP-initiated request ID to the browser that started it, so a
// victim's browser cannot be made to post an attacker's valid response.
// SameSite=None because the IdP's POST to the ACS is cross-site.
export const SAML_FLOW_COOKIE = 'atlas_saml';
const COOKIE_PATH = '/api/auth/saml/acs';

function flowMac(requestId: string): string {
    return createHmac('sha256', deriveSubkey('saml-flow')).update(requestId).digest('base64url');
}

export function samlFlowSetCookie(requestId: string): string {
    return `${SAML_FLOW_COOKIE}=${requestId}.${flowMac(requestId)}; HttpOnly; Secure; SameSite=None; Path=${COOKIE_PATH}; Max-Age=${TTL_SECS}`;
}

export function samlFlowClearCookie(): string {
    return `${SAML_FLOW_COOKIE}=; HttpOnly; Secure; SameSite=None; Path=${COOKIE_PATH}; Max-Age=0`;
}

/** True when the cookie value is a genuine one for exactly this request ID. */
export function samlFlowCookieMatches(cookieValue: string | undefined, inResponseTo: string): boolean {
    if (!cookieValue) return false;
    const dot = cookieValue.lastIndexOf('.');
    if (dot < 0 || cookieValue.slice(0, dot) !== inResponseTo) return false;
    const got = Buffer.from(cookieValue.slice(dot + 1));
    const want = Buffer.from(flowMac(inResponseTo));
    return got.length === want.length && timingSafeEqual(got, want);
}
