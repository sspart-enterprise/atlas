import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { seatAvailable } from './license.js';
import { teamsService } from './teams.js';
import { createUser, findUserByEmail, type UserRow } from './users.js';

// One just-in-time provisioning path for every SSO protocol. Each protocol
// verifies its own response and maps it to an `ISsoIdentity`; the account
// rules (allowed domains, seats, linking, admin group, mapped teams) live
// only here.

/** A failure the login page has copy for (`/login?error=<code>`). */
export class SsoLoginError extends Error {
    constructor(
        public readonly code:
            'domain_not_allowed' | 'deactivated' | 'no_seat' | 'oidc_failed' | 'sso_failed',
        reason: string
    ) {
        super(reason);
    }
}

export interface ISsoIdentity {
    protocol: 'oidc' | 'saml';
    subject: string;
    /** OIDC's bare `sub`, which older Atlas versions stored before subjects were scoped by issuer. */
    legacySubject?: string;
    email: string;
    name: string | null;
    /** `null` means unknown, which is not the same as "in no group". */
    groups: string[] | null;
}

/**
 * Match by subject, else by email, else create. The caller has already
 * vouched for the email (OIDC: `email_verified`). The admin group and the
 * IdP-mapped teams are re-evaluated on every login, except break-glass
 * accounts are left alone and unknown groups (`null`) change neither the role
 * nor any team.
 */
export async function provisionSsoUser(
    id: ISsoIdentity,
    policy: { adminGroup: string | null; allowedDomains: string[] }
): Promise<{ user: UserRow; teamsChanged: boolean }> {
    const column = id.protocol === 'saml' ? 'saml_subject' : 'oidc_subject';
    const failed = id.protocol === 'saml' ? 'sso_failed' : 'oidc_failed';
    const email = id.email.trim().toLowerCase();
    const domain = email.split('@')[1] ?? '';
    if (!email || !policy.allowedDomains.map((d) => d.toLowerCase()).includes(domain)) {
        throw new SsoLoginError(
            'domain_not_allowed',
            `email domain not allowed: ${domain || '(none)'}`
        );
    }
    const { adminGroup } = policy;
    const { groups } = id;
    const isAdmin = !!adminGroup && (groups ?? []).includes(adminGroup);
    const name = id.name?.trim() || email;

    // Two tabs (or a SCIM create) racing the same first login: the loser hits a
    // unique key. Signing in again finds the winner's row, so it is a retryable failure.
    const raced = (err: unknown): never => {
        if ((err as { code?: string }).code === '23505') throw new SsoLoginError(failed, 'a concurrent first login; sign in again');
        throw err;
    };
    let user = await db
        .selectFrom('users')
        .selectAll()
        .where(column, '=', id.subject)
        .executeTakeFirst();
    if (!user && id.legacySubject) {
        // Moved to the scoped form on first match, so a later IdP with the same `sub` cannot match it.
        user = await db
            .updateTable('users')
            .set({ oidc_subject: id.subject })
            .where('oidc_subject', '=', id.legacySubject)
            .returningAll()
            .executeTakeFirst()
            .catch(raced);
    }
    if (!user) {
        const byEmail = await findUserByEmail(email);
        if (byEmail) {
            if (byEmail.status !== 'active')
                throw new SsoLoginError('deactivated', 'user is deactivated');
            if (byEmail[column])
                throw new SsoLoginError(failed, 'account is linked to another identity');
            // Whoever controls the email at the IdP (SAML has no email_verified; an OIDC
            // IdP may let users edit theirs) must never reach a break-glass (password) account.
            if (byEmail.password_hash) {
                throw new SsoLoginError(failed, `a password account cannot sign in by ${id.protocol === 'saml' ? 'SAML' : 'OIDC'}`);
            }
            // Conditional on the row still being unlinked and password-free:
            // two identities racing for one email link once.
            const linked = await db
                .updateTable('users')
                .set(column === 'oidc_subject' ? { oidc_subject: id.subject } : { saml_subject: id.subject })
                .where('id', '=', byEmail.id)
                .where(column, 'is', null)
                .where('password_hash', 'is', null)
                .returningAll()
                .executeTakeFirst()
                .catch(raced);
            if (!linked) throw new SsoLoginError(failed, 'account is linked to another identity');
            user = linked;
        } else {
            // A new person needs a free seat. The row lock on the org
            // singleton serialises concurrent first logins, so two cannot
            // both take the last seat.
            user = await db.transaction().execute(async (trx) => {
                await sql`SELECT id FROM org_settings WHERE id = 1 FOR UPDATE`.execute(trx);
                if (!(await seatAvailable(trx)))
                    throw new SsoLoginError('no_seat', 'no seat available');
                return createUser(
                    {
                        email,
                        display_name: name,
                        org_role: isAdmin ? 'admin' : 'member',
                        [column]: id.subject,
                    },
                    trx
                );
            }).catch(raced);
        }
    }
    if (user.status !== 'active') throw new SsoLoginError('deactivated', 'user is deactivated');
    // Also covers a SAML-linked account that was given a password later.
    if (id.protocol === 'saml' && user.password_hash) {
        throw new SsoLoginError('sso_failed', 'a password account cannot sign in by SAML');
    }
    // With no admin group configured, Admin → Users decides the role; a
    // break-glass (password) account keeps whatever role it was given there.
    // Unknown groups (e.g. an Entra overage token) never demote anyone.
    const role =
        adminGroup && !user.password_hash && groups !== null
            ? isAdmin
                ? 'admin'
                : 'member'
            : user.org_role;
    const { id: userId, password_hash } = user;
    return db.transaction().execute(async (trx) => {
        const updated = await trx
            .updateTable('users')
            .set({ org_role: role, last_login_at: new Date().toISOString() })
            .where('id', '=', userId)
            .returningAll()
            .executeTakeFirstOrThrow();
        const teamsChanged =
            groups !== null && !password_hash
                ? await teamsService.syncIdpTeams(userId, groups, trx)
                : false;
        return { user: updated, teamsChanged };
    });
}
