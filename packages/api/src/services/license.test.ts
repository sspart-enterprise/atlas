import { generateKeyPairSync } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as LicenseKeyModule from './license-key.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createPeer, type Peer } from '../../tests/_peer.js';
import { Kysely } from 'kysely';
import type { DB } from '../db/types.js';
import { replicaTimings, startReplica, stopReplica } from './replica.js';
import { startBus, stopBus } from './replica-bus.js';
import {
    TEST_LICENSE_PUBLIC_KEY_PEM,
    daysFrom,
    signLicense,
    testLicense,
    testLicensePayload,
} from '../../tests/_license.js';
import {
    LicenseError,
    assertLicenseWritable,
    checkInIfDue,
    getLicenseStatus,
    hasFeature,
    initLicense,
    installLicense,
    isLicenseWritable,
    licenseState,
    loadLicense,
    registerLicenseBus,
    reloadLicenseEverywhere,
    seatAvailable,
    verifyLicenseToken,
} from './license.js';

vi.mock('./license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

const log = { warn: vi.fn() };

beforeEach(async () => {
    await truncateAll();
    await loadLicense();
    delete process.env['ATLAS_LICENSE'];
    delete process.env['ATLAS_LICENSE_PORTAL_URL'];
});
afterEach(() => {
    vi.unstubAllGlobals();
});
afterAll(async () => {
    await closeTestDb();
});

async function addUsers(n: number) {
    for (let i = 0; i < n; i++) {
        await testDb
            .insertInto('users')
            .values({ id: `u${i}`, email: `u${i}@x.test`, display_name: `U${i}`, org_role: 'member' })
            .execute();
    }
}

async function storedLicense() {
    return (await testDb.selectFrom('org_settings').select(['license', 'license_status', 'install_id']).executeTakeFirstOrThrow());
}

describe('verifyLicenseToken', () => {
    it('accepts a token signed by the portal key', () => {
        const p = verifyLicenseToken(testLicense({ seats: 7 }), TEST_LICENSE_PUBLIC_KEY_PEM, null);
        expect(p.seats).toBe(7);
    });

    it('rejects a tampered payload', () => {
        const [, sig] = testLicense({ seats: 5 }).split('.');
        const forged = Buffer.from(JSON.stringify(testLicensePayload({ seats: 5000 }))).toString('base64url');
        expect(() => verifyLicenseToken(`${forged}.${sig}`, TEST_LICENSE_PUBLIC_KEY_PEM, null)).toThrow(LicenseError);
    });

    it('rejects a token signed by another key', () => {
        const other = generateKeyPairSync('ed25519').privateKey;
        expect(() => verifyLicenseToken(signLicense(testLicensePayload(), other), TEST_LICENSE_PUBLIC_KEY_PEM, null)).toThrow(
            /signature/,
        );
    });

    it('rejects garbage and a malformed payload', () => {
        expect(() => verifyLicenseToken('not-a-token', TEST_LICENSE_PUBLIC_KEY_PEM, null)).toThrow(LicenseError);
        expect(() => verifyLicenseToken('a.b', TEST_LICENSE_PUBLIC_KEY_PEM, null)).toThrow(LicenseError);
        expect(() => verifyLicenseToken(signLicense({ seats: 'many' }), TEST_LICENSE_PUBLIC_KEY_PEM, null)).toThrow(/malformed/);
    });

    it('rejects a licence bound to another install', () => {
        const token = testLicense({ install_id: 'install-a' });
        expect(verifyLicenseToken(token, TEST_LICENSE_PUBLIC_KEY_PEM, 'install-a').license_id).toBe('lic-test');
        expect(() => verifyLicenseToken(token, TEST_LICENSE_PUBLIC_KEY_PEM, 'install-b')).toThrow(/another install/);
    });

    it('the compiled development key does not verify a test-key licence', async () => {
        const { LICENSE_PUBLIC_KEY_PEM } = await vi.importActual<typeof LicenseKeyModule>('./license-key.js');
        expect(() => verifyLicenseToken(testLicense(), LICENSE_PUBLIC_KEY_PEM, null)).toThrow(/signature/);
    });
});

describe('licenseState with an injected clock', () => {
    const expires = new Date('2027-01-31T00:00:00.000Z');
    const p = testLicensePayload({ expires_at: expires.toISOString() });

    it.each([
        [-31, 'valid'],
        [-30, 'expiring'],
        [-1, 'expiring'],
        [0, 'grace'],
        [13, 'grace'],
        [14, 'read_only'],
    ])('%i days from expiry → %s', (days, state) => {
        expect(licenseState(p, daysFrom(expires, days))).toBe(state);
    });

    it('no licence → unlicensed', () => {
        expect(licenseState(null, new Date())).toBe('unlicensed');
    });
});

describe('cache, install and guards', () => {
    it('installLicense stores the token and audits without it', async () => {
        const token = testLicense({ seats: 3 });
        await installLicense(token, { user_id: null, ip: null }, 'upload');
        await loadLicense();
        expect((await storedLicense()).license).toBe(token);
        const audit = await testDb.selectFrom('audit_log').selectAll().execute();
        expect(audit).toHaveLength(1);
        expect(audit[0]?.action).toBe('license.update');
        expect(JSON.stringify(audit[0])).not.toContain(token.split('.')[1]);
        expect(JSON.stringify(audit[0])).not.toContain(token.split('.')[0]);
    });

    it('installLicense refuses an invalid token and keeps the old one', async () => {
        const good = testLicense();
        await installLicense(good, { user_id: null, ip: null }, 'upload');
        await expect(installLicense('x.y', { user_id: null, ip: null }, 'upload')).rejects.toThrow(/not valid/);
        expect((await storedLicense()).license).toBe(good);
    });

    it('a stored token that no longer verifies loads as invalid with one seat', async () => {
        await testDb.updateTable('org_settings').set({ license: 'tampered.token' }).execute();
        await loadLicense();
        await addUsers(1);
        expect(await seatAvailable()).toBe(false);
    });

    it('seats: unlicensed allows only the first user; a licence allows `seats` active users', async () => {
        expect(await seatAvailable()).toBe(true);
        await addUsers(1);
        expect(await seatAvailable()).toBe(false);
        await installLicense(testLicense({ seats: 3 }), { user_id: null, ip: null }, 'upload');
        await loadLicense();
        await testDb.insertInto('users').values({ id: 'v1', email: 'v1@x.test', display_name: 'V', org_role: 'member' }).execute();
        expect(await seatAvailable()).toBe(true);
        await testDb.insertInto('users').values({ id: 'v2', email: 'v2@x.test', display_name: 'V', org_role: 'member' }).execute();
        expect(await seatAvailable()).toBe(false);
        await testDb.updateTable('users').set({ status: 'deactivated' }).where('id', '=', 'v2').execute();
        expect(await seatAvailable()).toBe(true);
    });

    it('read-only only after the grace period; unlicensed stays writable', async () => {
        expect(isLicenseWritable()).toBe(true);
        const expires = new Date('2027-01-31T00:00:00.000Z');
        await installLicense(
            testLicense({ issued_at: '2026-01-01T00:00:00.000Z', expires_at: expires.toISOString() }),
            { user_id: null, ip: null },
            'upload',
        );
        await loadLicense();
        expect(isLicenseWritable(daysFrom(expires, 13))).toBe(true);
        expect(isLicenseWritable(daysFrom(expires, 14))).toBe(false);
        expect(() => assertLicenseWritable(daysFrom(expires, 14))).toThrow(/read-only/);
    });

    it('hasFeature reads the licence features', async () => {
        expect(hasFeature('sso')).toBe(false);
        await installLicense(testLicense({ features: ['sso'] }), { user_id: null, ip: null }, 'upload');
        await loadLicense();
        expect(hasFeature('sso')).toBe(true);
        expect(hasFeature('runners')).toBe(false);
    });

    it('initLicense generates the install id once and seeds ATLAS_LICENSE only when newer', async () => {
        const older = testLicense({ license_id: 'old', issued_at: '2026-01-01T00:00:00.000Z' });
        process.env['ATLAS_LICENSE'] = older;
        await initLicense(log);
        const first = await storedLicense();
        expect(first.install_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(first.license).toBe(older);

        const newer = testLicense({ license_id: 'new', issued_at: '2026-06-01T00:00:00.000Z' });
        await installLicense(newer, { user_id: null, ip: null }, 'upload');
        await loadLicense();
        await initLicense(log);
        const second = await storedLicense();
        expect(second.install_id).toBe(first.install_id);
        expect(second.license).toBe(newer);
    });

    it('initLicense logs and ignores an invalid ATLAS_LICENSE', async () => {
        process.env['ATLAS_LICENSE'] = 'junk';
        log.warn.mockClear();
        await initLicense(log);
        expect((await storedLicense()).license).toBeNull();
        expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/ATLAS_LICENSE/));
    });
});

describe('check-in', () => {
    const PORTAL = 'https://portal.example.test';

    async function install(over: Parameters<typeof testLicense>[0] = {}) {
        await initLicense(log);
        await installLicense(testLicense(over), { user_id: null, ip: null }, 'upload');
        await loadLicense();
    }

    it('posts usage and stores the licence the portal returns', async () => {
        await install({ seats: 2 });
        process.env['ATLAS_LICENSE_PORTAL_URL'] = `${PORTAL}/`;
        const renewed = testLicense({ seats: 20, issued_at: new Date().toISOString() });
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ license: renewed }), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);

        expect(await checkInIfDue()).toBe('ok');
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`${PORTAL}/v1/check-in`);
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual(['active_users', 'install_id', 'license_id', 'runners_online_peak', 'version']);
        expect(body['runners_online_peak']).toBe(0);
        expect((await storedLicense()).license).toBe(renewed);
        const status = JSON.parse((await storedLicense()).license_status ?? '{}') as Record<string, unknown>;
        expect(status['last_check_in_error']).toBeNull();
        expect(status['last_check_in_at']).toEqual(expect.any(String));

        expect(await checkInIfDue()).toBe('skipped');
        expect(await checkInIfDue(daysFrom(new Date(), 1.01))).toBe('ok');
    });

    it('an unreachable portal never blocks and keeps the current licence', async () => {
        await install();
        const before = (await storedLicense()).license;
        process.env['ATLAS_LICENSE_PORTAL_URL'] = PORTAL;
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
        expect(await checkInIfDue()).toBe('failed');
        expect((await storedLicense()).license).toBe(before);
        const status = JSON.parse((await storedLicense()).license_status ?? '{}') as Record<string, unknown>;
        expect(status['last_check_in_error']).toMatch(/ECONNREFUSED/);
        expect(isLicenseWritable()).toBe(true);
    });

    it('a portal reply with a bad licence is a failure, not an install', async () => {
        await install();
        const before = (await storedLicense()).license;
        process.env['ATLAS_LICENSE_PORTAL_URL'] = PORTAL;
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ license: 'x.y' }), { status: 200 })));
        expect(await checkInIfDue()).toBe('failed');
        expect((await storedLicense()).license).toBe(before);
    });

    it('a portal error status, or a reply without a licence, is a failure; a garbled status record reads as empty', async () => {
        await install();
        process.env['ATLAS_LICENSE_PORTAL_URL'] = PORTAL;
        await testDb.updateTable('org_settings').set({ license_status: '{garbled' }).execute();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 503 })));
        expect(await checkInIfDue()).toBe('failed');
        let status = JSON.parse((await storedLicense()).license_status ?? '{}') as Record<string, unknown>;
        expect(status['last_check_in_error']).toBe('portal answered 503');
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 200 })));
        expect(await checkInIfDue(daysFrom(new Date(), 1.01))).toBe('failed');
        status = JSON.parse((await storedLicense()).license_status ?? '{}') as Record<string, unknown>;
        expect(status['last_check_in_error']).toBe('portal answered without a license');
    });

    it('a public key that cannot be parsed verifies nothing', () => {
        expect(() => verifyLicenseToken(testLicense(), 'not a pem', null)).toThrow('signature does not match');
    });

    it('offline licences, no portal URL and no licence skip check-in', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        process.env['ATLAS_LICENSE_PORTAL_URL'] = PORTAL;
        expect(await checkInIfDue()).toBe('skipped');
        await install({ mode: 'offline' });
        expect(await checkInIfDue()).toBe('skipped');
        delete process.env['ATLAS_LICENSE_PORTAL_URL'];
        await install({ mode: 'online', license_id: 'online' });
        expect(await checkInIfDue()).toBe('skipped');
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('concurrent reloads', () => {
    it('a slow earlier reload does not overwrite a later one', async () => {
        await testDb.updateTable('org_settings').set({ license: testLicense({ seats: 3 }) }).where('id', '=', 1).execute();
        // The first reload reads now (seats 3) but finishes last.
        let release: () => void = () => undefined;
        const held = new Promise<void>((r) => {
            release = r;
        });
        // `db` is a lazy proxy, so the spy goes on the class.
        const real = Kysely.prototype.selectFrom;
        const wrap = (b: object): object =>
            new Proxy(b, {
                get(t, p) {
                    const v = Reflect.get(t, p) as unknown;
                    if (typeof v !== 'function') return v;
                    return (...args: unknown[]) => {
                        const r = (v as (...a: unknown[]) => unknown).apply(t, args);
                        if (p === 'executeTakeFirstOrThrow') return (r as Promise<unknown>).then(async (row) => (await held, row));
                        return r && typeof r === 'object' ? wrap(r) : r;
                    };
                },
            });
        vi.spyOn(Kysely.prototype, 'selectFrom').mockImplementationOnce(function (this: Kysely<DB>, ...args: unknown[]) {
            return wrap((real as (...a: unknown[]) => object).apply(this, args));
        } as typeof real);
        const slow = loadLicense();
        await new Promise((r) => setTimeout(r, 50));
        await testDb.updateTable('org_settings').set({ license: testLicense({ seats: 9 }) }).where('id', '=', 1).execute();
        await loadLicense();
        release();
        await slow;
        expect((await getLicenseStatus(true)).detail?.seats).toBe(9);
        vi.restoreAllMocks();
    });
});

describe('across replicas', () => {
    let peer: Peer;
    async function until(fn: () => Promise<boolean> | boolean, timeoutMs = 5_000): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        while (!(await fn())) {
            if (Date.now() > deadline) throw new Error('timed out');
            await new Promise((r) => setTimeout(r, 20));
        }
    }
    beforeAll(async () => {
        replicaTimings.beatMs = 3_600_000;
        registerLicenseBus();
        await startBus();
    });
    beforeEach(async () => {
        await startReplica({ onFenced: () => undefined });
        peer = await createPeer();
    });
    afterEach(async () => {
        await peer.close();
    });
    afterAll(async () => {
        await stopBus();
        await stopReplica();
    });

    it('f) a licence installed on another replica is picked up', async () => {
        await testDb.updateTable('org_settings').set({ license: testLicense() }).where('id', '=', 1).execute();
        await peer.broadcast({ t: 'license' });
        await until(async () => (await getLicenseStatus(true)).detail?.state === 'valid');
    });

    it('reloadLicenseEverywhere reloads here and tells the other replicas', async () => {
        await testDb.updateTable('org_settings').set({ license: testLicense() }).where('id', '=', 1).execute();
        await reloadLicenseEverywhere();
        expect((await getLicenseStatus(true)).detail?.state).toBe('valid');
        await until(() => peer.received.some((m) => m.t === 'license'));
    });
});
