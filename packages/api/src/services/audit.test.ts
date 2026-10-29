import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createUser } from './users.js';
import { writeAudit } from './audit.js';

beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await closeTestDb();
});

describe('audit', () => {
    it('appends a row with jsonb detail', async () => {
        const u = await createUser({ email: 'a@example.com', display_name: 'A', org_role: 'admin' });
        await writeAudit({ user_id: u.id, action: 'auth.login', detail: { method: 'local' }, ip: '10.0.0.1' });
        const rows = await testDb.selectFrom('audit_log').selectAll().execute();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            user_id: u.id,
            action: 'auth.login',
            detail: { method: 'local' },
            ip: '10.0.0.1',
        });
    });
});
