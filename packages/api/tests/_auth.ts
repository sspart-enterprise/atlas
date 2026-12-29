// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Test harness for the principal hook (Atlas Enterprise P0). Every /api route
// needs a session now, so route tests build the app through `buildTestApp`,
// which signs each `app.inject` call in as a fixed test user. The user and its
// session are upserted on every call, so they survive `truncateAll()` in a
// beforeEach without the test having to recreate them.

import { createHash } from 'node:crypto';
import type { App, IAppOptions, InjectOptions } from '../src/http/app.js';
import type { OrgRole } from '@atlas/shared';
import { buildApp } from '../src/server.js';
import { SESSION_COOKIE, createSession } from '../src/services/sessions.js';
import { createUser, type UserRow } from '../src/services/users.js';
import { testDb } from './_pg-db.js';

export const TEST_ORIGIN = 'http://localhost:4000';

export const TEST_USER_ID: Record<OrgRole, string> = {
    admin: 'test-user-admin',
    member: 'test-user-member',
};

function fixedToken(role: OrgRole): string {
    return `test-session-${role}`;
}

/** Upsert the fixed test user for `role` and a live session; returns its cookie header. */
export async function ensureTestSession(role: OrgRole): Promise<string> {
    const id = TEST_USER_ID[role];
    await testDb
        .insertInto('users')
        .values({ id, email: `${role}@test.atlas`, display_name: `Test ${role}`, org_role: role })
        .onConflict((oc) => oc.column('id').doNothing())
        .execute();
    const token = fixedToken(role);
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await testDb
        .insertInto('sessions')
        .values({
            id_hash: createHash('sha256').update(token).digest('hex'),
            user_id: id,
            expires_at: expires,
        })
        .onConflict((oc) => oc.column('id_hash').doUpdateSet({ last_seen_at: new Date().toISOString(), expires_at: expires }))
        .execute();
    return `${SESSION_COOKIE}=${token}`;
}

/** A real user with a real session, for tests about specific users. */
export async function createTestUser(
    opts: { org_role?: OrgRole; email?: string; display_name?: string } = {},
): Promise<{ user: UserRow; cookie: string }> {
    const user = await createUser({
        email: opts.email ?? `u-${Math.random().toString(36).slice(2)}@test.atlas`,
        display_name: opts.display_name ?? 'Test user',
        org_role: opts.org_role ?? 'member',
    });
    const { token } = await createSession(user.id, { ip: null, user_agent: null });
    return { user, cookie: `${SESSION_COOKIE}=${token}` };
}

/**
 * `buildApp` whose `inject` signs in as the fixed test user (default admin)
 * and sends the trusted Origin. A call that sets its own `cookie` or `origin`
 * header keeps it. `as: 'anonymous'` adds nothing.
 */
export async function buildTestApp(
    opts: IAppOptions & { as?: OrgRole | 'anonymous' } = {},
): Promise<App> {
    const { as = 'admin', ...appOpts } = opts;
    const app = await buildApp(appOpts);
    if (as === 'anonymous') return app;
    const original = app.inject.bind(app);
    const signed = async (o: InjectOptions | string) => {
        const cookie = await ensureTestSession(as);
        const base: InjectOptions = typeof o === 'string' ? { url: o } : o;
        return original({ ...base, headers: { cookie, origin: TEST_ORIGIN, ...base.headers } });
    };
    // inject's chainable no-arg overload is unused by the route tests.
    (app as unknown as { inject: typeof signed }).inject = signed;
    return app;
}

/**
 * Authorization header for an agent run (`run` principal): inserts
 * a live `agent_runs` row for `agentId` and mints its token. The agent must
 * already exist.
 */
export async function runAs(agentId: string, projectId: string | null = null): Promise<{ authorization: string }> {
    const { mintRunToken } = await import('../src/services/run-token.js');
    const runId = `run-${agentId}-${Math.random().toString(36).slice(2)}`;
    await testDb
        .insertInto('agent_runs')
        .values({ id: runId, agent_id: agentId, project_id: projectId, status: 'in_progress' } as never)
        .execute();
    return { authorization: `Bearer ${mintRunToken({ run_id: runId, agent_id: agentId, user_id: null, project_id: projectId }, 60_000)}` };
}

/** Give `userId` a role on a project. */
export async function addMember(projectId: string, userId: string, role: 'admin' | 'member' | 'viewer'): Promise<void> {
    await testDb
        .insertInto('project_members')
        .values({ project_id: projectId, user_id: userId, role })
        .onConflict((oc) => oc.columns(['project_id', 'user_id']).doUpdateSet({ role }))
        .execute();
}
