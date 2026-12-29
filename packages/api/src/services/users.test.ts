// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as TerminalRelayModule from './terminal-relay.js';
import type * as RunnersModule from './runners.js';
import type * as SseStreamsModule from './sse-streams.js';
import type * as EventsModule from '../routes/events.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { adminUpdateUser, countUsers, createUser, findUserByEmail, findUserById, toPublicUser } from './users.js';
import { pauseTerminalsOf } from './terminal-relay.js';
import { revokeRunnersOf } from './runners.js';
import { refreshStreamScopes } from './sse-streams.js';
import { broadcastSSE } from '../routes/events.js';

// Deactivation side effects (Wave 7 F15, final fix M3), spied so their order and failures can be checked.
vi.mock('./terminal-relay.js', async (orig) => {
    const actual = await orig<typeof TerminalRelayModule>();
    return { ...actual, pauseTerminalsOf: vi.fn(actual.pauseTerminalsOf) };
});
vi.mock('./runners.js', async (orig) => {
    const actual = await orig<typeof RunnersModule>();
    return { ...actual, revokeRunnersOf: vi.fn(actual.revokeRunnersOf) };
});
vi.mock('./sse-streams.js', async (orig) => {
    const actual = await orig<typeof SseStreamsModule>();
    return { ...actual, refreshStreamScopes: vi.fn(actual.refreshStreamScopes) };
});
vi.mock('../routes/events.js', async (orig) => {
    const actual = await orig<typeof EventsModule>();
    return { ...actual, broadcastSSE: vi.fn(actual.broadcastSSE) };
});

beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await closeTestDb();
});

describe('users', () => {
    it('creates a user with a lowercased email and finds it case-insensitively', async () => {
        const u = await createUser({ email: 'Ada@Example.COM', display_name: 'Ada', org_role: 'admin' });
        expect(u.email).toBe('ada@example.com');
        expect((await findUserByEmail('ADA@example.com'))?.id).toBe(u.id);
        expect((await findUserById(u.id))?.display_name).toBe('Ada');
        expect(await countUsers()).toBe(1);
    });

    it('toPublicUser never exposes the password hash or OIDC subject', async () => {
        const u = await createUser({
            email: 'b@example.com',
            display_name: 'B',
            org_role: 'member',
            password_hash: 'scrypt$x',
            oidc_subject: 'sub-1',
        });
        const pub = toPublicUser(u);
        expect(pub).toMatchObject({ email: 'b@example.com', org_role: 'member', has_password: true, has_sso: true });
        expect(JSON.stringify(pub)).not.toContain('scrypt$x');
        expect(JSON.stringify(pub)).not.toContain('sub-1');
        expect(Object.keys(pub).sort()).toEqual(
            [
                'accent_color',
                'created_at',
                'display_name',
                'email',
                'has_password',
                'has_sso',
                'id',
                'last_login_at',
                'manager_id',
                // Read by the web to send a person whose password an admin set to "Set a new password".
                'must_change_password',
                'org_role',
                'status',
            ].sort(),
        );
    });
});

describe('adminUpdateUser deactivation side effects (F15, M3)', () => {
    const req = () => ({ log: { error: vi.fn() }, principal: null, ip: null }) as never as Parameters<typeof adminUpdateUser>[0] & { log: { error: ReturnType<typeof vi.fn> } };
    const updates = (id: string) => testDb.selectFrom('audit_log').select('detail').where('action', '=', 'user.update').where('target_id', '=', id).orderBy('id').execute();

    it('pauses terminals before revoking runners; a failed pause still revokes, refreshes and audits, then rethrows', async () => {
        await createUser({ email: 'boss@x.io', display_name: 'Boss', org_role: 'admin' });
        const bob = await createUser({ email: 'bob@x.io', display_name: 'Bob', org_role: 'member' });
        vi.mocked(pauseTerminalsOf).mockClear();
        vi.mocked(revokeRunnersOf).mockClear();
        vi.mocked(refreshStreamScopes).mockClear();
        vi.mocked(pauseTerminalsOf).mockRejectedValueOnce(new Error('pty gone'));
        const r = req();
        await expect(adminUpdateUser(r, null, bob.id, { status: 'deactivated' })).rejects.toThrow('pty gone');
        expect((await findUserById(bob.id))?.status).toBe('deactivated');
        expect(revokeRunnersOf).toHaveBeenCalledWith(bob.id, r);
        expect(refreshStreamScopes).toHaveBeenCalledWith(bob.id);
        expect(vi.mocked(pauseTerminalsOf).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(revokeRunnersOf).mock.invocationCallOrder[0]!);
        expect(r.log.error).toHaveBeenCalledWith(expect.objectContaining({ userId: bob.id }), '[users] terminal pause failed after the user update');
        expect(await updates(bob.id)).toEqual([{ detail: { status: { from: 'active', to: 'deactivated' } } }]);

        // The retry re-runs every side effect and writes no second audit row.
        await expect(adminUpdateUser(req(), null, bob.id, { status: 'deactivated' })).resolves.toMatchObject({ status: 'deactivated' });
        expect(pauseTerminalsOf).toHaveBeenCalledTimes(2);
        expect(revokeRunnersOf).toHaveBeenCalledTimes(2);
        expect(await updates(bob.id)).toHaveLength(1);
    });

    it('a role change runs no deactivation side effect', async () => {
        await createUser({ email: 'boss@x.io', display_name: 'Boss', org_role: 'admin' });
        const bob = await createUser({ email: 'bob@x.io', display_name: 'Bob', org_role: 'member' });
        vi.mocked(pauseTerminalsOf).mockClear();
        vi.mocked(broadcastSSE).mockClear();
        await adminUpdateUser(req(), null, bob.id, { org_role: 'admin' });
        expect(pauseTerminalsOf).not.toHaveBeenCalled();
        expect(await updates(bob.id)).toEqual([{ detail: { org_role: { from: 'member', to: 'admin' } } }]);
        // Bob's open tab refetches who he is, so the admin menus appear without a reload.
        expect(broadcastSSE).toHaveBeenCalledWith({ type: 'me_changed' }, { userId: bob.id });
    });

    it('an update that leaves the role alone tells no tab to refetch', async () => {
        await createUser({ email: 'boss@x.io', display_name: 'Boss', org_role: 'admin' });
        const bob = await createUser({ email: 'bob@x.io', display_name: 'Bob', org_role: 'member' });
        vi.mocked(broadcastSSE).mockClear();
        await adminUpdateUser(req(), null, bob.id, { org_role: 'member' });
        expect(broadcastSSE).not.toHaveBeenCalledWith({ type: 'me_changed' }, expect.anything());
    });
});
