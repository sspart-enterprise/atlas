// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createUser } from './users.js';
import {
    SESSION_COOKIE,
    clearSessionCookie,
    createSession,
    deleteSession,
    deleteUserSessions,
    readCookie,
    resolveSession,
    sessionCookie,
} from './sessions.js';

let userId: string;

beforeEach(async () => {
    await truncateAll();
    userId = (await createUser({ email: 's@example.com', display_name: 'S', org_role: 'member' })).id;
});
afterAll(async () => {
    await closeTestDb();
});

const meta = { ip: '127.0.0.1', user_agent: 'vitest' };

describe('sessions', () => {
    it('resolves a fresh session to its user', async () => {
        const { token } = await createSession(userId, meta);
        expect((await resolveSession(token))?.id).toBe(userId);
    });

    it('stores only a hash of the token', async () => {
        const { token } = await createSession(userId, meta);
        const rows = await testDb.selectFrom('sessions').select('id_hash').execute();
        expect(rows).toHaveLength(1);
        expect(rows[0]?.id_hash).not.toBe(token);
        expect(rows[0]?.id_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('expires after 12 h idle and deletes the row', async () => {
        const { token } = await createSession(userId, meta);
        await sql`UPDATE sessions SET last_seen_at = now() - interval '13 hours'`.execute(testDb);
        expect(await resolveSession(token)).toBeNull();
        expect(await testDb.selectFrom('sessions').select('id_hash').execute()).toEqual([]);
    });

    it('expires at its 7 d max even when active', async () => {
        const { token, expires_at } = await createSession(userId, meta);
        expect(expires_at.getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
        await sql`UPDATE sessions SET expires_at = now() - interval '1 second'`.execute(testDb);
        expect(await resolveSession(token)).toBeNull();
        expect(await testDb.selectFrom('sessions').select('id_hash').execute()).toEqual([]);
    });

    it('does not resolve for a deactivated user', async () => {
        const { token } = await createSession(userId, meta);
        await testDb.updateTable('users').set({ status: 'deactivated' }).execute();
        expect(await resolveSession(token)).toBeNull();
    });

    it('returns null for an unknown token', async () => {
        expect(await resolveSession('nope')).toBeNull();
    });

    it('deleteSession and deleteUserSessions remove rows', async () => {
        const a = await createSession(userId, meta);
        await createSession(userId, meta);
        await deleteSession(a.token);
        expect(await resolveSession(a.token)).toBeNull();
        await deleteUserSessions(userId);
        expect(await testDb.selectFrom('sessions').select('id_hash').execute()).toEqual([]);
    });

    it('builds a HttpOnly; Secure; SameSite=Lax cookie on any non-loopback or https URL, and reads it back', () => {
        const expires = new Date('2030-01-01T00:00:00Z');
        const saved = process.env['ATLAS_PUBLIC_URL'];
        try {
            for (const url of ['https://atlas.acme.com', 'http://atlas.acme.internal:8080', 'https://localhost:4100']) {
                process.env['ATLAS_PUBLIC_URL'] = url;
                expect(sessionCookie('tok123', expires)).toBe(
                    `${SESSION_COOKIE}=tok123; Path=/; HttpOnly; Secure; SameSite=Lax; Expires=Tue, 01 Jan 2030 00:00:00 GMT`,
                );
                expect(clearSessionCookie()).toBe(`${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
            }
            // Safari drops a Secure cookie over plain http even on localhost, so local sign-in would loop.
            for (const url of ['http://localhost:4100', 'http://127.0.0.1:4100', 'http://[::1]:4100']) {
                process.env['ATLAS_PUBLIC_URL'] = url;
                expect(sessionCookie('tok123', expires)).toBe(
                    `${SESSION_COOKIE}=tok123; Path=/; HttpOnly; SameSite=Lax; Expires=Tue, 01 Jan 2030 00:00:00 GMT`,
                );
                expect(clearSessionCookie()).toBe(`${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
            }
        } finally {
            process.env['ATLAS_PUBLIC_URL'] = saved;
        }
        expect(readCookie(`a=1; ${SESSION_COOKIE}=tok123; b=2`, SESSION_COOKIE)).toBe('tok123');
        expect(readCookie(undefined, SESSION_COOKIE)).toBeNull();
        expect(readCookie('a=1', SESSION_COOKIE)).toBeNull();
    });
});
