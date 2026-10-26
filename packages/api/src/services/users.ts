import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type { IUser, OrgRole } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import type { DB, UsersTable } from '../db/types.js';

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
        status: row.status,
        has_password: row.password_hash !== null,
        has_sso: row.oidc_subject !== null,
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
        oidc_subject?: string | null;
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
            oidc_subject: input.oidc_subject ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
}
