// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { PgSamlCache, pruneSamlCache, SAML_FLOW_COOKIE, samlFlowClearCookie, samlFlowCookieMatches, samlFlowSetCookie } from './saml-cache.js';

// Wave 7 Task 3: SAML request IDs and the assertion replay cache, in Postgres (ADR 0041).

beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await closeTestDb();
});

const age = (id: string, minutes: number) =>
    sql`UPDATE saml_requests SET created_at = now() - make_interval(mins => ${minutes}) WHERE id = ${id}`.execute(testDb);

describe('PgSamlCache request IDs', () => {
    it('a) a request id is consumed once', async () => {
        const c = new PgSamlCache();
        expect(await c.saveAsync('_r1', 'v1')).toMatchObject({ value: 'v1' });
        expect(await c.getAsync('_r1')).toBe('v1');
        expect(await c.consumeAsync('_r1')).toBe('v1');
        expect(await c.consumeAsync('_r1')).toBeNull();
        expect(await c.getAsync('_r1')).toBeNull();
        // Saving a key again refreshes it; removeAsync consumes; null is a no-op.
        await c.saveAsync('_r2', 'a');
        await c.saveAsync('_r2', 'b');
        expect(await c.removeAsync('_r2')).toBe('b');
        expect(await c.removeAsync(null)).toBeNull();
        expect(await c.removeAsync('_r2')).toBeNull();
    });

    it('b) a request id older than 10 minutes is gone for get and consume', async () => {
        const c = new PgSamlCache();
        await c.saveAsync('_old', 'v');
        await age('_old', 11);
        expect(await c.getAsync('_old')).toBeNull();
        expect(await c.consumeAsync('_old')).toBeNull();
    });
});

describe('PgSamlCache replay keys', () => {
    it('c) of 10 concurrent saves of one key across two caches exactly one wins', async () => {
        const [a, b] = [new PgSamlCache(), new PgSamlCache()];
        const exp = Date.now() + 300_000;
        const results = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b).saveIfAbsentAsync('_assert', 'x', exp)));
        expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('d) an expired key can be saved again', async () => {
        const c = new PgSamlCache();
        expect(await c.saveIfAbsentAsync('_k', 'x', Date.now() - 1000)).toBe(true);
        expect(await c.saveIfAbsentAsync('_k', 'x', Date.now() + 300_000)).toBe(true);
        expect(await c.saveIfAbsentAsync('_k', 'x', Date.now() + 300_000)).toBe(false);
        // The stored value is never the assertion; only key and expiry exist.
        expect(Object.keys((await testDb.selectFrom('saml_assertion_ids').selectAll().executeTakeFirstOrThrow()) as object).sort()).toEqual(['expires_at', 'key']);
    });

    it('e) pruneSamlCache removes only expired rows', async () => {
        const c = new PgSamlCache();
        await c.saveAsync('_fresh', 'v');
        await c.saveAsync('_stale', 'v');
        await age('_stale', 11);
        await c.saveIfAbsentAsync('_live', 'x', Date.now() + 300_000);
        await c.saveIfAbsentAsync('_dead', 'x', Date.now() - 1000);
        expect(await pruneSamlCache()).toBe(2);
        expect((await testDb.selectFrom('saml_requests').select('id').execute()).map((r) => r.id)).toEqual(['_fresh']);
        expect((await testDb.selectFrom('saml_assertion_ids').select('key').execute()).map((r) => r.key)).toEqual(['_live']);
        expect(await pruneSamlCache()).toBe(0);
    });
});

describe('F6 flow cookie', () => {
    it('matches only the genuine value for this request id', () => {
        const set = samlFlowSetCookie('_req1');
        expect(set).toMatch(/^atlas_saml=_req1\.[A-Za-z0-9_-]+; HttpOnly; Secure; SameSite=None; Path=\/api\/auth\/saml\/acs; Max-Age=600$/);
        const value = set.split(';')[0]!.slice(`${SAML_FLOW_COOKIE}=`.length);
        expect(samlFlowCookieMatches(value, '_req1')).toBe(true);
        expect(samlFlowCookieMatches(value, '_req2')).toBe(false);
        expect(samlFlowCookieMatches(`${value.slice(0, -1)}${value.endsWith('A') ? 'B' : 'A'}`, '_req1')).toBe(false);
        expect(samlFlowCookieMatches(`${value}x`, '_req1')).toBe(false);
        expect(samlFlowCookieMatches(undefined, '_req1')).toBe(false);
        expect(samlFlowCookieMatches('', '_req1')).toBe(false);
        expect(samlFlowCookieMatches('_req1', '_req1')).toBe(false);
        expect(samlFlowClearCookie()).toBe('atlas_saml=; HttpOnly; Secure; SameSite=None; Path=/api/auth/saml/acs; Max-Age=0');
    });
});
