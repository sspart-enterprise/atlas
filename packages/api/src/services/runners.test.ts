// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Runner registration and listing, at the service level: expiry,
// token lookup, live jobs and revoke edges (routes/runners.test.ts covers HTTP).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestUser } from '../../tests/_auth.js';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import {
    DEVICE_CODE_TTL_MS,
    approveDeviceCode,
    connectRequest,
    createDeviceCode,
    getRunnerDetail,
    listRunners,
    pollDeviceCode,
    revokeRunner,
    runnerByToken,
} from './runners.js';

beforeEach(async () => {
    await truncateAll();
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
    await closeTestDb();
});

describe('device codes', () => {
    it('expire after the TTL and are swept', async () => {
        const code = await createDeviceCode({ name: 'laptop' });
        expect(await connectRequest(code.user_code)).toEqual({ user_code: code.user_code, name: 'laptop', hostname: null, os: null });
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + DEVICE_CODE_TTL_MS + 1);
        expect(await connectRequest(code.user_code)).toBeNull();
        expect(await pollDeviceCode(code.device_code)).toEqual({ status: 'expired' });
    });

    it('a denied code answers denied once, then is gone', async () => {
        const code = await createDeviceCode({ name: 'laptop', hostname: 'box', os: 'linux' });
        const { user } = await createTestUser();
        expect(await approveDeviceCode(code.user_code, user.id, false, null)).toBeNull();
        expect(await connectRequest(code.user_code)).toBeNull();
        expect(await approveDeviceCode(code.user_code, user.id, true, null)).toBeNull();
        expect(await pollDeviceCode(code.device_code)).toEqual({ status: 'denied' });
        expect(await pollDeviceCode(code.device_code)).toEqual({ status: 'expired' });
    });

    it('a) a code survives without any process memory', async () => {
        const { user } = await createTestUser();
        const code = await createDeviceCode({ name: 'laptop' });
        vi.resetModules();
        const fresh = await import('./runners.js');
        expect(await fresh.connectRequest(code.user_code)).toMatchObject({ name: 'laptop' });
        expect(await fresh.approveDeviceCode(code.user_code, user.id, true, null)).toEqual({ runner_id: expect.any(String) });
        expect(await fresh.pollDeviceCode(code.device_code)).toMatchObject({ status: 'approved', token: expect.stringMatching(/^atrn_/) });
    });

    it('b) two polls at once hand the token out once', async () => {
        const { user } = await createTestUser();
        const code = await createDeviceCode({ name: 'laptop' });
        await approveDeviceCode(code.user_code, user.id, true, null);
        const answers = await Promise.all([pollDeviceCode(code.device_code), pollDeviceCode(code.device_code)]);
        expect(answers.filter((a) => a.status === 'approved')).toHaveLength(1);
    });

    it('b2) two approvals at once mint one token', async () => {
        const { user } = await createTestUser();
        const code = await createDeviceCode({ name: 'laptop' });
        const results = await Promise.all([approveDeviceCode(code.user_code, user.id, true, null), approveDeviceCode(code.user_code, user.id, true, null)]);
        expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('c) the row holds neither the device code nor the token in clear', async () => {
        const { user } = await createTestUser();
        const code = await createDeviceCode({ name: 'laptop' });
        await approveDeviceCode(code.user_code, user.id, true, null);
        const row = JSON.stringify(await testDb.selectFrom('runner_device_codes').selectAll().executeTakeFirstOrThrow());
        expect(row).not.toContain(code.device_code);
        expect(row).not.toContain('atrn_');
        expect(row).not.toContain('laptop');
    });

    it('d) an expired code is unknown and is removed by the next create', async () => {
        const code = await createDeviceCode({ name: 'old' });
        await testDb.updateTable('runner_device_codes').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
        expect(await connectRequest(code.user_code)).toBeNull();
        await createDeviceCode({ name: 'new' });
        expect(await testDb.selectFrom('runner_device_codes').select('user_code').execute()).toHaveLength(1);
    });

    it('e) a user code that keeps colliding is tried 5 times, then fails', async () => {
        try {
            await sql`CREATE SEQUENCE dc_attempts`.execute(testDb);
            await sql`CREATE FUNCTION dc_collide() RETURNS trigger AS $$ BEGIN PERFORM nextval('dc_attempts'); RAISE unique_violation; END $$ LANGUAGE plpgsql`.execute(testDb);
            await sql`CREATE TRIGGER dc_collide BEFORE INSERT ON runner_device_codes FOR EACH ROW EXECUTE FUNCTION dc_collide()`.execute(testDb);
            await expect(createDeviceCode({ name: 'x' })).rejects.toMatchObject({ code: '23505' });
            const { rows } = await sql<{ last_value: string }>`SELECT last_value FROM dc_attempts`.execute(testDb);
            expect(Number(rows[0]!.last_value)).toBe(5);
        } finally {
            await sql`DROP TRIGGER IF EXISTS dc_collide ON runner_device_codes`.execute(testDb);
            await sql`DROP FUNCTION IF EXISTS dc_collide`.execute(testDb);
            await sql`DROP SEQUENCE IF EXISTS dc_attempts`.execute(testDb);
        }
    });

    it('f) an expired code is never handed out, even before a sweep', async () => {
        const { user } = await createTestUser();
        const code = await createDeviceCode({ name: 'laptop' });
        await approveDeviceCode(code.user_code, user.id, true, null);
        await testDb.updateTable('runner_device_codes').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
        expect(await pollDeviceCode(code.device_code)).toEqual({ status: 'expired' });
    });

    it('a short or odd code is normalised and unknown', async () => {
        expect(await connectRequest('ab-c')).toBeNull();
    });
});

describe('runnerByToken', () => {
    it('ignores anything that is not a runner token', async () => {
        expect(await runnerByToken('not-a-runner-token')).toBeNull();
        expect(await runnerByToken('atrn_unknown')).toBeNull();
    });
});

describe('listRunners', () => {
    it("lists a runner's live jobs with ISO times", async () => {
        const { user } = await createTestUser();
        await insertProject('p1');
        await testDb.insertInto('runners').values({ id: 'rn', user_id: user.id, name: 'laptop', token_hash: 'h' }).execute();
        await testDb
            .insertInto('runner_jobs')
            .values([
                { id: 'j1', runner_id: 'rn', type: 'command.run', status: 'running', payload_redacted: '{}', started_at: new Date().toISOString() },
                { id: 'j2', runner_id: 'rn', type: 'command.run', status: 'queued', payload_redacted: '{}' },
                { id: 'j3', runner_id: 'rn', type: 'command.run', status: 'done', payload_redacted: '{}' },
            ] as never)
            .execute();
        const [r] = await listRunners({ userId: user.id });
        expect(r!.live_jobs.map((j) => j.id).sort()).toEqual(['j1', 'j2']);
        const j1 = r!.live_jobs.find((j) => j.id === 'j1')!;
        expect(j1.started_at).toMatch(/T.*Z$/);
        expect(r!.live_jobs.find((j) => j.id === 'j2')!.started_at).toBeNull();
        expect(r!.created_at).toMatch(/T.*Z$/);
        expect(r!.last_seen_at).toBeNull();
        expect(await listRunners({ userId: 'nobody' })).toEqual([]);
    });

    it('normalizes stored capabilities: an older runner row reads with the Wave 11 fields filled', async () => {
        const { user } = await createTestUser();
        await testDb
            .insertInto('runners')
            .values({ id: 'rn', user_id: user.id, name: 'laptop', token_hash: 'h', capabilities: JSON.stringify({ claude: true, logged_in: { gh: true } }) })
            .execute();
        await testDb.insertInto('runners').values({ id: 'rn2', user_id: user.id, name: 'new', token_hash: 'h2' }).execute();
        const rows = await listRunners({ userId: user.id });
        expect(rows.find((r) => r.id === 'rn')!.capabilities).toMatchObject({ claude: true, tools: {}, env_keys: [], arch: '', logged_in: { gh: true, claude: null } });
        expect(rows.find((r) => r.id === 'rn2')!.capabilities).toBeNull();
    });
});

describe('getRunnerDetail', () => {
    it('unknown runner 404; a viewer with no projects and no id gets no checkouts and no runs', async () => {
        await expect(getRunnerDetail('nope', null)).rejects.toMatchObject({ status: 404 });
        const { user } = await createTestUser();
        await insertProject('p1');
        await testDb.insertInto('runners').values({ id: 'rn', user_id: user.id, name: 'laptop', token_hash: 'h' }).execute();
        await testDb.insertInto('runner_checkouts').values({ runner_id: 'rn', repo_id: 'p1', path: '/w', clone_status: 'ready' } as never).execute();
        await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'Dev', input_kind: 'item' }).execute();
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'r1', workflow_id: 'wf', item_id: null, project_id: 'p1', status: 'completed', graph_snapshot: '{"nodes":[],"edges":[]}', runner_id: 'rn' } as never)
            .execute();
        expect(await getRunnerDetail('rn', [])).toMatchObject({ checkouts: [], recent_runs: [] });
        const all = await getRunnerDetail('rn', null);
        expect(all.checkouts).toHaveLength(1);
        expect(all.recent_runs.map((r) => r.id)).toEqual(['r1']);
    });
});

describe('revokeRunner', () => {
    it('is false for an unknown or already revoked runner', async () => {
        const { user } = await createTestUser();
        await testDb.insertInto('runners').values({ id: 'rn', user_id: user.id, name: 'laptop', token_hash: 'h' }).execute();
        expect(await revokeRunner('rn', user.id, null)).toBe(true);
        expect(await revokeRunner('rn', user.id, null)).toBe(false);
        expect(await revokeRunner('nope', user.id, null)).toBe(false);
        const [r] = await listRunners();
        expect(r!.revoked_at).toMatch(/T.*Z$/);
    });
});
