import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UsersModule from './users.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { testLicense } from '../../tests/_license.js';
import { installLicense, loadLicense } from './license.js';
import { provisionSsoUser, SsoLoginError, type ISsoIdentity } from './sso-provision.js';
import { createUser, type UserRow } from './users.js';

vi.mock('./license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// A hook run right after provisionSsoUser reads the email's row, so a test can
// change the database between that read and the conditional write (the races
// fixed in 7d58ed0c and the M1 23505 mapping).
const hook = vi.hoisted(() => ({ afterEmailRead: null as null | ((row: unknown) => Promise<void>) }));
vi.mock('./users.js', async (orig) => {
    const actual = await orig<typeof UsersModule>();
    return {
        ...actual,
        findUserByEmail: async (...args: Parameters<typeof actual.findUserByEmail>) => {
            const row = await actual.findUserByEmail(...args);
            const h = hook.afterEmailRead;
            hook.afterEmailRead = null;
            if (h) await h(row);
            return row;
        },
    };
});

const policy = { adminGroup: 'atlas-admins', allowedDomains: ['example.com'] };
const saml: ISsoIdentity = { protocol: 'saml', subject: 'https://idp.test/saml ada-1', email: 'ada@example.com', name: 'Ada', groups: ['engineering'] };
const oidc: ISsoIdentity = { protocol: 'oidc', subject: 'oidc-ada', email: 'ada@example.com', name: 'Ada', groups: null };

async function refusal(id: ISsoIdentity, p = policy): Promise<{ code: string; message: string }> {
    const err = await provisionSsoUser(id, p).then(
        () => null,
        (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SsoLoginError);
    return { code: (err as SsoLoginError).code, message: (err as Error).message };
}

const userByEmail = (email: string) => testDb.selectFrom('users').selectAll().where('email', '=', email).executeTakeFirst();

beforeEach(async () => {
    await truncateAll();
    hook.afterEmailRead = null;
    await installLicense(testLicense({ seats: 10 }), { user_id: null, ip: null }, 'upload');
    await loadLicense();
    await testDb.insertInto('teams').values({ id: 'team-eng', name: 'Eng', idp_group: 'engineering' }).execute();
});
afterAll(async () => {
    await closeTestDb();
});

describe('provisionSsoUser (Wave 7 Task 2)', () => {
    it('a) creates a new SAML person with saml_subject only, as a member of the mapped team', async () => {
        const { user, teamsChanged } = await provisionSsoUser(saml, policy);
        expect(user).toMatchObject({ email: 'ada@example.com', display_name: 'Ada', saml_subject: saml.subject, oidc_subject: null, org_role: 'member' });
        expect(user.last_login_at).not.toBeNull();
        expect(teamsChanged).toBe(true);
        expect(await testDb.selectFrom('team_members').select(['team_id', 'role']).where('user_id', '=', user.id).execute()).toEqual([{ team_id: 'team-eng', role: 'member' }]);
        // The admin group makes an admin; a blank name falls back to the email.
        const { user: bo } = await provisionSsoUser({ ...saml, subject: 'bo', email: ' Bo@Example.com ', name: '  ', groups: ['atlas-admins'] }, policy);
        expect(bo).toMatchObject({ email: 'bo@example.com', display_name: 'bo@example.com', org_role: 'admin' });
    });

    it('b) an OIDC-linked person (no password) signing in by SAML is linked by email and keeps id, role and manual team role', async () => {
        const ada = await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'admin', oidc_subject: 'oidc-ada' });
        await testDb.insertInto('teams').values({ id: 'team-manual', name: 'Manual', idp_group: null }).execute();
        await testDb.insertInto('team_members').values({ team_id: 'team-manual', user_id: ada.id, role: 'admin' }).execute();
        const { user, teamsChanged } = await provisionSsoUser({ ...saml, groups: null }, { adminGroup: null, allowedDomains: ['example.com'] });
        expect(user).toMatchObject({ id: ada.id, oidc_subject: 'oidc-ada', saml_subject: saml.subject, org_role: 'admin' });
        expect(teamsChanged).toBe(false);
        expect(await testDb.selectFrom('team_members').select(['team_id', 'role']).where('user_id', '=', ada.id).execute()).toEqual([{ team_id: 'team-manual', role: 'admin' }]);
        // Signing in again matches by subject.
        expect((await provisionSsoUser({ ...saml, groups: null }, policy)).user.id).toBe(ada.id);
    });

    it('c) an email already linked to another SAML subject is sso_failed; OIDC to another identity is oidc_failed', async () => {
        await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member', saml_subject: 'https://idp.test/saml other', oidc_subject: 'oidc-other' });
        expect(await refusal(saml)).toEqual({ code: 'sso_failed', message: 'account is linked to another identity' });
        expect(await refusal(oidc)).toEqual({ code: 'oidc_failed', message: 'account is linked to another identity' });
    });

    it('d) refuses a disallowed domain, a deactivated person and a new person with no seat', async () => {
        expect(await refusal({ ...saml, email: 'x@evil.io' })).toEqual({ code: 'domain_not_allowed', message: 'email domain not allowed: evil.io' });
        expect(await refusal({ ...saml, email: 'no-at-sign' })).toEqual({ code: 'domain_not_allowed', message: 'email domain not allowed: (none)' });
        // Allowed domains compare case-insensitively.
        await expect(provisionSsoUser({ ...saml, email: 'ada@EXAMPLE.com' }, { ...policy, allowedDomains: ['Example.COM'] })).resolves.toBeTruthy();
        await truncateAll();
        await installLicense(testLicense({ seats: 10 }), { user_id: null, ip: null }, 'upload');
        await loadLicense();
        const ada = await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member' });
        await testDb.updateTable('users').set({ status: 'deactivated' }).where('id', '=', ada.id).execute();
        expect(await refusal(saml)).toEqual({ code: 'deactivated', message: 'user is deactivated' });
        // Linked already, then deactivated: matched by subject, still refused.
        await testDb.updateTable('users').set({ saml_subject: saml.subject }).where('id', '=', ada.id).execute();
        expect(await refusal(saml)).toEqual({ code: 'deactivated', message: 'user is deactivated' });
        await installLicense(testLicense({ seats: 1 }), { user_id: null, ip: null }, 'upload');
        await loadLicense();
        await createUser({ email: 'bo@example.com', display_name: 'Bo', org_role: 'member' });
        expect(await refusal({ ...saml, subject: 'cy', email: 'cy@example.com' })).toEqual({ code: 'no_seat', message: 'no seat available' });
        expect(await userByEmail('cy@example.com')).toBeUndefined();
    });

    it('e) groups null leaves teams and role alone; [] removes mapped teams and demotes', async () => {
        const { user } = await provisionSsoUser({ ...saml, groups: ['engineering', 'atlas-admins'] }, policy);
        expect(user.org_role).toBe('admin');
        const again = await provisionSsoUser({ ...saml, groups: null }, policy);
        expect(again).toMatchObject({ teamsChanged: false, user: { org_role: 'admin' } });
        expect(await testDb.selectFrom('team_members').select('team_id').where('user_id', '=', user.id).execute()).toHaveLength(1);
        const none = await provisionSsoUser({ ...saml, groups: [] }, policy);
        expect(none).toMatchObject({ teamsChanged: true, user: { org_role: 'member' } });
        expect(await testDb.selectFrom('team_members').select('team_id').where('user_id', '=', user.id).execute()).toEqual([]);
    });

    it('F4: SAML never links or signs in a password account; OIDC never links one but keeps an existing link', async () => {
        await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'admin', password_hash: 'x' });
        expect(await refusal(saml)).toEqual({ code: 'sso_failed', message: 'a password account cannot sign in by SAML' });
        expect((await userByEmail('ada@example.com'))?.saml_subject).toBeNull();
        // A SAML-linked account given a password later is refused too, and nothing is written.
        await testDb.updateTable('users').set({ saml_subject: saml.subject }).execute();
        const before = await userByEmail('ada@example.com');
        expect(await refusal(saml)).toEqual({ code: 'sso_failed', message: 'a password account cannot sign in by SAML' });
        expect((await userByEmail('ada@example.com'))?.last_login_at).toEqual(before?.last_login_at);
        // OIDC: whoever controls the email at the IdP cannot take over a break-glass account by linking.
        expect(await refusal(oidc)).toEqual({ code: 'oidc_failed', message: 'a password account cannot sign in by OIDC' });
        expect((await userByEmail('ada@example.com'))?.oidc_subject).toBeNull();
        // One linked before this rule keeps its role, and its teams are left alone.
        await testDb.updateTable('users').set({ oidc_subject: oidc.subject }).execute();
        const { user, teamsChanged } = await provisionSsoUser({ ...oidc, groups: ['engineering'] }, policy);
        expect(user).toMatchObject({ oidc_subject: 'oidc-ada', org_role: 'admin' });
        expect(teamsChanged).toBe(false);
    });

    it('an OIDC login moves a bare legacy subject to the issuer-scoped form, which another issuer cannot match', async () => {
        const ada = await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member', oidc_subject: 'ada-sub' });
        const scoped = { ...oidc, subject: 'https://idp-a.test|ada-sub', legacySubject: 'ada-sub' };
        expect((await provisionSsoUser(scoped, policy)).user).toMatchObject({ id: ada.id, oidc_subject: 'https://idp-a.test|ada-sub' });
        expect((await provisionSsoUser(scoped, policy)).user.id).toBe(ada.id);
        // Another IdP issuing the same `sub` (and a different email) gets its own account.
        const other = await provisionSsoUser({ ...oidc, subject: 'https://idp-b.test|ada-sub', legacySubject: 'ada-sub', email: 'eve@example.com' }, policy);
        expect(other.user.id).not.toBe(ada.id);
    });

    it('7d58ed0c: a link raced by another identity, or a password set between read and update, is refused', async () => {
        const ada = await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member' });
        hook.afterEmailRead = async () => {
            await testDb.updateTable('users').set({ saml_subject: 'https://idp.test/saml rival' }).where('id', '=', ada.id).execute();
        };
        expect(await refusal(saml)).toEqual({ code: 'sso_failed', message: 'account is linked to another identity' });
        expect((await userByEmail('ada@example.com'))?.saml_subject).toBe('https://idp.test/saml rival');

        await testDb.updateTable('users').set({ saml_subject: null }).execute();
        hook.afterEmailRead = async () => {
            await testDb.updateTable('users').set({ password_hash: 'set-meanwhile' }).where('id', '=', ada.id).execute();
        };
        expect(await refusal(saml)).toEqual({ code: 'sso_failed', message: 'account is linked to another identity' });
        expect((await userByEmail('ada@example.com'))?.saml_subject).toBeNull();

        await testDb.updateTable('users').set({ oidc_subject: null, password_hash: null }).execute();
        hook.afterEmailRead = async () => {
            await testDb.updateTable('users').set({ oidc_subject: 'oidc-rival' }).where('id', '=', ada.id).execute();
        };
        expect(await refusal(oidc)).toEqual({ code: 'oidc_failed', message: 'account is linked to another identity' });
    });

    it('concurrent links of one email by two subjects: exactly one wins', async () => {
        await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member' });
        const results = await Promise.allSettled([provisionSsoUser(saml, policy), provisionSsoUser({ ...saml, subject: 'https://idp.test/saml ada-2' }, policy)]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect(lost.reason).toMatchObject({ code: 'sso_failed' });
    });

    it('M1: a 23505 from a racing create maps to sso_failed / oidc_failed; signing in again finds the winner', async () => {
        let winner: UserRow | undefined;
        // A SCIM create (or another first login) lands between the email read and the insert.
        hook.afterEmailRead = async () => {
            winner = await createUser({ email: 'ada@example.com', display_name: 'Ada (SCIM)', org_role: 'member' });
        };
        expect(await refusal(saml)).toEqual({ code: 'sso_failed', message: 'a concurrent first login; sign in again' });
        expect((await provisionSsoUser(saml, policy)).user.id).toBe(winner?.id);

        await truncateAll();
        await installLicense(testLicense({ seats: 10 }), { user_id: null, ip: null }, 'upload');
        await loadLicense();
        hook.afterEmailRead = async () => {
            await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member' });
        };
        expect(await refusal(oidc)).toEqual({ code: 'oidc_failed', message: 'a concurrent first login; sign in again' });
    });

    it('M1: a 23505 on the link update (the subject taken meanwhile) is a retryable sso_failed', async () => {
        await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member' });
        hook.afterEmailRead = async () => {
            await createUser({ email: 'other@example.com', display_name: 'Other', org_role: 'member', saml_subject: saml.subject });
        };
        expect(await refusal(saml)).toEqual({ code: 'sso_failed', message: 'a concurrent first login; sign in again' });
    });

});
