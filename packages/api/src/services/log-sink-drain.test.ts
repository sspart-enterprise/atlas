// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ExternalNotifications from './external-notifications.js';

// The outward send of a turned-off notice is checked here, not performed.
vi.mock('./external-notifications.js', async (orig) => ({
    ...(await orig<typeof ExternalNotifications>()),
    sendExternalForEach: vi.fn(async () => undefined),
}));

import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { TEST_USER_ID, ensureTestSession } from '../../tests/_auth.js';
import { makeTlsPair, startFakeSyslog, startFakeWebhook, type FakeWebhook, type TlsPair } from '../../tests/_log-receivers.js';
import { setAppLog } from './app-log.js';
import { writeAudit } from './audit.js';
import { withAdvisoryLock } from './cluster-lock.js';
import { encrypt } from './crypto.js';
import { sendExternalForEach } from './external-notifications.js';
import { backoffMs, drainAllSinks, drainSink, sendTestEvent, startLogSinkDrain, stopLogSinkDrain } from './log-sink-drain.js';
import { OUTBOX_CAP, actOnDeadLetters, listDeadLetters, listLogSinks } from './log-sinks.js';
import { notificationsService } from './notifications.js';

const SECRET = 'a-webhook-secret-of-24ch';
let tls: TlsPair;
const open: Array<{ close(): Promise<void> }> = [];
const log = { warn: vi.fn(), error: vi.fn() };

async function webhookFake(respond?: Parameters<typeof startFakeWebhook>[0]['respond']): Promise<FakeWebhook> {
    const f = await startFakeWebhook({ secret: SECRET, tls, ...(respond ? { respond } : {}) });
    open.push(f);
    return f;
}
const webhookSink = (id: string, f: FakeWebhook, created_at = '2026-01-01T00:00:00Z') =>
    testDb
        .insertInto('log_sinks')
        .values({ id, name: id, kind: 'webhook', url: f.url, secret_enc: encrypt(SECRET), ca_pem: tls.cert, enabled: true, created_at } as never)
        .execute();
const audits = (n: number) => sql`INSERT INTO audit_log (action, detail) SELECT 'repo.add', jsonb_build_object('n', g) FROM generate_series(1, ${n}) g`.execute(testDb);
const live = (sink: string) =>
    testDb.selectFrom('log_sink_outbox').selectAll().where('sink_id', '=', sink).where('dead_at', 'is', null).orderBy('audit_id').execute();
const makeDue = (sink: string) => testDb.updateTable('log_sink_outbox').set({ next_attempt_at: sql<string>`now()` }).where('sink_id', '=', sink).execute();
const ids = (f: FakeWebhook) => f.deliveries.map((d) => d.events.map((e) => Number(e['id'])));

beforeAll(() => {
    tls = makeTlsPair();
    setAppLog(log as never);
});
beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
    log.warn.mockClear();
    log.error.mockClear();
    vi.mocked(sendExternalForEach).mockClear();
});
afterEach(async () => {
    OUTBOX_CAP.max = 1_000_000;
    vi.restoreAllMocks();
    await Promise.all(open.splice(0).map((f) => f.close()));
});
afterAll(async () => {
    await closeTestDb();
});

describe('drainSink', () => {
    it('a) 250 rows go as 100/100/50 in ascending id order; the outbox empties and health is ok', async () => {
        const f = await webhookFake();
        await webhookSink('s1', f);
        await audits(250);
        await drainSink('s1');
        expect(ids(f).map((b) => b.length)).toEqual([100, 100, 50]);
        const flat = ids(f).flat();
        expect(flat).toEqual([...flat].sort((a, b) => a - b));
        expect(new Set(flat).size).toBe(250);
        expect(await live('s1')).toEqual([]);
        expect((await listLogSinks())[0]?.health).toBe('ok');
    });

    it('b/e) a 503 backs off 5 s and marks the sink failing; the resend carries the same bytes', async () => {
        const f = await webhookFake((n) => (n === 0 ? 503 : 200));
        await webhookSink('s1', f);
        await audits(5);
        await drainSink('s1');
        const rows = await live('s1');
        expect(rows.map((r) => r.attempts)).toEqual([1, 1, 1, 1, 1]);
        expect(rows[0]?.last_error).toMatch(/^HTTP 503/);
        const wait = await sql<{ s: number }>`SELECT extract(epoch FROM next_attempt_at - now())::float AS s FROM log_sink_outbox WHERE sink_id = 's1' LIMIT 1`.execute(testDb);
        expect(wait.rows[0]?.s).toBeGreaterThan(3);
        expect(wait.rows[0]?.s).toBeLessThanOrEqual(5);
        expect((await listLogSinks())[0]).toMatchObject({ health: 'failing', last_error: 'HTTP 503' });
        // Not due yet: nothing is sent.
        await drainSink('s1');
        expect(f.deliveries).toHaveLength(1);
        await makeDue('s1');
        await drainSink('s1');
        expect(f.deliveries).toHaveLength(2);
        expect(JSON.stringify(f.deliveries[1]?.events)).toBe(JSON.stringify(f.deliveries[0]?.events));
        expect(await live('s1')).toEqual([]);
        expect((await listLogSinks())[0]?.health).toBe('ok');
    });

    it('c) backoff doubles from 5 s and caps at 1 h', () => {
        expect([1, 2, 3, 11, 12, 40].map(backoffMs)).toEqual([5000, 10000, 20000, 3600000, 3600000, 3600000]);
    });

    it('d) a poison event is found one at a time and dead-lettered after 5 rejections; the rest go in order', async () => {
        const f: FakeWebhook = await webhookFake((n) => (f.deliveries[n]?.events.some((e) => e['id'] === '3') ? 422 : 200));
        await webhookSink('s1', f);
        await audits(5);
        for (let i = 0; i < 10 && (await live('s1')).length > 0; i++) {
            await makeDue('s1');
            await drainSink('s1');
        }
        const ok = f.deliveries.filter((d) => !d.events.some((e) => e['id'] === '3')).flatMap((d) => d.events.map((e) => e['id']));
        expect(ok).toEqual(['1', '2', '4', '5']);
        expect(await listDeadLetters('s1')).toEqual([
            expect.objectContaining({ audit_id: '3', action: 'repo.add', attempts: 5, last_error: expect.stringMatching(/^HTTP 422/) }),
        ]);
        await ensureTestSession('admin');
        expect(await actOnDeadLetters('s1', 'retry', { user_id: TEST_USER_ID.admin, ip: null })).toEqual({ count: 1 });
        const back = await testDb.selectFrom('log_sink_outbox').select(['audit_id', 'rejections', 'dead_at']).where('sink_id', '=', 's1').where('audit_id', '=', '3').execute();
        expect(back).toEqual([{ audit_id: '3', rejections: 0, dead_at: null }]);
    });

    it('f/M2) at the cap the sink turns off once, audited as the system, and the org admins are told', async () => {
        OUTBOX_CAP.max = 3;
        const f = await webhookFake(() => 503);
        await webhookSink('s1', f);
        await audits(2);
        await drainSink('s1');
        // 2 rows, cap 3: still on.
        expect((await testDb.selectFrom('log_sinks').select('enabled').executeTakeFirstOrThrow()).enabled).toBe(true);
        await audits(1);
        await makeDue('s1');
        await drainSink('s1');
        const sink = await testDb.selectFrom('log_sinks').select(['enabled', 'last_error']).executeTakeFirstOrThrow();
        expect(sink.enabled).toBe(false);
        expect(sink.last_error).toMatch(/^Turned off/);
        const offRows = await testDb.selectFrom('audit_log').select(['user_id', 'detail']).where('action', '=', 'log_sink.update').orderBy('id').execute();
        expect(offRows).toEqual([{ user_id: null, detail: { enabled: false, reason: 'outbox_full' } }]);
        const notes = await testDb.selectFrom('notifications').select(['user_id', 'event_type', 'link_url', 'kind', 'external_event_key']).execute();
        expect(notes).toEqual([{ user_id: TEST_USER_ID.admin, event_type: 'log_sink.disabled', link_url: '/admin/audit', kind: 'system', external_event_key: 'log_sink.disabled' }]);
        expect(sendExternalForEach).toHaveBeenCalledWith([expect.objectContaining({ event_type: 'log_sink.disabled' })], 'log_sink.disabled');
        const before = (await testDb.selectFrom('log_sink_outbox').select('audit_id').execute()).length;
        await writeAudit({ user_id: null, action: 'team.create' });
        expect((await testDb.selectFrom('log_sink_outbox').select('audit_id').execute()).length).toBe(before);
        await makeDue('s1');
        await drainSink('s1');
        expect(await testDb.selectFrom('notifications').select('id').execute()).toHaveLength(1);
    });

    it('M5: a failing notification create is retried, then logged as an error; a failed outward send only warns', async () => {
        OUTBOX_CAP.max = 1;
        const f = await webhookFake(() => 503);
        const real = notificationsService.create.bind(notificationsService);
        const create = vi.spyOn(notificationsService, 'create');
        create.mockRejectedValueOnce(new Error('db down')).mockRejectedValueOnce(new Error('db down')).mockImplementation(real);
        vi.mocked(sendExternalForEach).mockRejectedValueOnce(new Error('smtp down'));
        await webhookSink('s1', f);
        await audits(1);
        await drainSink('s1');
        expect(create).toHaveBeenCalledTimes(3);
        expect(await testDb.selectFrom('notifications').select('id').execute()).toHaveLength(1);
        expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ sink_id: 's1' }), expect.stringMatching(/outward notice/));
        expect(log.error).not.toHaveBeenCalled();

        await testDb.deleteFrom('log_sinks').execute();
        create.mockReset().mockRejectedValue(new Error('db down'));
        await webhookSink('s2', f);
        await audits(1);
        await drainSink('s2');
        expect(create).toHaveBeenCalledTimes(3);
        expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ sink_id: 's2' }), expect.stringMatching(/could not be notified/));
    }, 20_000);

    it('h) a sink deleted mid-batch: the drain resolves and leaves nothing', async () => {
        const f = await webhookFake(() => 'hang');
        await webhookSink('s1', f);
        await audits(3);
        const draining = drainSink('s1');
        await expect.poll(() => f.requests).toBe(1);
        await testDb.deleteFrom('log_sinks').where('id', '=', 's1').execute();
        open.length = 0;
        f.release();
        await draining;
        expect(await testDb.selectFrom('log_sink_outbox').select('audit_id').execute()).toEqual([]);
        expect(await testDb.selectFrom('log_sinks').select('id').execute()).toEqual([]);
        await f.close();
    });

    it('i) a syslog sink drains through sendSyslog in order', async () => {
        const s = await startFakeSyslog({ tls });
        open.push(s);
        await testDb
            .insertInto('log_sinks')
            .values({ id: 'sy', name: 'sy', kind: 'syslog', host: '127.0.0.1', port: s.port, ca_pem: tls.cert, enabled: true } as never)
            .execute();
        await audits(3);
        await drainSink('sy');
        await expect.poll(() => s.frames.length).toBe(3);
        expect(s.frames.map((m) => (JSON.parse(m.slice(m.indexOf('] ') + 2)) as { id: string }).id)).toEqual(['1', '2', '3']);
        expect(await live('sy')).toEqual([]);
    });

    it('an enabled sink with an empty outbox sends nothing', async () => {
        const f = await webhookFake();
        await webhookSink('s1', f);
        await drainSink('s1');
        expect(f.requests).toBe(0);
    });

    it('an off or missing sink drains nothing', async () => {
        const f = await webhookFake();
        await webhookSink('s1', f);
        await audits(1);
        await testDb.updateTable('log_sinks').set({ enabled: false }).execute();
        await drainSink('s1');
        await drainSink('nope');
        expect(f.requests).toBe(0);
    });
});

describe('drainAllSinks', () => {
    it('drains every enabled sink with a due head, oldest first', async () => {
        const a = await webhookFake();
        const b = await webhookFake();
        await webhookSink('a', a, '2026-01-01T00:00:00Z');
        await webhookSink('b', b, '2026-01-02T00:00:00Z');
        await audits(2);
        await drainAllSinks();
        expect(ids(a)).toEqual([[1, 2]]);
        expect(ids(b)).toEqual([[1, 2]]);
    });

    it('g) skips a sink whose lock another session holds and resolves meanwhile', async () => {
        const f = await webhookFake();
        await webhookSink('s1', f);
        await audits(2);
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        let entered!: () => void;
        const inside = new Promise<void>((r) => (entered = r));
        const holder = withAdvisoryLock('atlas:logsink:s1', async () => {
            entered();
            await gate;
        });
        await inside;
        await drainAllSinks();
        expect(f.requests).toBe(0);
        release();
        await holder;
    });

    it('a drain failure is logged, not thrown', async () => {
        const f = await webhookFake();
        await webhookSink('s1', f);
        await audits(1);
        await sql`ALTER TABLE log_sink_outbox RENAME COLUMN last_error TO last_error_x`.execute(testDb);
        try {
            const g = await webhookFake(() => 503);
            await testDb.updateTable('log_sinks').set({ url: g.url }).execute();
            await drainAllSinks();
        } finally {
            await sql`ALTER TABLE log_sink_outbox RENAME COLUMN last_error_x TO last_error`.execute(testDb);
        }
        expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ sink_id: 's1' }), '[log-sinks] drain failed');
    });

    it('a failed sink listing is logged, not thrown', async () => {
        await sql`ALTER TABLE log_sinks RENAME TO log_sinks_x`.execute(testDb);
        try {
            await drainAllSinks();
        } finally {
            await sql`ALTER TABLE log_sinks_x RENAME TO log_sinks`.execute(testDb);
        }
        expect(log.warn).toHaveBeenCalledWith(expect.anything(), '[log-sinks] could not list sinks to drain');
    });
});

describe('sendTestEvent', () => {
    it('j) sends one signed log_sink.test event straight to the receiver, audits it and leaves health alone', async () => {
        const f = await webhookFake();
        await webhookSink('s1', f);
        const actor = { user_id: TEST_USER_ID.admin, ip: '10.0.0.9' };
        expect(await sendTestEvent('s1', actor)).toEqual({ ok: true, error: null });
        expect(f.deliveries).toHaveLength(1);
        expect(f.deliveries[0]?.signatureOk).toBe(true);
        expect(f.deliveries[0]?.events).toEqual([
            expect.objectContaining({ id: expect.stringMatching(/^test-/), action: 'log_sink.test', target_id: 's1', user_email: expect.any(String), ip: '10.0.0.9' }),
        ]);
        expect((await testDb.selectFrom('log_sinks').select('last_delivered_at').executeTakeFirstOrThrow()).last_delivered_at).toBeNull();
        const rows = await testDb.selectFrom('audit_log').select(['action', 'detail']).where('action', '=', 'log_sink.test').orderBy('id').execute();
        expect(rows).toEqual([{ action: 'log_sink.test', detail: { name: 's1', ok: true } }]);
    });

    it('reports a receiver failure and 404s an unknown sink', async () => {
        const f = await webhookFake(() => 500);
        await webhookSink('s1', f);
        expect(await sendTestEvent('s1', { user_id: TEST_USER_ID.admin, ip: null })).toEqual({ ok: false, error: 'HTTP 500' });
        await expect(sendTestEvent('nope', { user_id: TEST_USER_ID.admin, ip: null })).rejects.toMatchObject({ status: 404 });
    });
});

// Last: stopLogSinkDrain leaves this module stopped for the rest of the file.
describe('the timer (M1)', () => {
    it('a tick skips while one runs; stop during a tick sends no further batch for this or later sinks', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            const a = await webhookFake((n) => (n === 0 ? 'hang' : 200));
            const b = await webhookFake();
            await webhookSink('a', a, '2026-01-01T00:00:00Z');
            await webhookSink('b', b, '2026-01-02T00:00:00Z');
            await audits(150);
            startLogSinkDrain();
            vi.advanceTimersByTime(5_000);
            await expect.poll(() => a.requests).toBe(1);
            // A second tick while the first is still running does nothing.
            vi.advanceTimersByTime(5_000);
            stopLogSinkDrain();
            a.release();
            await expect.poll(async () => (await live('a')).length).toBe(50);
            await new Promise((r) => setTimeout(r, 300));
            expect(a.requests).toBe(1);
            expect(b.requests).toBe(0);
            await drainSink('a');
            expect(a.requests).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
