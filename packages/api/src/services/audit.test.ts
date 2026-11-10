import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createUser } from './users.js';
import { auditCsv, csvCell, writeAudit } from './audit.js';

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

const collect = async (g: AsyncGenerator<string>) => {
    const chunks: string[] = [];
    for await (const c of g) chunks.push(c);
    return chunks;
};

describe('audit csv', () => {
    it('a) csvCell leaves plain text alone and empties null', () => {
        expect(csvCell('workflow.start')).toBe('workflow.start');
        expect(csvCell(null)).toBe('');
    });
    it('b) csvCell quotes and neutralises', () => {
        expect(csvCell('a,b')).toBe('"a,b"');
        expect(csvCell('say "hi"')).toBe('"say ""hi"""');
        expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
        expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
        expect(csvCell('-1')).toBe("'-1");
    });
    it('c) auditCsv streams every row across pages, newest first, header once', async () => {
        const u = await createUser({ email: 'a@example.com', display_name: 'A', org_role: 'admin' });
        await testDb
            .insertInto('audit_log')
            .values(
                Array.from({ length: 450 }, (_, i) => ({
                    user_id: i === 0 ? null : u.id,
                    action: 'repo.add',
                    target_type: 'audit',
                    target_id: `t-${i}`,
                    detail: '{"k":"v"}',
                    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
                })) as never,
            )
            .execute();
        const out = (await collect(auditCsv({}))).join('');
        const lines = out.split('\r\n');
        expect(lines.pop()).toBe('');
        expect(lines).toHaveLength(451);
        expect(lines.filter((l) => l.startsWith('created_at,'))).toHaveLength(1);
        expect(lines[1]).toContain(',a@example.com,repo.add,audit,t-449,"{""k"":""v""}",');
        expect(lines[450]).toMatch(/^[^,]+,,,repo\.add,audit,t-0,/);
    });
    it('d) auditCsv honours the action filter', async () => {
        await writeAudit({ user_id: null, action: 'auth.login' });
        await writeAudit({ user_id: null, action: 'repo.add' });
        const lines = (await collect(auditCsv({ action: 'repo.add' }))).join('').split('\r\n');
        expect(lines).toHaveLength(3);
        expect(lines[1]).toContain(',repo.add,');
    });
});
