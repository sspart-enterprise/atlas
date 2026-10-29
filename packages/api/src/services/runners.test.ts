// Spec §7.2 runner registration and listing, at the service level: expiry,
// token lookup, live jobs and revoke edges (routes/runners.test.ts covers HTTP).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import {
    DEVICE_CODE_TTL_MS,
    approveDeviceCode,
    connectRequest,
    createDeviceCode,
    listRunners,
    pollDeviceCode,
    resetDeviceCodes,
    revokeRunner,
    runnerByToken,
} from './runners.js';

beforeEach(async () => {
    await truncateAll();
    resetDeviceCodes();
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
    await closeTestDb();
});

describe('device codes', () => {
    it('expire after the TTL and are swept', () => {
        const code = createDeviceCode({ name: 'laptop' });
        expect(connectRequest(code.user_code)).toEqual({ user_code: code.user_code, name: 'laptop', hostname: null, os: null });
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + DEVICE_CODE_TTL_MS + 1);
        expect(connectRequest(code.user_code)).toBeNull();
        expect(pollDeviceCode(code.device_code)).toEqual({ status: 'expired' });
    });

    it('a denied code answers denied once, then is gone', async () => {
        const code = createDeviceCode({ name: 'laptop', hostname: 'box', os: 'linux' });
        const { user } = await createTestUser();
        expect(await approveDeviceCode(code.user_code, user.id, false, null)).toBeNull();
        expect(connectRequest(code.user_code)).toBeNull();
        expect(await approveDeviceCode(code.user_code, user.id, true, null)).toBeNull();
        expect(pollDeviceCode(code.device_code)).toEqual({ status: 'denied' });
        expect(pollDeviceCode(code.device_code)).toEqual({ status: 'expired' });
    });

    it('a short or odd code is normalised and unknown', () => {
        expect(connectRequest('ab-c')).toBeNull();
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
