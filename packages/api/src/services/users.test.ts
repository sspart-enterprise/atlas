import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, truncateAll } from '../../tests/_pg-db.js';
import { countUsers, createUser, findUserByEmail, findUserById, toPublicUser } from './users.js';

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
                'org_role',
                'status',
            ].sort(),
        );
    });
});
