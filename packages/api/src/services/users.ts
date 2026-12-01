import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { sql, type Kysely, type Selectable, type Transaction, type Updateable } from 'kysely';
import type { IUser, OrgRole } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import type { DB, UsersTable } from '../db/types.js';
import { ApiError } from '../utils/errors.js';
import { auditFrom } from './audit.js';
import { seatAvailable } from './license.js';
import { hashPassword } from './passwords.js';
import { deleteUserSessions } from './sessions.js';
import { refreshStreamScopes } from './sse-streams.js';
import { broadcastSSE } from '../routes/events.js';

export type UserRow = Selectable<UsersTable>;

type Executor = Kysely<DB> | Transaction<DB>;

function iso(v: unknown): string {
    return v instanceof Date ? v.toISOString() : String(v);
}

export function toPublicUser(row: UserRow): IUser {
    return {
        id: row.id,
        email: row.email,
        display_name: row.display_name,
        accent_color: row.accent_color,
        org_role: row.org_role,
        manager_id: row.manager_id,
        status: row.status,
        has_password: row.password_hash !== null,
        has_sso: row.oidc_subject !== null || row.saml_subject !== null,
        must_change_password: row.must_change_password,
        last_login_at: row.last_login_at === null ? null : iso(row.last_login_at),
        created_at: iso(row.created_at),
    };
}

export async function findUserByEmail(email: string, ex: Executor = db): Promise<UserRow | undefined> {
    return ex.selectFrom('users').selectAll().where('email', '=', email.trim().toLowerCase()).executeTakeFirst();
}

export async function findUserById(id: string, ex: Executor = db): Promise<UserRow | undefined> {
    return ex.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
}

export async function countUsers(ex: Executor = db): Promise<number> {
    const r = await ex.selectFrom('users').select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
    return Number(r.n);
}

export async function createUser(
    input: {
        email: string;
        display_name: string;
        org_role: OrgRole;
        password_hash?: string | null;
        must_change_password?: boolean;
        oidc_subject?: string | null;
        saml_subject?: string | null;
        scim_user_name?: string | null;
        scim_external_id?: string | null;
    },
    ex: Executor = db,
): Promise<UserRow> {
    return ex
        .insertInto('users')
        .values({
            id: randomUUID(),
            email: input.email.trim().toLowerCase(),
            display_name: input.display_name,
            org_role: input.org_role,
            password_hash: input.password_hash ?? null,
            must_change_password: input.must_change_password ?? false,
            oidc_subject: input.oidc_subject ?? null,
            saml_subject: input.saml_subject ?? null,
            scim_user_name: input.scim_user_name ?? null,
            scim_external_id: input.scim_external_id ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
}

export async function listUsers(opts: { activeOnly: boolean }): Promise<UserRow[]> {
    return db
        .selectFrom('users')
        .selectAll()
        .$if(opts.activeOnly, (q) => q.where('status', '=', 'active'))
        .orderBy('display_name')
        .execute();
}

/**
 * Admin → Users "Add user". With a password it is a local account;
 * without one it waits for the person's first SSO login, which links it by
 * verified email. Takes a seat, under the same row lock as JIT.
 */
export async function adminCreateUser(
    req: FastifyRequest,
    input: { email: string; display_name: string; org_role: OrgRole; password?: string | undefined },
): Promise<UserRow> {
    if (await findUserByEmail(input.email)) throw new ApiError('conflict', 'A user with that email already exists', 409);
    const passwordHash = input.password ? await hashPassword(input.password) : null;
    const user = await db.transaction().execute(async (trx) => {
        await sql`SELECT id FROM org_settings WHERE id = 1 FOR UPDATE`.execute(trx);
        if (!(await seatAvailable(trx))) {
            throw new ApiError('conflict', 'No seat available: deactivate someone or add seats to the licence', 409);
        }
        return createUser(
            {
                email: input.email,
                display_name: input.display_name,
                org_role: input.org_role,
                password_hash: passwordHash,
                // The admin knows it: the person picks their own at first sign-in.
                must_change_password: passwordHash !== null,
            },
            trx,
        );
    });
    await auditFrom(req, 'user.create', { type: 'user', id: user.id }, {
        email: user.email,
        org_role: user.org_role,
        local: passwordHash !== null,
    });
    return user;
}

async function activeAdminCount(ex: Executor): Promise<number> {
    const r = await ex
        .selectFrom('users')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('org_role', '=', 'admin')
        .where('status', '=', 'active')
        .executeTakeFirstOrThrow();
    return Number(r.n);
}

/** A manager must exist and must not already report (however indirectly) to the user. */
async function assertManagerFits(trx: Executor, userId: string, managerId: string): Promise<void> {
    if (managerId === userId) throw new ApiError('validation_error', 'Someone cannot report to themselves', 400);
    if (!(await findUserById(managerId, trx))) throw new ApiError('validation_error', 'Manager not found', 400);
    const { rows } = await sql<{ id: string }>`
        WITH RECURSIVE up(id) AS (
            SELECT ${managerId}::text
            UNION
            SELECT u.manager_id FROM users u JOIN up ON u.id = up.id WHERE u.manager_id IS NOT NULL
        )
        SELECT id FROM up WHERE id = ${userId}
    `.execute(trx);
    if (rows.length > 0) throw new ApiError('validation_error', 'That would make a reporting loop', 400);
}

/**
 * Role change and (de)activation. Deactivating ends the person's access at
 * once, on every replica: sessions, open terminals, runners and open streams
 * (their run and terminal tokens are refused by `loadSubject`), and frees
 * their seat; their history and Tasks stay. Reactivating takes a seat again.
 * The last active admin cannot be demoted or deactivated, so the install never
 * locks itself out. `actor` is null for SCIM, which acts for no one.
 */
export async function adminUpdateUser(
    req: FastifyRequest,
    actor: UserRow | null,
    id: string,
    patch: {
        org_role?: OrgRole | undefined;
        status?: 'active' | 'deactivated' | undefined;
        manager_id?: string | null | undefined;
        password?: string | undefined;
    },
    /** Other columns written in the same UPDATE (SCIM's profile), so a refused status change leaves them untouched too. */
    columns: Updateable<UsersTable> = {},
): Promise<UserRow> {
    // Hashed outside the transaction: it is slow on purpose.
    const passwordHash = patch.password === undefined ? undefined : await hashPassword(patch.password);
    const { before, row } = await db.transaction().execute(async (trx) => {
        await sql`SELECT id FROM org_settings WHERE id = 1 FOR UPDATE`.execute(trx);
        const prior = await findUserById(id, trx);
        if (!prior) throw new ApiError('not_found', 'User not found', 404);
        // Setting one on an SSO account would quietly make it a break-glass login SCIM can't touch.
        if (passwordHash && !prior.password_hash) {
            throw new ApiError('conflict', 'This person signs in with SSO; there is no password to set', 409);
        }
        const losesAdmin =
            prior.org_role === 'admin' &&
            prior.status === 'active' &&
            (patch.org_role === 'member' || patch.status === 'deactivated');
        if (losesAdmin && (await activeAdminCount(trx)) <= 1) {
            throw new ApiError('conflict', 'This is the last active org admin', 409);
        }
        if (patch.status === 'deactivated' && id === actor?.id) {
            throw new ApiError('conflict', 'You cannot deactivate yourself', 409);
        }
        if (patch.status === 'active' && prior.status !== 'active' && !(await seatAvailable(trx))) {
            throw new ApiError('conflict', 'No seat available: deactivate someone or add seats to the licence', 409);
        }
        if (patch.manager_id) await assertManagerFits(trx, id, patch.manager_id);
        const next = await trx
            .updateTable('users')
            .set({
                ...columns,
                ...(patch.org_role ? { org_role: patch.org_role } : {}),
                ...(patch.status ? { status: patch.status } : {}),
                ...(patch.manager_id !== undefined ? { manager_id: patch.manager_id } : {}),
                // Someone else's reset is temporary; your own is not.
                ...(passwordHash ? { password_hash: passwordHash, must_change_password: id !== actor?.id } : {}),
            })
            .where('id', '=', id)
            .returningAll()
            .executeTakeFirstOrThrow();
        return { before: prior, row: next };
    });
    // The status has committed, so each side effect runs even when another one
    // throws; the first error is rethrown afterwards so the caller (an IdP)
    // retries. A repeat deactivation re-runs them all (each is idempotent), so
    // that retry heals whatever failed.
    const errors: unknown[] = [];
    const step = async (what: string, run: () => Promise<void>) => {
        try {
            await run();
        } catch (err) {
            req.log.error({ err, userId: id }, `[users] ${what} failed after the user update`);
            errors.push(err);
        }
    };
    if (row.status === 'deactivated' && patch.status === 'deactivated') {
        await step('session delete', () => deleteUserSessions(id));
        // Terminals before runners: a PTY on the person's own runner is stopped
        // while that runner can still be reached. Dynamic imports: both modules
        // sit on the runner-rpc import cycle.
        await step('terminal pause', async () => (await import('./terminal-relay.js')).pauseTerminalsOf(id));
        await step('runner revoke', async () => (await import('./runners.js')).revokeRunnersOf(id, req));
    }
    // A reset password ends the person's other sessions (an admin resetting their own stays signed in).
    if (passwordHash && id !== actor?.id) await step('session delete', () => deleteUserSessions(id));
    await step('stream scope refresh', () => refreshStreamScopes(id));
    // Their open tabs hold who they are until told: a demoted admin kept the admin menus, each answering 403.
    if (before.org_role !== row.org_role) broadcastSSE({ type: 'me_changed' }, { userId: id });
    const detail: Record<string, unknown> = {};
    if (before.org_role !== row.org_role) detail['org_role'] = { from: before.org_role, to: row.org_role };
    if (before.status !== row.status) detail['status'] = { from: before.status, to: row.status };
    if (before.manager_id !== row.manager_id) detail['manager_id'] = { from: before.manager_id, to: row.manager_id };
    if (passwordHash) detail['password'] = 'reset';
    if (Object.keys(detail).length > 0) await step('audit', () => auditFrom(req, 'user.update', { type: 'user', id }, detail));
    if (errors.length > 0) throw errors[0];
    return row;
}
