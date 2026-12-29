// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent } from '../../tests/_items.js';
import { buildTestApp, ensureTestSession } from '../../tests/_auth.js';
import { adminRunAs, runnerBearer, scimBearer } from '../../tests/_bearers.js';

// Admin → Audit → Log streaming routes (ADR 0045); the service is in services/log-sinks.test.ts.

const SECRET = 'a-webhook-secret-of-24ch';
let app: App;

beforeAll(async () => {
    app = await buildTestApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

const ROUTES: Array<[string, string, unknown?]> = [
    ['GET', '/api/admin/log-sinks'],
    ['POST', '/api/admin/log-sinks', { kind: 'syslog', name: 's', host: 'logs.corp' }],
    ['PATCH', '/api/admin/log-sinks/x', { name: 'n' }],
    ['DELETE', '/api/admin/log-sinks/x'],
    ['POST', '/api/admin/log-sinks/x/test'],
    ['GET', '/api/admin/log-sinks/x/dead-letters'],
    ['POST', '/api/admin/log-sinks/x/dead-letters', { action: 'retry' }],
];
const call = (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: method as 'GET', url, ...(payload ? { payload: payload as object } : {}), headers });

describe('log-sink routes', () => {
    it('a member, a SCIM token and a runner token are refused on all 7 routes', async () => {
        const member = { cookie: await ensureTestSession('member') };
        for (const headers of [member, await scimBearer(), await runnerBearer()]) {
            for (const [m, u, p] of ROUTES) expect((await call(m, u, p, headers)).statusCode, `${m} ${u}`).toBe(403);
        }
        expect(await testDb.selectFrom('log_sinks').select('id').execute()).toEqual([]);
    });

    it("M4/M6: an org admin's run token is refused on all 7 routes, GETs included", async () => {
        await insertAgent({ id: 'agent-x' });
        const headers = await adminRunAs('agent-x');
        for (const [m, u, p] of ROUTES) {
            const res = await call(m, u, p, headers);
            expect(res.statusCode, `${m} ${u}`).toBe(403);
            expect(res.json().error).toBe('A run token cannot read or change log sinks');
        }
    });

    it('a session org admin creates, lists, edits, tests, reads dead letters and deletes', async () => {
        const created = await call('POST', '/api/admin/log-sinks', { kind: 'webhook', name: 'siem', url: 'https://siem.corp/in', secret: SECRET });
        expect(created.statusCode).toBe(201);
        expect(created.body).not.toContain(SECRET);
        const id = created.json().id as string;
        const list = await call('GET', '/api/admin/log-sinks');
        expect(list.statusCode).toBe(200);
        expect(list.json()[0]).toMatchObject({ id, pending: 1, dead: 0, secret_set: true }); // its own create row is queued
        expect((await call('PATCH', `/api/admin/log-sinks/${id}`, { name: 'renamed' })).json().name).toBe('renamed');
        expect((await call('GET', `/api/admin/log-sinks/${id}/dead-letters`)).json()).toEqual([]);
        expect((await call('GET', `/api/admin/log-sinks/${id}/dead-letters?after=1`)).json()).toEqual([]);
        expect((await call('POST', `/api/admin/log-sinks/${id}/dead-letters`, { action: 'discard' })).json()).toEqual({ count: 0 });
        // siem.corp does not resolve: the test send reports the failure.
        const test = await call('POST', `/api/admin/log-sinks/${id}/test`);
        expect(test.statusCode).toBe(200);
        expect(test.json().ok).toBe(false);
        expect((await call('DELETE', `/api/admin/log-sinks/${id}`)).statusCode).toBe(204);
    });

    it('PATCH an unknown id is 404; a bad body or dead-letter action is 400', async () => {
        expect((await call('PATCH', '/api/admin/log-sinks/nope', { name: 'x' })).statusCode).toBe(404);
        expect((await call('POST', '/api/admin/log-sinks/nope/dead-letters', { action: 'drop' })).statusCode).toBe(400);
        for (const after of ['abc', '-1', '1.5', '1'.repeat(19), '']) {
            expect((await call('GET', `/api/admin/log-sinks/nope/dead-letters?after=${after}`)).statusCode, after).toBe(400);
        }
        expect((await call('GET', '/api/admin/log-sinks/nope/dead-letters?after=12')).statusCode).toBe(404);
        expect((await call('PATCH', '/api/admin/log-sinks/nope', { kind: 'syslog' })).statusCode).toBe(400);
        expect((await call('POST', '/api/admin/log-sinks', { kind: 'webhook', name: 'x', url: 'http://siem.corp/in', secret: SECRET })).statusCode).toBe(400);
    });
});
