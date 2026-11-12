import type { FastifyRequest } from 'fastify';
import { sql, type Updateable } from 'kysely';
import { z } from 'zod';
import { ScimBoolSchema, ScimUserSchema, type ScimPatchOp } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import type { UsersTable } from '../db/types.js';
import { ApiError } from '../utils/errors.js';
import { auditFrom } from './audit.js';
import { seatAvailable } from './license.js';
import { publicOrigin } from './principal.js';
import { adminUpdateUser, createUser, findUserByEmail, type UserRow } from './users.js';

// SCIM 2.0 Users (RFC 7643 / 7644; ADR 0044). SCIM never sees a break-glass
// (local-password) account: every read and write below filters
// `password_hash IS NULL`, so such a person is a 404 here (decision 13).

/** An `ApiError` the SCIM error handler answers with this `scimType`. */
export class ScimError extends ApiError {
    constructor(
        kind: ConstructorParameters<typeof ApiError>[0],
        message: string,
        status: number,
        public readonly scimType: 'invalidFilter' | 'invalidValue' | 'uniqueness',
    ) {
        super(kind, message, status);
    }
}

const FILTER = /^\s*(userName|externalId|emails(?:\.value)?|emails\[type eq "work"\]\.value)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

/** The only filters Okta and Entra send for Users; any other is refused, never guessed at. */
export function parseUserFilter(filter: string): { attr: 'userName' | 'externalId' | 'email'; value: string } {
    const m = FILTER.exec(filter);
    if (!m) throw new ScimError('validation_error', 'Unsupported filter', 400, 'invalidFilter');
    const name = (m[1] ?? '').toLowerCase();
    const value = (m[2] ?? '').replace(/\\(["\\])/g, '$1');
    return { attr: name === 'username' ? 'userName' : name === 'externalid' ? 'externalId' : 'email', value };
}

export interface IScimUserChange {
    userName?: string;
    externalId?: string | null;
    displayName?: string;
    givenName?: string;
    familyName?: string;
    formatted?: string;
    email?: string;
    active?: boolean;
}

const text = (max: number) => z.string().trim().max(max);
const { userName: UserNameSchema, externalId: ExternalIdSchema, emails: EmailsSchema } = ScimUserSchema.shape;

type Emails = NonNullable<z.infer<typeof EmailsSchema>>;
const emailOf = (emails: Emails | null | undefined): string | undefined =>
    (emails?.find((e) => e.primary === true) ?? emails?.[0])?.value;

/** One attribute Atlas keeps; every other one is ignored, not refused (decision 15). */
function applyAttr(out: IScimUserChange, key: string, value: unknown): void {
    switch (key.toLowerCase()) {
        case 'active':
            out.active = ScimBoolSchema.parse(value);
            return;
        case 'username':
            out.userName = UserNameSchema.parse(value);
            return;
        case 'externalid':
            out.externalId = ExternalIdSchema.parse(value) ?? null;
            return;
        case 'displayname':
            out.displayName = text(200).parse(value);
            return;
        case 'name.formatted':
            out.formatted = text(200).parse(value);
            return;
        case 'name.givenname':
            out.givenName = text(100).parse(value);
            return;
        case 'name.familyname':
            out.familyName = text(100).parse(value);
            return;
        case 'name':
            if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) applyAttr(out, `name.${k}`, v);
            return;
        case 'emails[type eq "work"].value':
            out.email = text(320).parse(value);
            return;
        case 'emails': {
            const email = emailOf(EmailsSchema.parse(value));
            if (email) out.email = email;
            return;
        }
    }
}

export function userChangeFromPatch(ops: ScimPatchOp[]): IScimUserChange {
    const out: IScimUserChange = {};
    for (const op of ops) {
        if (op.op === 'remove') {
            if (op.path?.trim().toLowerCase() === 'externalid') out.externalId = null;
            continue;
        }
        // Okta: `replace` with no path and an object value (`{ active: false }`).
        if (op.path) applyAttr(out, op.path.trim(), op.value);
        else if (op.value && typeof op.value === 'object' && !Array.isArray(op.value)) {
            for (const [k, v] of Object.entries(op.value)) applyAttr(out, k, v);
        }
    }
    return out;
}

export function userChangeFromResource(body: z.infer<typeof ScimUserSchema>): IScimUserChange {
    const email = emailOf(body.emails);
    return {
        userName: body.userName,
        // A PUT replaces the resource: an absent externalId is cleared.
        externalId: body.externalId ?? null,
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(body.name?.formatted ? { formatted: body.name.formatted } : {}),
        ...(body.name?.givenName ? { givenName: body.name.givenName } : {}),
        ...(body.name?.familyName ? { familyName: body.name.familyName } : {}),
        ...(email ? { email } : {}),
        ...(body.active !== undefined ? { active: body.active } : {}),
    };
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

export function toScimUser(row: UserRow): Record<string, unknown> {
    return {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        id: row.id,
        userName: row.scim_user_name ?? row.email,
        ...(row.scim_external_id ? { externalId: row.scim_external_id } : {}),
        displayName: row.display_name,
        name: { formatted: row.display_name },
        emails: [{ value: row.email, type: 'work', primary: true }],
        active: row.status === 'active',
        meta: { resourceType: 'User', created: iso(row.created_at), location: `${publicOrigin()}/api/scim/v2/Users/${row.id}` },
    };
}

const scimVisible = () => db.selectFrom('users').selectAll().where('password_hash', 'is', null);

export async function findScimUser(id: string): Promise<UserRow> {
    const row = await scimVisible().where('id', '=', id).executeTakeFirst();
    if (!row) throw new ApiError('not_found', 'User not found', 404);
    return row;
}

export async function listScimUsers(
    filter: string | undefined,
    startIndex: number,
    count: number,
): Promise<{ total: number; rows: UserRow[] }> {
    let q = scimVisible();
    if (filter !== undefined) {
        const { attr, value } = parseUserFilter(filter);
        const lower = value.toLowerCase();
        if (attr === 'externalId') q = q.where('scim_external_id', '=', value);
        else if (attr === 'email') q = q.where('email', '=', lower);
        // Decision 14: a JIT-created person (no scim_user_name yet) is found through their email, so the IdP links, not duplicates.
        else {
            q = q.where((eb) =>
                eb.or([
                    eb(sql`lower(scim_user_name)`, '=', lower),
                    eb.and([eb('scim_user_name', 'is', null), eb('email', '=', lower)]),
                ]),
            );
        }
    }
    const [{ n }, rows] = await Promise.all([
        q.clearSelect().select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow(),
        q.orderBy('created_at').orderBy('id').offset(startIndex - 1).limit(count).execute(),
    ]);
    return { total: Number(n), rows };
}

/** Decision 14: Atlas's email is the IdP's email, else its userName; lower-cased, and it must look like one. */
function scimEmail(v: string): string {
    const email = v.trim().toLowerCase();
    if (!email.includes('@')) throw new ScimError('validation_error', 'userName or emails must hold an email address', 400, 'invalidValue');
    return email;
}

const displayNameOf = (c: IScimUserChange): string | undefined =>
    c.displayName || c.formatted || [c.givenName, c.familyName].filter(Boolean).join(' ') || undefined;

/** F10: a racing create or an update onto someone else's email or userName is a 409, never a 500 (Entra quarantines on 5xx). */
function uniqueConflict(err: unknown): never {
    const e = err as { code?: string; constraint?: string };
    if (e.code === '23505' && (e.constraint === 'users_email_key' || e.constraint === 'users_scim_user_name_key')) {
        throw new ScimError('conflict', 'A user with that userName or email already exists', 409, 'uniqueness');
    }
    throw err;
}

const NO_SEAT = 'No seat available: deactivate someone or add seats to the licence';

/**
 * F22: SCIM does not apply the allowed domains. The IdP is trusted to
 * provision; a person outside them holds a seat but cannot sign in by SSO.
 */
export async function createScimUser(req: FastifyRequest, change: IScimUserChange): Promise<UserRow> {
    const userName = change.userName ?? '';
    const email = scimEmail(change.email ?? userName);
    const user = await db
        .transaction()
        .execute(async (trx) => {
            await sql`SELECT id FROM org_settings WHERE id = 1 FOR UPDATE`.execute(trx);
            // Also for a break-glass account: SCIM may not see it, but cannot take its email (decision 13).
            if (await findUserByEmail(email, trx)) {
                throw new ScimError('conflict', 'A user with that email already exists', 409, 'uniqueness');
            }
            if (!(await seatAvailable(trx))) throw new ApiError('conflict', NO_SEAT, 409);
            return createUser(
                {
                    email,
                    display_name: displayNameOf(change) ?? email,
                    org_role: 'member',
                    scim_user_name: userName,
                    scim_external_id: change.externalId ?? null,
                },
                trx,
            );
        })
        .catch(uniqueConflict);
    await auditFrom(req, 'user.create', { type: 'user', id: user.id }, { email: user.email, org_role: 'member', local: false });
    // An IdP may provision someone inactive; the seat is freed again at once.
    if (change.active === false) return adminUpdateUser(req, null, user.id, { status: 'deactivated' });
    return user;
}

/**
 * PUT and PATCH. A status change goes through `adminUpdateUser` (null actor),
 * so every deactivation side effect, the seat rule and the last-admin rule run
 * exactly as on Admin → Users.
 */
export async function updateScimUser(
    req: FastifyRequest,
    id: string,
    change: IScimUserChange,
    mode: 'put' | 'patch',
): Promise<UserRow> {
    let row = await findScimUser(id);
    const emailIn = mode === 'put' ? (change.email ?? change.userName) : change.email;
    const next: Updateable<UsersTable> = {};
    if (emailIn !== undefined) next.email = scimEmail(emailIn);
    const name = displayNameOf(change);
    if (name !== undefined) next.display_name = name;
    if (change.userName !== undefined) next.scim_user_name = change.userName;
    if (change.externalId !== undefined) next.scim_external_id = change.externalId;
    // Okta re-sends the whole profile on every sync: write and audit only what moved.
    for (const k of Object.keys(next) as Array<keyof typeof next>) if (next[k] === row[k as keyof UserRow]) delete next[k];
    const changed = Object.keys(next).sort();
    if (changed.length > 0) {
        const updated = await db
            .updateTable('users')
            .set(next)
            .where('id', '=', id)
            .where('password_hash', 'is', null)
            .returningAll()
            .executeTakeFirst()
            .catch(uniqueConflict);
        if (!updated) throw new ApiError('not_found', 'User not found', 404);
        row = updated;
        await auditFrom(req, 'user.update', { type: 'user', id }, { changed });
    }
    if (change.active !== undefined) {
        const status = change.active ? 'active' : 'deactivated';
        if (status !== row.status) row = await adminUpdateUser(req, null, id, { status });
    }
    return row;
}

/** DELETE is a deactivation: the row, the person's history and Tasks stay (decision 18). */
export async function deactivateScimUser(req: FastifyRequest, id: string): Promise<void> {
    const row = await findScimUser(id);
    if (row.status !== 'deactivated') await adminUpdateUser(req, null, id, { status: 'deactivated' });
}
