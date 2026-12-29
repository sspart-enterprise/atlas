// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { TEST_ORIGIN } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { hashPassword } from '../services/passwords.js';
import { createUser } from '../services/users.js';

// Behind the customer's ingress req.ip is the load balancer unless
// ATLAS_TRUST_PROXY says how far to trust X-Forwarded-For.

const prev = process.env['ATLAS_TRUST_PROXY'];
beforeEach(async () => {
    await truncateAll();
    await createUser({ email: 'a@example.com', display_name: 'A', org_role: 'admin', password_hash: await hashPassword('correct horse battery') });
});
afterEach(() => {
    if (prev === undefined) delete process.env['ATLAS_TRUST_PROXY'];
    else process.env['ATLAS_TRUST_PROXY'] = prev;
});
afterAll(async () => {
    await closeTestDb();
});

async function auditIpWith(trust: string | undefined): Promise<string | null> {
    if (trust === undefined) delete process.env['ATLAS_TRUST_PROXY'];
    else process.env['ATLAS_TRUST_PROXY'] = trust;
    const app = await buildApp({ logger: false });
    await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: TEST_ORIGIN, 'x-forwarded-for': '203.0.113.7' },
        payload: { email: 'a@example.com', password: 'correct horse battery' },
    });
    await app.close();
    const row = await testDb.selectFrom('audit_log').select('ip').orderBy('id', 'desc').executeTakeFirstOrThrow();
    return row.ip;
}

describe('ATLAS_TRUST_PROXY', () => {
    it('ignores X-Forwarded-For by default', async () => {
        expect(await auditIpWith(undefined)).toBe('127.0.0.1');
    });

    it('takes the client address from X-Forwarded-For when set', async () => {
        expect(await auditIpWith('true')).toBe('203.0.113.7');
        // The proxy's own address(es): only a hop from a listed proxy is believed.
        expect(await auditIpWith('127.0.0.1')).toBe('203.0.113.7');
        expect(await auditIpWith('10.9.9.9')).toBe('127.0.0.1');
    });
});

describe('resolveTrustProxy', () => {
    it('maps the env value onto Express trust proxy', async () => {
        const { resolveTrustProxy } = await import('../server.js');
        expect(resolveTrustProxy(undefined)).toBe(false);
        expect(resolveTrustProxy('false')).toBe(false);
        expect(resolveTrustProxy('true')).toBe(true);
        expect(resolveTrustProxy(' 10.0.0.0/8 ')).toEqual(['10.0.0.0/8']);
        expect(resolveTrustProxy('10.0.0.1, 10.0.0.2')).toEqual(['10.0.0.1', '10.0.0.2']);
    });
});
