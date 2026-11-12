import type { FastifyRequest } from 'fastify';
import { sql, type Kysely, type Transaction, type Updateable } from 'kysely';
import { z } from 'zod';
import { ScimBoolSchema, ScimUserSchema, type ITeam, type ScimGroupSchema, type ScimPatchOp } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import type { DB, UsersTable } from '../db/types.js';
import { ApiError } from '../utils/errors.js';
import { auditFrom } from './audit.js';
import { seatAvailable } from './license.js';
import { publicOrigin } from './principal.js';
import { teamsService, type IIdpTx } from './teams.js';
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
        public readonly scimType: 'invalidFilter' | 'invalidValue' | 'invalidPath' | 'uniqueness'
    ) {
        super(kind, message, status);
    }
}

const FILTER = /^\s*(userName|externalId|emails(?:\.value)?|emails\[type eq "work"\]\.value)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

/** The only filters Okta and Entra send for Users; any other is refused, never guessed at. */
export function parseUserFilter(filter: string): {
    attr: 'userName' | 'externalId' | 'email';
    value: string;
} {
    const m = FILTER.exec(filter);
    if (!m) throw new ScimError('validation_error', 'Unsupported filter', 400, 'invalidFilter');
    const name = (m[1] ?? '').toLowerCase();
    const value = (m[2] ?? '').replace(/\\(["\\])/g, '$1');
    return {
        attr: name === 'username' ? 'userName' : name === 'externalid' ? 'externalId' : 'email',
        value,
    };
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
const emailOf = (emails: Emails | null | undefined): string | undefined => (emails?.find((e) => e.primary === true) ?? emails?.[0])?.value;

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
        meta: {
            resourceType: 'User',
            created: iso(row.created_at),
            location: `${publicOrigin()}/api/scim/v2/Users/${row.id}`,
        },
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
    count: number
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
                eb.or([eb(sql`lower(scim_user_name)`, '=', lower), eb.and([eb('scim_user_name', 'is', null), eb('email', '=', lower)])])
            );
        }
    }
    const [{ n }, rows] = await Promise.all([
        q
            .clearSelect()
            .select((eb) => eb.fn.countAll<string>().as('n'))
            .executeTakeFirstOrThrow(),
        q
            .orderBy('created_at')
            .orderBy('id')
            .offset(startIndex - 1)
            .limit(count)
            .execute(),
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

/**
 * M5: a `userName` equal to the email of someone not yet linked (no
 * `scim_user_name`) would make `userName eq` match two people, since that
 * person is found by email (decision 14). The IdP links them by PUT/PATCH instead.
 */
async function assertUserNameFree(userName: string, ex: Kysely<DB> | Transaction<DB>, self?: string): Promise<void> {
    const clash = await ex
        .selectFrom('users')
        .select('id')
        .where('scim_user_name', 'is', null)
        .where('email', '=', userName.trim().toLowerCase())
        .$if(self !== undefined, (qb) => qb.where('id', '!=', self ?? ''))
        .executeTakeFirst();
    if (clash) throw new ScimError('conflict', 'A user with that userName already exists', 409, 'uniqueness');
}

const NO_SEAT = 'No seat available: deactivate someone or add seats to the licence';

/**
 * F22: SCIM does not apply the allowed domains. The IdP is trusted to
 * provision; a person outside them holds a seat but cannot sign in by SSO.
 */
export async function createScimUser(req: FastifyRequest, change: IScimUserChange): Promise<UserRow> {
    const userName = change.userName ?? '';
    const email = scimEmail(change.email ?? userName);
    const { user, linked } = await db
        .transaction()
        .execute(async (trx) => {
            await sql`SELECT id FROM org_settings WHERE id = 1 FOR UPDATE`.execute(trx);
            const existing = await findUserByEmail(email, trx);
            if (existing) {
                // M5 ruling: an SSO-created person (no SCIM link, no password) is adopted, since Entra's
                // userName is the UPN, not the email. A break-glass account or an already-linked one never is
                // (decision 13): SCIM may not see it, but cannot take its email either.
                if (existing.scim_user_name !== null || existing.password_hash !== null) {
                    throw new ScimError('conflict', 'A user with that email already exists', 409, 'uniqueness');
                }
                await assertUserNameFree(userName, trx, existing.id);
                const adopted = await trx
                    .updateTable('users')
                    .set({
                        scim_user_name: userName,
                        scim_external_id: change.externalId ?? null,
                        ...(displayNameOf(change) ? { display_name: displayNameOf(change) } : {}),
                    })
                    .where('id', '=', existing.id)
                    .where('scim_user_name', 'is', null)
                    .where('password_hash', 'is', null)
                    .returningAll()
                    .executeTakeFirst();
                if (!adopted) throw new ScimError('conflict', 'A user with that email already exists', 409, 'uniqueness');
                return { user: adopted, linked: true };
            }
            await assertUserNameFree(userName, trx);
            if (!(await seatAvailable(trx))) throw new ApiError('conflict', NO_SEAT, 409);
            const created = await createUser(
                {
                    email,
                    display_name: displayNameOf(change) ?? email,
                    org_role: 'member',
                    scim_user_name: userName,
                    scim_external_id: change.externalId ?? null,
                },
                trx
            );
            return { user: created, linked: false };
        })
        .catch(uniqueConflict);
    if (linked) {
        await auditFrom(req, 'user.update', { type: 'user', id: user.id }, { linked: 'scim' });
        // The create's `active` applies to the adopted person too; reactivation takes a seat like any other.
        const status = change.active === undefined ? undefined : change.active ? 'active' : 'deactivated';
        if (status !== undefined && status !== user.status) return adminUpdateUser(req, null, user.id, { status });
        return user;
    }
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
export async function updateScimUser(req: FastifyRequest, id: string, change: IScimUserChange, mode: 'put' | 'patch'): Promise<UserRow> {
    let row = await findScimUser(id);
    const emailIn = mode === 'put' ? (change.email ?? change.userName) : change.email;
    const next: Updateable<UsersTable> = {};
    if (emailIn !== undefined) next.email = scimEmail(emailIn);
    const name = displayNameOf(change);
    if (name !== undefined) next.display_name = name;
    if (change.userName !== undefined) next.scim_user_name = change.userName;
    if (next.scim_user_name && next.scim_user_name !== row.scim_user_name) await assertUserNameFree(next.scim_user_name, db, id);
    if (change.externalId !== undefined) next.scim_external_id = change.externalId;
    // Okta re-sends the whole profile on every sync: write and audit only what moved.
    for (const k of Object.keys(next) as Array<keyof typeof next>) if (next[k] === row[k as keyof UserRow]) delete next[k];
    const changed = Object.keys(next).sort();
    const status = change.active === undefined ? undefined : change.active ? 'active' : 'deactivated';
    // M3: a repeat deactivation goes through too, so an IdP retry re-runs side effects that failed the first time.
    if (status !== undefined && (status !== row.status || status === 'deactivated')) {
        // One UPDATE: a 409 on the status (no seat, last active admin) leaves the profile as it was.
        row = await adminUpdateUser(req, null, id, { status }, next).catch(uniqueConflict);
        if (changed.length > 0) await auditFrom(req, 'user.update', { type: 'user', id }, { changed });
    } else if (changed.length > 0) {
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
    return row;
}

/** DELETE is a deactivation: the row, the person's history and Tasks stay (decision 18). */
export async function deactivateScimUser(req: FastifyRequest, id: string): Promise<void> {
    await findScimUser(id);
    // Also when already deactivated: the retry re-runs any side effect that failed (M3).
    await adminUpdateUser(req, null, id, { status: 'deactivated' });
}

// SCIM Groups (ADR 0044): a group is a team with `idp_group` set; any other
// team is invisible here (404). Membership reads and writes only ever touch
// password-less accounts (F11), and a group never takes over a hand-managed
// team (F12).

const GROUP_FILTER = /^\s*(displayName|externalId)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

function parseGroupFilter(filter: string): { attr: 'displayName' | 'externalId'; value: string } {
    const m = GROUP_FILTER.exec(filter);
    if (!m) throw new ScimError('validation_error', 'Unsupported filter', 400, 'invalidFilter');
    return {
        attr: (m[1] ?? '').toLowerCase() === 'displayname' ? 'displayName' : 'externalId',
        value: (m[2] ?? '').replace(/\\(["\\])/g, '$1'),
    };
}

export interface IScimGroupChange {
    displayName?: string;
    externalId?: string;
    add: string[];
    remove: string[];
    replaceMembers?: string[];
}

const MEMBER_PATH = /^members(?:\[\s*value\s+eq\s+"((?:[^"\\]|\\.)*)"\s*\])?$/i;

function memberIds(value: unknown): string[] {
    const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
    return list.flatMap((m) => {
        const v = (m as { value?: unknown } | null)?.value;
        return typeof v === 'string' && v ? [v] : [];
    });
}

export function groupChangeFromPatch(ops: ScimPatchOp[]): IScimGroupChange {
    const out: IScimGroupChange = { add: [], remove: [] };
    const setAttr = (key: string, value: unknown) => {
        const k = key.toLowerCase();
        if (k === 'displayname') out.displayName = text(200).min(1).parse(value);
        else if (k === 'externalid') out.externalId = text(200).min(1).parse(value);
    };
    // Once a replace (or remove-all) set the list, later adds and removes edit that list.
    const addTo = (ids: string[]) => (out.replaceMembers ? out.replaceMembers.push(...ids) : out.add.push(...ids));
    const removeFrom = (ids: string[]) => {
        if (out.replaceMembers) out.replaceMembers = out.replaceMembers.filter((i) => !ids.includes(i));
        else out.remove.push(...ids);
    };
    for (const op of ops) {
        const path = op.path?.trim();
        const m = path ? MEMBER_PATH.exec(path) : null;
        if (m) {
            const one = m[1]?.replace(/\\(["\\])/g, '$1');
            if (op.op === 'remove') {
                // F23 (RFC 7644 §3.5.2.2): `remove` on members with no value removes every member.
                if (one !== undefined) removeFrom([one]);
                else if (op.value === undefined || op.value === null) {
                    out.replaceMembers = [];
                    out.add = [];
                    out.remove = [];
                } else removeFrom(memberIds(op.value));
            } else if (one !== undefined) {
                // Atlas stores nothing on a member but its id, so a filtered add or replace has nothing to change: refuse, never widen to the whole list.
                throw new ScimError('validation_error', 'A filtered members path is only supported for remove', 400, 'invalidPath');
            } else if (op.op === 'add') addTo(memberIds(op.value));
            else if (Array.isArray(op.value)) {
                // Only an explicit list (`[]` included) replaces; a replace with no value changes nothing.
                out.replaceMembers = memberIds(op.value);
                out.add = [];
                out.remove = [];
            }
        } else if (op.op === 'remove') continue;
        else if (path) setAttr(path, op.value);
        // Okta: `replace` with no path and an object value (`{ displayName }`; its `id` is ignored). `members` in it applies too.
        else if (op.value && typeof op.value === 'object' && !Array.isArray(op.value)) {
            for (const [k, v] of Object.entries(op.value)) {
                if (k.toLowerCase() !== 'members') setAttr(k, v);
                else if (op.op === 'add') addTo(memberIds(v));
                else if (Array.isArray(v)) {
                    out.replaceMembers = memberIds(v);
                    out.add = [];
                    out.remove = [];
                }
            }
        }
    }
    return out;
}

export function groupChangeFromResource(body: z.infer<typeof ScimGroupSchema>): IScimGroupChange {
    return {
        displayName: body.displayName,
        ...(body.externalId ? { externalId: body.externalId } : {}),
        add: [],
        remove: [],
        ...(body.members ? { replaceMembers: body.members.map((m) => m.value) } : {}),
    };
}

export type ScimMember = { user_id: string; email: string };

export function toScimGroup(team: ITeam, members: ScimMember[] | null): Record<string, unknown> {
    return {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
        id: team.id,
        displayName: team.name,
        ...(team.idp_group !== team.name && team.idp_group ? { externalId: team.idp_group } : {}),
        ...(members ? { members: members.map((m) => ({ value: m.user_id, display: m.email })) } : {}),
        meta: {
            resourceType: 'Group',
            created: iso(team.created_at),
            location: `${publicOrigin()}/api/scim/v2/Groups/${team.id}`,
        },
    };
}

const mappedTeams = () => db.selectFrom('teams').selectAll().where('idp_group', 'is not', null);

export async function findScimTeam(id: string): Promise<ITeam> {
    const row = await mappedTeams().where('id', '=', id).executeTakeFirst();
    if (!row) throw new ApiError('not_found', 'Group not found', 404);
    return row;
}

/** Members of the given teams, password-less accounts only (F11). */
export async function scimMembersOf(teamIds: string[]): Promise<Map<string, ScimMember[]>> {
    const out = new Map<string, ScimMember[]>(teamIds.map((id) => [id, []]));
    if (teamIds.length === 0) return out;
    const rows = await db
        .selectFrom('team_members as tm')
        .innerJoin('users as u', 'u.id', 'tm.user_id')
        .select(['tm.team_id', 'tm.user_id', 'u.email'])
        .where('tm.team_id', 'in', teamIds)
        .where('u.password_hash', 'is', null)
        .orderBy('u.email')
        .execute();
    for (const r of rows) out.get(r.team_id)?.push({ user_id: r.user_id, email: r.email });
    return out;
}

export async function listScimGroups(
    filter: string | undefined,
    startIndex: number,
    count: number
): Promise<{ total: number; rows: ITeam[] }> {
    let q = mappedTeams();
    if (filter !== undefined) {
        const { attr, value } = parseGroupFilter(filter);
        q = attr === 'displayName' ? q.where(sql`lower(name)`, '=', value.toLowerCase()) : q.where('idp_group', '=', value);
    }
    const [{ n }, rows] = await Promise.all([
        q
            .clearSelect()
            .select((eb) => eb.fn.countAll<string>().as('n'))
            .executeTakeFirstOrThrow(),
        q
            .orderBy('created_at')
            .orderBy('id')
            .offset(startIndex - 1)
            .limit(count)
            .execute(),
    ]);
    return { total: Number(n), rows };
}

/** A name or group clash is a 409 uniqueness (Entra and Okta read it), never a plain conflict. */
function teamClash(err: unknown): never {
    if (err instanceof ApiError && err.status === 409) throw new ScimError('conflict', err.message, 409, 'uniqueness');
    throw err;
}

/** Unknown and break-glass member ids are skipped by the team functions (F11), never refused. */
async function applyMembers(req: FastifyRequest, tx: IIdpTx, teamId: string, change: IScimGroupChange): Promise<void> {
    if (change.replaceMembers) {
        const want = new Set(change.replaceMembers);
        const rows = await tx.trx
            .selectFrom('team_members as tm')
            .innerJoin('users as u', 'u.id', 'tm.user_id')
            .select('tm.user_id')
            .where('tm.team_id', '=', teamId)
            .where('u.password_hash', 'is', null)
            .execute();
        await teamsService.removeIdpMembers(
            req,
            teamId,
            rows.map((r) => r.user_id).filter((i) => !want.has(i)),
            tx
        );
        await teamsService.addIdpMembers(req, teamId, [...want], tx);
    }
    await teamsService.addIdpMembers(req, teamId, change.add, tx);
    await teamsService.removeIdpMembers(req, teamId, change.remove, tx);
}

/** One transaction per write: the team row is locked so concurrent pushes serialise; audit and SSE run after commit (M1). */
async function inTeamTx<T>(teamId: string, work: (tx: IIdpTx) => Promise<T>): Promise<T> {
    const tx: Pick<IIdpTx, 'after'> = { after: [] };
    const result = await db.transaction().execute(async (trx) => {
        const locked = await trx
            .selectFrom('teams')
            .select('id')
            .where('id', '=', teamId)
            .where('idp_group', 'is not', null)
            .forUpdate()
            .executeTakeFirst();
        if (!locked) throw new ApiError('not_found', 'Group not found', 404);
        return work({ trx, ...tx });
    });
    for (const f of tx.after) await f();
    return result;
}

/**
 * F12: links only by `idp_group = key`; a team that merely has that name is never taken over.
 * Linking an existing group only ADDS the given members (I1); it never removes anyone.
 */
export async function createScimGroup(req: FastifyRequest, change: IScimGroupChange): Promise<ITeam> {
    const name = change.displayName ?? '';
    const key = change.externalId ?? name;
    let team = await db.selectFrom('teams').selectAll().where('idp_group', '=', key).executeTakeFirst();
    if (!team) {
        const clash = await db
            .selectFrom('teams')
            .select('id')
            .where(sql`lower(name)`, '=', name.toLowerCase())
            .executeTakeFirst();
        if (clash) {
            throw new ScimError(
                'conflict',
                'A team with that name exists and is not mapped to an IdP group; map it on Admin → Teams',
                409,
                'uniqueness'
            );
        }
        team = await teamsService.create(req, { name, idp_group: key }).catch(teamClash);
    }
    const add = [...(change.replaceMembers ?? []), ...change.add];
    const id = team.id;
    await inTeamTx(id, (tx) => applyMembers(req, tx, id, { add, remove: [] }));
    return team;
}

/** PUT and PATCH. `idp_group` follows a rename only when it equalled the old name (decision 16). */
export async function updateScimGroup(req: FastifyRequest, id: string, change: IScimGroupChange): Promise<ITeam> {
    return inTeamTx(id, async (tx) => {
        const before = await tx.trx.selectFrom('teams').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
        const name = change.displayName ?? before.name;
        const idp_group = change.externalId ?? (before.idp_group === before.name ? name : before.idp_group);
        if (name !== before.name || idp_group !== before.idp_group) {
            // Names are case-insensitive (ADR 0044); `teams.name UNIQUE` alone is not.
            // Only a rename can clash; an externalId-only change must not trip over a legacy case variant.
            const clash =
                name !== before.name &&
                (await tx.trx
                    .selectFrom('teams')
                    .select('id')
                    .where(sql`lower(name)`, '=', name.toLowerCase())
                    .where('id', '!=', id)
                    .executeTakeFirst());
            if (clash) throw new ScimError('conflict', 'A team with that name already exists', 409, 'uniqueness');
            await tx.trx
                .updateTable('teams')
                .set({ name, idp_group })
                .where('id', '=', id)
                .execute()
                .catch((err: unknown) => {
                    const { code, constraint } = err as { code?: string; constraint?: string };
                    if (code === '23505') {
                        throw new ScimError(
                            'conflict',
                            constraint === 'teams_idp_group_key'
                                ? 'Another team is already mapped to that group'
                                : 'A team with that name already exists',
                            409,
                            'uniqueness'
                        );
                    }
                    throw err;
                });
            tx.after.push(() =>
                auditFrom(
                    req,
                    'team.update',
                    { type: 'team', id },
                    {
                        from: before.name,
                        to: name,
                        ...(idp_group !== before.idp_group ? { idp_group: { from: before.idp_group, to: idp_group } } : {}),
                    }
                )
            );
        }
        await applyMembers(req, tx, id, change);
        return { ...before, name, idp_group };
    });
}

/** DELETE unmaps the team: the team, its projects and its people stay. */
export async function unlinkScimGroup(req: FastifyRequest, id: string): Promise<void> {
    const team = await findScimTeam(id);
    await teamsService.update(req, id, { name: team.name, idp_group: null });
}
