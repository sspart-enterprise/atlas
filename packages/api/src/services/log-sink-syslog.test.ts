// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { IAuditEvent } from '@atlas/shared';
import { makeTlsPair, startFakeSyslog, type TlsPair } from '../../tests/_log-receivers.js';
import { sendSyslog, syslogFrame, syslogMessage } from './log-sink-syslog.js';

const event = (id: string, over: Partial<IAuditEvent> = {}): IAuditEvent => ({
    id,
    user_id: 'u1',
    runner_id: null,
    action: 'team.create',
    target_type: 'team',
    target_id: 't1',
    detail: {},
    ip: null,
    created_at: '2026-03-01T00:00:00.000Z',
    user_email: null,
    ...over,
});
const msgJson = (m: string) => JSON.parse(m.slice(m.indexOf('] ') + 2)) as Record<string, unknown>;

let tls: TlsPair;
let other: TlsPair;
const open: Array<{ close(): Promise<void> | void }> = [];
const fake = async (mode?: 'close' | 'linger' | 'reset') => {
    const f = await startFakeSyslog({ tls, ...(mode ? { mode } : {}) });
    open.push(f);
    return f;
};
const target = (f: { port: number }, ca: string | null = tls.cert) => ({ host: '127.0.0.1', port: f.port, ca_pem: ca });

beforeAll(() => {
    tls = makeTlsPair();
    other = makeTlsPair();
});
afterEach(async () => {
    await Promise.all(open.splice(0).map((f) => f.close()));
});

describe('syslogMessage', () => {
    it('a) RFC 5424 header, escaped SD params and the event as JSON', () => {
        const m = syslogMessage(event('7', { target_id: 't"]1' }), 'atlas-1');
        expect(m).toMatch(/^<110>1 2026-03-01T00:00:00\.000Z atlas-1 atlas - team\.create \[atlas@32473 id="7" user="u1" target="team:t\\"\\]1"\] \{/);
        expect(msgJson(m)).toMatchObject({ id: '7', action: 'team.create' });
    });

    it('F6: null user and target are omitted; CR/LF in a param is text', () => {
        const m = syslogMessage(event('8', { user_id: null, target_type: null, target_id: null }), 'h');
        expect(m).toContain('[atlas@32473 id="8"] ');
        const half = syslogMessage(event('9', { target_type: null, target_id: 'x\r\ny' }), 'h');
        expect(half).toContain('target="-:x\\u000d\\u000ay"');
        expect(half).not.toMatch(/[\r\n]/);
        expect(syslogMessage(event('9', { target_type: 'team', target_id: null }), 'h')).toContain('target="team:-"');
    });

    it('F6: an action over 32 chars or with a space gives MSGID -', () => {
        expect(syslogMessage(event('1', { action: 'x'.repeat(33) as never }), 'h')).toContain(' atlas - - [');
        expect(syslogMessage(event('1', { action: 'a b' as never }), 'h')).toContain(' atlas - - [');
        expect(syslogMessage(event('1', { action: 'x'.repeat(32) as never }), 'h')).toContain(` atlas - ${'x'.repeat(32)} [`);
    });

    it('F6: the hostname is stripped to printable ASCII, cut to 255, - when empty; TIMESTAMP ≤ 32', () => {
        expect(syslogMessage(event('1'), 'my host\u0007é')).toContain(' myhost atlas ');
        expect(syslogMessage(event('1'), 'h'.repeat(300))).toContain(` ${'h'.repeat(255)} atlas `);
        expect(syslogMessage(event('1'), ' é ')).toMatch(/^<110>1 \S+ - atlas /);
        const ts = syslogMessage(event('1', { created_at: '2026-03-01T00:00:00.000000000000000000000000000Z' }), 'h').split(' ')[1] ?? '';
        expect(ts.length).toBeLessThanOrEqual(32);
    });

    it('F6: DEL and C1 in detail are escaped and the MSG stays valid JSON; no BOM', () => {
        const m = syslogMessage(event('1', { detail: { s: 'a\u007fb\u0085c\nd' } }), 'h');
        expect(m).toContain('a\\u007fb\\u0085c\\nd');
        expect(m).not.toMatch(/[\u007f\u0085\n]/);
        expect(msgJson(m)['detail']).toEqual({ s: 'a\u007fb\u0085c\nd' });
        expect(m.charCodeAt(0)).not.toBe(0xfeff);
        expect(m).not.toContain('\ufeff');
    });

    it('b) the frame count is the UTF-8 byte length of the message', () => {
        const f = syslogFrame(event('1', { detail: { name: '語語語' } }), 'h');
        const sp = f.indexOf(' ');
        expect(Number(f.slice(0, sp))).toBe(Buffer.byteLength(f.slice(sp + 1)));
        expect(Number(f.slice(0, sp))).toBeGreaterThan(f.slice(sp + 1).length);
    });
});

describe('sendSyslog', () => {
    it('c) delivers octet-counted frames the receiver reassembles across chunks', async () => {
        const f = await fake();
        const r = await sendSyslog(target(f), [event('1'), event('2', { detail: { s: '語'.repeat(5000) } }), event('3')]);
        expect(r).toEqual({ ok: true });
        await expect.poll(() => f.frames.length).toBe(3);
        expect(f.frames.map((m) => msgJson(m)['id'])).toEqual(['1', '2', '3']);
        expect((msgJson(f.frames[1] ?? '')['detail'] as { s: string }).s).toBe('語'.repeat(5000));
    });

    it('d) a pinned CA that did not sign the cert fails retryably', async () => {
        const f = await fake();
        const r = await sendSyslog(target(f, other.cert), [event('1')]);
        expect(r).toMatchObject({ ok: false, rejected: false, error: expect.stringMatching(/certificate|self.signed|unable to verify/i) });
    });

    it('e) a closed port is ECONNREFUSED', async () => {
        const f = await fake();
        const port = f.port;
        await open.splice(0)[0]?.close();
        expect(await sendSyslog({ host: '127.0.0.1', port, ca_pem: tls.cert }, [event('1')])).toMatchObject({
            ok: false,
            rejected: false,
            error: expect.stringMatching(/ECONNREFUSED/),
        });
    });

    it('refuses metadata and decimal-loopback-in-production hosts and a bad CA before connecting', async () => {
        const f = await fake();
        expect(await sendSyslog({ host: '169.254.169.254', port: f.port, ca_pem: null }, [event('1')])).toEqual({
            ok: false,
            rejected: false,
            error: '169.254.169.254 is link-local, which Atlas does not send to',
        });
        const prev = process.env['NODE_ENV'];
        process.env['NODE_ENV'] = 'production';
        try {
            expect(await sendSyslog({ host: '2130706433', port: f.port, ca_pem: null }, [event('1')])).toMatchObject({ ok: false, error: '2130706433 is loopback, which Atlas does not send to' });
        } finally {
            process.env['NODE_ENV'] = prev;
        }
        expect(await sendSyslog(target(f, `${tls.cert}\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n`), [event('1')])).toEqual({
            ok: false,
            rejected: false,
            error: 'the CA certificate does not parse',
        });
        expect(f.connections).toBe(0);
    });

    it('a receiver that closes on EOF is ok at once', async () => {
        const f = await fake('close');
        const started = Date.now();
        expect(await sendSyslog(target(f), [event('1')])).toEqual({ ok: true });
        expect(Date.now() - started).toBeLessThan(1500);
    });

    it('a receiver that never closes is ok after the ~2 s grace, not the deadline', async () => {
        const f = await fake('linger');
        const started = Date.now();
        expect(await sendSyslog(target(f), [event('1')], { timeoutMs: 10_000 })).toEqual({ ok: true });
        const took = Date.now() - started;
        expect(took).toBeGreaterThanOrEqual(1900);
        expect(took).toBeLessThan(5000);
        await expect.poll(() => f.frames.length).toBe(1);
    });

    it('a deadline reached after every frame is flushed counts as delivered', async () => {
        const f = await fake('linger');
        expect(await sendSyslog(target(f), [event('1')], { timeoutMs: 500 })).toEqual({ ok: true });
    });

    it('a receiver that resets inside the grace without reading is a retryable failure', async () => {
        const f = await fake('reset');
        const r = await sendSyslog(target(f), [event('1', { detail: { pad: 'p'.repeat(64 * 1024) } })]);
        expect(r).toMatchObject({ ok: false, rejected: false });
    });

    it('a TLS handshake that never completes times out (not ok)', async () => {
        const silent: Server = createServer(() => undefined);
        await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
        open.push({ close: () => new Promise<void>((r) => silent.close(() => r())) });
        silent.on('connection', (s) => open.push({ close: () => void s.destroy() }));
        const port = (silent.address() as AddressInfo).port;
        expect(await sendSyslog({ host: '127.0.0.1', port, ca_pem: tls.cert }, [event('1')], { timeoutMs: 300 })).toEqual({
            ok: false,
            rejected: false,
            error: 'timed out after 300 ms',
        });
    });

    it('a name host with no CA uses SNI and the default roots, which refuse a self-signed receiver', async () => {
        const f = await fake();
        const r = await sendSyslog({ host: 'localhost', port: f.port, ca_pem: null }, [event('1')]);
        expect(r).toMatchObject({ ok: false, rejected: false });
    });
});
