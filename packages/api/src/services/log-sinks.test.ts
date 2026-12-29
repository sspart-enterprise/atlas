// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { TEST_USER_ID, ensureTestSession } from '../../tests/_auth.js';
import { writeAudit } from './audit.js';
import { decrypt } from './crypto.js';
import {
    DEAD_LETTER_PAGE,
    OUTBOX_CAP,
    actOnDeadLetters,
    createLogSink,
    deleteLogSink,
    listDeadLetters,
    listLogSinks,
    loadSinkTarget,
    updateLogSink,
    type Actor,
} from './log-sinks.js';

const SECRET = 'a-webhook-secret-of-24ch';
let actor: Actor;
const others: pg.Client[] = [];

/** A second connection, for what another session holds while the service runs. */
async function session(): Promise<pg.Client> {
    const c = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
    await c.connect();
    others.push(c);
    return c;
}

/** Waits until some backend is waiting on a lock of `mode` on `table`; returns its pid. */
// pg_locks covers the whole server: without the database filter this can cancel another worker's query.
async function waiter(table: string, mode?: string): Promise<number> {
    for (let i = 0; i < 200; i++) {
        const r = await sql<{ pid: number }>`SELECT l.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid AND a.datname = current_database() LEFT JOIN pg_class c ON c.oid = l.relation
            WHERE NOT l.granted AND (c.relname = ${table} OR l.locktype IN ('transactionid', 'tuple')) ${mode ? sql`AND l.mode = ${mode}` : sql``}
            LIMIT 1`.execute(testDb);
        if (r.rows[0]) return r.rows[0].pid;
        await new Promise((res) => setTimeout(res, 25));
    }
    throw new Error(`nobody waited on ${table}`);
}

const insertSink = (id: string, enabled: boolean) =>
    testDb.insertInto('log_sinks').values({ id, name: id, kind: 'syslog', host: 'logs.corp', port: 6514, enabled } as never).execute();
const outbox = (sinkId?: string) =>
    testDb
        .selectFrom('log_sink_outbox')
        .select(['sink_id', 'audit_id', 'attempts', 'dead_at'])
        .$if(sinkId !== undefined, (q) => q.where('sink_id', '=', sinkId as string))
        .orderBy('sink_id')
        .orderBy('audit_id')
        .execute();
const audits = (action: string) =>
    testDb.selectFrom('audit_log').select(['user_id', 'target_id', 'detail']).where('action', '=', action as never).orderBy('id').execute();
const seedAudit = (at: string) => testDb.insertInto('audit_log').values({ user_id: null, action: 'repo.add', detail: '{}', created_at: at } as never).execute();
const webhook = (over: Record<string, unknown> = {}) =>
    createLogSink({ kind: 'webhook', name: 'siem', url: 'https://siem.corp/in', secret: SECRET, enabled: true, ...over } as never, actor);
const syslog = (over: Record<string, unknown> = {}) => createLogSink({ kind: 'syslog', name: 'sys', host: 'logs.corp', port: 6514, enabled: true, ...over } as never, actor);

beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
    actor = { user_id: TEST_USER_ID.admin, ip: '10.0.0.9' };
});
afterEach(async () => {
    OUTBOX_CAP.max = 1_000_000;
    await Promise.all(others.splice(0).map((c) => c.end().catch(() => undefined)));
});
afterAll(async () => {
    await closeTestDb();
});

describe('outbox trigger (migration 029)', () => {
    it('a) queues one row per enabled sink for each audit row', async () => {
        await insertSink('s1', true);
        await insertSink('s2', false);
        await insertSink('s3', true);
        await writeAudit({ user_id: null, action: 'team.create' });
        const [row] = await testDb.selectFrom('audit_log').select('id').orderBy('id').execute();
        expect((await outbox()).map((o) => [o.sink_id, String(o.audit_id), o.attempts, o.dead_at])).toEqual([
            ['s1', String(row?.id), 0, null],
            ['s3', String(row?.id), 0, null],
        ]);
    });

    it('b) a rolled-back audit write leaves no outbox row', async () => {
        await insertSink('s1', true);
        await expect(
            testDb.transaction().execute(async (trx) => {
                await writeAudit({ user_id: null, action: 'team.create' }, trx);
                throw new Error('roll back');
            }),
        ).rejects.toThrow('roll back');
        expect(await outbox()).toEqual([]);
        await testDb.transaction().execute((trx) => writeAudit({ user_id: null, action: 'team.create' }, trx));
        expect(await outbox()).toHaveLength(1);
    });

    it('c) deleting a sink removes its queue; the audit row stays', async () => {
        await insertSink('s1', true);
        await writeAudit({ user_id: null, action: 'team.create' });
        await testDb.deleteFrom('log_sinks').where('id', '=', 's1').execute();
        expect(await outbox()).toEqual([]);
        expect(await audits('team.create')).toHaveLength(1);
    });

    it('d) log_sinks_target_check refuses a webhook with no secret', async () => {
        await expect(
            testDb.insertInto('log_sinks').values({ id: 'w', name: 'w', kind: 'webhook', url: 'https://x/in', secret_enc: null } as never).execute(),
        ).rejects.toThrow(/log_sinks_target_check/);
    });
});

describe('sinks', () => {
    it('e) stores the secret encrypted and never returns or audits it', async () => {
        const s = await webhook();
        expect(s).toMatchObject({ kind: 'webhook', secret_set: true, health: 'new', pending: 0, dead: 0, enabled: true, url: 'https://siem.corp/in' });
        expect(JSON.stringify(s)).not.toContain(SECRET);
        const row = await testDb.selectFrom('log_sinks').select('secret_enc').where('id', '=', s.id).executeTakeFirstOrThrow();
        expect(row.secret_enc).not.toBe(SECRET);
        expect(decrypt(row.secret_enc ?? '')).toBe(SECRET);
        const [created] = await audits('log_sink.create');
        expect(created).toMatchObject({ user_id: TEST_USER_ID.admin, target_id: s.id, detail: { name: 'siem', kind: 'webhook', url: 'https://siem.corp/in', enabled: true } });
        expect(JSON.stringify(created)).not.toContain(SECRET);
        expect((await loadSinkTarget(s.id))?.secret).toBe(SECRET);
        expect(await loadSinkTarget('nope')).toBeNull();
        expect((await loadSinkTarget((await syslog()).id))?.secret).toBeNull();
    });

    it('f) a backfill queues rows from the date; its own create row is queued too', async () => {
        for (const d of ['2026-03-01', '2026-03-02', '2026-03-03']) await seedAudit(`${d}T00:00:00Z`);
        const s = await syslog({ backfill_from: '2026-03-02T00:00:00Z' });
        expect(s.pending).toBe(2);
        expect(await outbox(s.id)).toHaveLength(3);
        expect((await audits('log_sink.create'))[0]?.detail).toMatchObject({ backfill_from: '2026-03-02T00:00:00Z' });
        const plain = await syslog({ name: 'plain' });
        expect(plain.pending).toBe(0);
        expect(await outbox(plain.id)).toHaveLength(1);
    });

    it('g) a backfill over the cap is 400 and leaves no sink', async () => {
        OUTBOX_CAP.max = 2;
        for (const d of ['2026-03-01', '2026-03-02', '2026-03-03']) await seedAudit(`${d}T00:00:00Z`);
        await expect(syslog({ backfill_from: '2026-03-01T00:00:00Z' })).rejects.toMatchObject({
            status: 400,
            message: 'That would queue 3 events; the limit is 2. Pick a later start.',
        });
        expect(await testDb.selectFrom('log_sinks').select('id').execute()).toEqual([]);
    });

    it('h) refuses a blocked host, a bad CA, and an 11th sink', async () => {
        await expect(syslog({ host: '169.254.169.254' })).rejects.toMatchObject({ status: 400 });
        await expect(webhook({ url: 'https://169.254.169.254/in' })).rejects.toMatchObject({ status: 400 });
        await expect(syslog({ ca_pem: 'junk' })).rejects.toMatchObject({ status: 400, message: 'The CA certificate is not a valid PEM certificate' });
        for (let i = 0; i < 10; i++) await syslog({ name: `s${i}` });
        await expect(syslog({ name: 's10' })).rejects.toMatchObject({ status: 409, message: 'At most 10 log sinks' });
    });

    it('F25: two concurrent creates at 9 sinks give one sink and one 409', async () => {
        for (let i = 0; i < 9; i++) await syslog({ name: `s${i}` });
        const results = await Promise.allSettled([syslog({ name: 'a' }), syslog({ name: 'b' })]);
        expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
        expect(await listLogSinks()).toHaveLength(10);
    });

    it('audits a webhook URL as origin + path; stores a hex-loopback host normalised; a blank CA is null', async () => {
        const w = await webhook({ url: 'https://siem.corp/in?token=abc#frag', ca_pem: '  ' });
        expect(w.ca_pem).toBeNull();
        expect((await audits('log_sink.create'))[0]?.detail).toMatchObject({ url: 'https://siem.corp/in' });
        expect(JSON.stringify(await audits('log_sink.create'))).not.toContain('token=abc');
        const s = await syslog({ host: '0x7f.1' });
        expect(s.host).toBe('127.0.0.1');
    });

    it('i) an update without a secret keeps it; turning off stops new rows and keeps queued ones', async () => {
        const w = await webhook();
        const before = await testDb.selectFrom('log_sinks').select('secret_enc').where('id', '=', w.id).executeTakeFirstOrThrow();
        await updateLogSink(w.id, { name: 'renamed' }, actor);
        const after = await testDb.selectFrom('log_sinks').select(['secret_enc', 'name']).where('id', '=', w.id).executeTakeFirstOrThrow();
        expect(after).toEqual({ secret_enc: before.secret_enc, name: 'renamed' });
        const queued = (await outbox(w.id)).length;
        const off = await updateLogSink(w.id, { enabled: false }, actor);
        expect(off.health).toBe('off');
        await writeAudit({ user_id: null, action: 'team.create' });
        // The off update's own audit row is written after the sink went off in the same transaction: not queued either.
        expect(await outbox(w.id)).toHaveLength(queued);
        const changed = await updateLogSink(w.id, { secret: 'another-secret-of-24chars', url: 'https://siem2.corp/x' }, actor);
        expect(changed.url).toBe('https://siem2.corp/x');
        expect(decrypt((await testDb.selectFrom('log_sinks').select('secret_enc').where('id', '=', w.id).executeTakeFirstOrThrow()).secret_enc ?? '')).toBe(
            'another-secret-of-24chars',
        );
        expect((await audits('log_sink.update')).at(-1)?.detail).toMatchObject({ secret_changed: true, url: 'https://siem2.corp/x' });
        const s = await syslog();
        const moved = await updateLogSink(s.id, { host: '10.1.2.3', port: 1514, ca_pem: null }, actor);
        expect(moved).toMatchObject({ host: '10.1.2.3', port: 1514, ca_pem: null });
    });

    it('F19: a field of the other kind is 400; an unknown id 404', async () => {
        const w = await webhook();
        const s = await syslog();
        await expect(updateLogSink(w.id, { host: 'x.corp' } as never, actor)).rejects.toMatchObject({ status: 400, message: 'A webhook sink has no host or port' });
        await expect(updateLogSink(w.id, { port: 1 } as never, actor)).rejects.toMatchObject({ status: 400 });
        await expect(updateLogSink(s.id, { url: 'https://x.corp/' } as never, actor)).rejects.toMatchObject({ status: 400, message: 'A syslog sink has no URL or secret' });
        await expect(updateLogSink(s.id, { secret: SECRET } as never, actor)).rejects.toMatchObject({ status: 400 });
        await expect(updateLogSink('nope', { name: 'x' }, actor)).rejects.toMatchObject({ status: 404 });
    });

    it('health is failing after an error newer than the last delivery, ok otherwise', async () => {
        const s = await syslog();
        await testDb.updateTable('log_sinks').set({ last_error: 'x', last_error_at: '2026-03-02T00:00:00Z' } as never).where('id', '=', s.id).execute();
        expect((await listLogSinks())[0]?.health).toBe('failing');
        await testDb.updateTable('log_sinks').set({ last_delivered_at: '2026-03-03T00:00:00Z' } as never).where('id', '=', s.id).execute();
        expect((await listLogSinks())[0]?.health).toBe('ok');
        await testDb.updateTable('log_sinks').set({ last_delivered_at: '2026-03-01T00:00:00Z' } as never).where('id', '=', s.id).execute();
        expect((await listLogSinks())[0]?.health).toBe('failing');
    });

    it('M2: the list counts stop at 10,001', async () => {
        const s = await syslog();
        await sql`INSERT INTO audit_log (action, detail) SELECT 'repo.add', '{}'::jsonb FROM generate_series(1, 10004)`.execute(testDb);
        expect((await listLogSinks())[0]?.pending).toBe(10_001);
        await testDb.updateTable('log_sink_outbox').set({ dead_at: sql<string>`now()` }).where('sink_id', '=', s.id).execute();
        expect((await listLogSinks())[0]).toMatchObject({ pending: 0, dead: 10_001 });
    });
});

describe('backfill needs the sink on (final fix I1)', () => {
    it('create with enabled:false and a backfill is 400 and inserts nothing', async () => {
        await seedAudit('2026-03-01T00:00:00Z');
        await expect(syslog({ enabled: false, backfill_from: '2026-03-01T00:00:00Z' })).rejects.toMatchObject({
            status: 400,
            message: 'A backfill ("send events from") needs the sink turned on; send enabled: true with it',
        });
        expect(await testDb.selectFrom('log_sinks').select('id').execute()).toEqual([]);
    });

    it('PATCH {backfill_from} on a disabled sink is 400 and changes nothing; with enabled:true it queues from that date', async () => {
        await seedAudit('2026-03-01T00:00:00Z');
        await seedAudit('2026-03-03T00:00:00Z');
        const s = await syslog({ enabled: false });
        await expect(updateLogSink(s.id, { backfill_from: '2026-03-02T00:00:00Z', name: 'new' }, actor)).rejects.toMatchObject({ status: 400 });
        expect(await testDb.selectFrom('log_sinks').select(['name', 'enabled']).where('id', '=', s.id).executeTakeFirstOrThrow()).toEqual({ name: 'sys', enabled: false });
        const on = await updateLogSink(s.id, { enabled: true, backfill_from: '2026-03-02T00:00:00Z' }, actor);
        // Mar 3 and the create's own row; not Mar 1.
        expect(on.pending).toBe(2);
        expect((await audits('log_sink.update')).at(-1)?.detail).toMatchObject({ enabled: true, backfill_from: '2026-03-02T00:00:00Z' });
    });

    it('PATCH {backfill_from} on an enabled sink still queues (unfenced)', async () => {
        const s = await syslog();
        await seedAudit('2026-03-01T00:00:00Z');
        await testDb.deleteFrom('log_sink_outbox').execute();
        const r = await updateLogSink(s.id, { backfill_from: '2026-02-01T00:00:00Z' }, actor);
        // The seeded row and the create row (both after Feb 1).
        expect(r.pending).toBe(2);
    });
});

describe('locks (fix round I1–I3)', () => {
    it('I1: an update does not block a concurrent audit write holding the sink row FOR KEY SHARE', async () => {
        const s = await syslog();
        const b = await session();
        await b.query('BEGIN');
        // The trigger's outbox insert checks its FK: FOR KEY SHARE on this sink's row, held to commit.
        await b.query(`INSERT INTO audit_log (action, detail) VALUES ('repo.add', '{}')`);
        const done = await Promise.race([
            updateLogSink(s.id, { name: 'renamed', backfill_from: '2026-01-01T00:00:00Z' }, actor).then(() => 'updated'),
            new Promise((r) => setTimeout(() => r('blocked'), 3000)),
        ]);
        await b.query('COMMIT');
        expect(done).toBe('updated');
        const forUpdate = await sql<{ n: string }>`SELECT count(*) AS n FROM pg_locks WHERE mode = 'RowShareLock' AND relation = 'log_sinks'::regclass AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`.execute(testDb);
        expect(Number(forUpdate.rows[0]?.n)).toBe(0);
    });

    it('I3: a fenced backfill catches a row another transaction inserted before it and committed after', async () => {
        const b = await session();
        await b.query('BEGIN');
        const { rows } = await b.query<{ id: string }>(`INSERT INTO audit_log (action, detail) VALUES ('repo.add', '{}') RETURNING id`);
        const late = rows[0]?.id;
        const create = syslog({ backfill_from: '2000-01-01T00:00:00Z' });
        await waiter('audit_log', 'ShareLock');
        await b.query('COMMIT');
        const s = await create;
        expect((await outbox(s.id)).map((o) => String(o.audit_id))).toContain(String(late));
        // After commit the trigger sees the sink: a new write queues to it too.
        await writeAudit({ user_id: null, action: 'team.create' });
        expect((await outbox(s.id)).length).toBe(s.pending + 2);
    });

    it('I3: turning a sink on with a backfill is fenced the same way', async () => {
        const s = await syslog({ enabled: false });
        const b = await session();
        await b.query('BEGIN');
        const { rows } = await b.query<{ id: string }>(`INSERT INTO audit_log (action, detail) VALUES ('repo.add', '{}') RETURNING id`);
        const update = updateLogSink(s.id, { enabled: true, backfill_from: '2000-01-01T00:00:00Z' }, actor);
        await waiter('audit_log', 'ShareLock');
        await b.query('COMMIT');
        await update;
        expect((await outbox(s.id)).map((o) => String(o.audit_id))).toContain(String(rows[0]?.id));
    });

    it('I3: a writer holding audit_log past 2 s makes a fenced backfill 409, with nothing committed', async () => {
        const b = await session();
        await b.query('BEGIN');
        await b.query(`INSERT INTO audit_log (action, detail) VALUES ('repo.add', '{}')`);
        await expect(syslog({ backfill_from: '2000-01-01T00:00:00Z' })).rejects.toMatchObject({
            status: 409,
            message: 'The audit log is busy; try again in a moment',
        });
        await b.query('ROLLBACK');
        expect(await testDb.selectFrom('log_sinks').select('id').execute()).toEqual([]);
        expect(await audits('log_sink.create')).toEqual([]);
    });

    it('M2: a forced cancel inside the fence is also 409', async () => {
        const b = await session();
        await b.query('BEGIN');
        await b.query(`INSERT INTO audit_log (action, detail) VALUES ('repo.add', '{}')`);
        const create = syslog({ backfill_from: '2000-01-01T00:00:00Z' });
        const pid = await waiter('audit_log', 'ShareLock');
        await sql`SELECT pg_cancel_backend(${pid})`.execute(testDb);
        await expect(create).rejects.toMatchObject({ status: 409 });
        await b.query('ROLLBACK');
    });
});

describe('delete', () => {
    it('I2/M5: turns the sink off and audits it, empties the outbox, then deletes and audits', async () => {
        const s = await syslog();
        await sql`INSERT INTO audit_log (action, detail) SELECT 'repo.add', '{}'::jsonb FROM generate_series(1, 25)`.execute(testDb);
        const auditRows = (await testDb.selectFrom('audit_log').select('id').execute()).length;
        await deleteLogSink(s.id, actor);
        expect(await testDb.selectFrom('log_sinks').select('id').execute()).toEqual([]);
        expect(await outbox()).toEqual([]);
        const off = (await audits('log_sink.update')).at(-1);
        expect(off).toMatchObject({ target_id: s.id, detail: { enabled: false, reason: 'deleting', host: 'logs.corp', port: 6514 } });
        expect(await audits('log_sink.delete')).toEqual([{ user_id: TEST_USER_ID.admin, target_id: s.id, detail: expect.objectContaining({ name: 'sys', enabled: true }) }]);
        expect((await testDb.selectFrom('audit_log').select('id').execute()).length).toBe(auditRows + 2);
        await expect(deleteLogSink(s.id, actor)).rejects.toMatchObject({ status: 404 });
    });

    it('M5: an interrupted purge leaves the sink off with its deleting row; a second delete completes', async () => {
        const s = await syslog();
        await writeAudit({ user_id: null, action: 'team.create' });
        const b = await session();
        await b.query('BEGIN');
        await b.query('SELECT 1 FROM log_sink_outbox WHERE sink_id = $1 FOR UPDATE', [s.id]);
        const del = deleteLogSink(s.id, actor);
        const pid = await waiter('log_sink_outbox');
        await sql`SELECT pg_cancel_backend(${pid})`.execute(testDb);
        await expect(del).rejects.toThrow();
        await b.query('ROLLBACK');
        expect(await testDb.selectFrom('log_sinks').select('enabled').where('id', '=', s.id).executeTakeFirstOrThrow()).toEqual({ enabled: false });
        expect((await audits('log_sink.update')).at(-1)?.detail).toMatchObject({ reason: 'deleting' });
        // Off, so a write in between queues nothing new for it.
        const queued = (await outbox(s.id)).length;
        await writeAudit({ user_id: null, action: 'team.create' });
        expect(await outbox(s.id)).toHaveLength(queued);
        await deleteLogSink(s.id, actor);
        expect(await testDb.selectFrom('log_sinks').select('id').execute()).toEqual([]);
        expect(await audits('log_sink.delete')).toHaveLength(1);
    });
});

describe('dead letters', () => {
    it('lists, retries and discards dead letters, each audited; unknown sink 404', async () => {
        const s = await syslog();
        await writeAudit({ user_id: null, action: 'team.create' });
        await testDb
            .updateTable('log_sink_outbox')
            .set({ dead_at: sql<string>`now()`, attempts: 5, rejections: 5, last_error: 'HTTP 422' } as never)
            .where('sink_id', '=', s.id)
            .execute();
        const dead = await listDeadLetters(s.id);
        expect(dead.map((d) => [d.action, d.attempts, d.last_error])).toEqual([
            ['log_sink.create', 5, 'HTTP 422'],
            ['team.create', 5, 'HTTP 422'],
        ]);
        expect(await actOnDeadLetters(s.id, 'retry', actor)).toEqual({ count: 2 });
        expect((await outbox(s.id)).filter((o) => o.dead_at === null).length).toBeGreaterThanOrEqual(2);
        const live = await testDb.selectFrom('log_sink_outbox').select(['rejections', 'attempts']).where('sink_id', '=', s.id).execute();
        expect(live.every((r) => r.rejections === 0 && r.attempts === 0)).toBe(true);
        await testDb.updateTable('log_sink_outbox').set({ dead_at: sql<string>`now()` }).where('sink_id', '=', s.id).execute();
        const n = (await outbox(s.id)).length;
        expect(await actOnDeadLetters(s.id, 'discard', actor)).toEqual({ count: n });
        expect((await audits('log_sink.update')).filter((a) => (a.detail as { dead_letters?: string }).dead_letters).map((a) => a.detail)).toEqual([
            { name: 'sys', dead_letters: 'retry', count: 2 },
            { name: 'sys', dead_letters: 'discard', count: n },
        ]);
        await expect(listDeadLetters('nope')).rejects.toMatchObject({ status: 404 });
        await expect(actOnDeadLetters('nope', 'retry', actor)).rejects.toMatchObject({ status: 404 });
    });

    it('pages by audit id: a full first page, the rest after its last id, then none', async () => {
        const s = await syslog();
        await sql`INSERT INTO audit_log (action, detail) SELECT 'repo.add', '{}'::jsonb FROM generate_series(1, ${DEAD_LETTER_PAGE + 4})`.execute(testDb);
        await testDb.updateTable('log_sink_outbox').set({ dead_at: sql<string>`now()` }).where('sink_id', '=', s.id).execute();
        const all = (await outbox(s.id)).map((o) => String(o.audit_id));
        expect(all).toHaveLength(DEAD_LETTER_PAGE + 5);
        const first = await listDeadLetters(s.id);
        expect(first.map((d) => d.audit_id)).toEqual(all.slice(0, DEAD_LETTER_PAGE));
        const second = await listDeadLetters(s.id, first.at(-1)?.audit_id);
        expect(second.map((d) => d.audit_id)).toEqual(all.slice(DEAD_LETTER_PAGE));
        expect(await listDeadLetters(s.id, second.at(-1)?.audit_id)).toEqual([]);
        expect((await listDeadLetters(s.id, all[2])).map((d) => d.audit_id)).toEqual(all.slice(3, DEAD_LETTER_PAGE + 3));
    });
});
