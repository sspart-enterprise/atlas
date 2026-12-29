// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import type { IAuditEvent } from '@atlas/shared';
import { makeTlsPair, startFakeWebhook, type FakeWebhook, type TlsPair } from '../../tests/_log-receivers.js';
import { caCerts, clampError, postWebhook, signBody } from './log-sink-webhook.js';

const SECRET = 'a-webhook-secret-of-24ch';
const event = (id: string): IAuditEvent => ({
    id,
    user_id: 'u1',
    runner_id: null,
    action: 'team.create',
    target_type: 'team',
    target_id: 't1',
    detail: {},
    ip: null,
    created_at: '2026-03-01T00:00:00.000Z',
    user_email: 'a@example.com',
});

let tls: TlsPair;
let other: TlsPair;
let fakes: FakeWebhook[] = [];
const fake = async (respond?: Parameters<typeof startFakeWebhook>[0]['respond'], secret = SECRET) => {
    const f = await startFakeWebhook({ secret, tls, ...(respond ? { respond } : {}) });
    fakes.push(f);
    return f;
};
const post = (f: FakeWebhook, o: { secret?: string; ca?: string | null; timeoutMs?: number; url?: string } = {}) =>
    postWebhook({ url: o.url ?? f.url, secret: o.secret ?? SECRET, ca_pem: o.ca === undefined ? tls.cert : o.ca }, [event('1'), event('2')], {
        deliveryId: 'd-1',
        ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    });

beforeAll(() => {
    tls = makeTlsPair();
    other = makeTlsPair();
});
afterEach(async () => {
    await Promise.all(fakes.map((f) => f.close()));
    fakes = [];
});
afterAll(() => undefined);

describe('postWebhook', () => {
    it('a) posts a signed JSON array the receiver verifies', async () => {
        const f = await fake();
        expect(await post(f)).toEqual({ ok: true });
        expect(f.deliveries).toHaveLength(1);
        expect(f.deliveries[0]?.delivery).toBe('d-1');
        expect(f.deliveries[0]?.signatureOk).toBe(true);
        expect(f.deliveries[0]?.events.map((e) => e['id'])).toEqual(['1', '2']);
    });

    it('b) signBody matches an independent HMAC', () => {
        const want = createHmac('sha256', 'k').update('1700000000.[]').digest('hex');
        expect(signBody('k', '[]', 1700000000)).toBe(`t=1700000000,v1=${want}`);
    });

    it('c) a wrong secret is a retryable HTTP 401 and the secret is in no error', async () => {
        const f = await fake();
        const r = await post(f, { secret: 'not-the-receivers-secret' });
        expect(r).toEqual({ ok: false, rejected: false, error: 'HTTP 401: bad signature' });
        expect(JSON.stringify(r)).not.toContain('not-the-receivers-secret');
    });

    it('d) 400/413/422 are rejections; 500 and 429 are retryable', async () => {
        for (const [status, rejected] of [
            [400, true],
            [413, true],
            [422, true],
            [500, false],
            [429, false],
        ] as const) {
            const f = await fake(() => status);
            expect(await post(f), String(status)).toEqual({ ok: false, rejected, error: `HTTP ${status}` });
        }
    });

    it('e) a redirect is not followed and the Location host sees nothing', async () => {
        const second = await fake();
        const f = await fake((_n, _req, res) => {
            res.writeHead(302, { location: second.url }).end();
        });
        const r = await post(f);
        expect(r).toEqual({ ok: false, rejected: false, error: 'redirects are not followed (HTTP 302)' });
        expect(second.requests).toBe(0);
    });

    it('f) a pinned CA that did not sign the cert fails retryably', async () => {
        const f = await fake();
        const r = await post(f, { ca: other.cert });
        expect(r).toMatchObject({ ok: false, rejected: false });
        expect(f.deliveries).toEqual([]);
    });

    it('a TLS error naming the SANs is clamped to 200 characters', async () => {
        const long = makeTlsPair('x', Array.from({ length: 40 }, (_, i) => `DNS:host-${i}-padding-padding.example`).join(','));
        const f = await startFakeWebhook({ secret: SECRET, tls: long });
        fakes.push(f);
        const r = await postWebhook({ url: f.url, secret: SECRET, ca_pem: long.cert }, [event('1')]);
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(Array.from(r.error).length).toBeLessThanOrEqual(200);
            expect(r.error).toMatch(/127\.0\.0\.1|altnames|host/i);
        }
    });

    it('g) a receiver that never answers times out', async () => {
        const f = await fake(() => 'hang');
        const r = await post(f, { timeoutMs: 300 });
        expect(r).toEqual({ ok: false, rejected: false, error: 'timed out after 300 ms' });
    });

    it('F5: a slow-drip body still ends at the deadline', async () => {
        const f = await fake((_n, _req, res) => {
            res.writeHead(500);
            const t = setInterval(() => (res.destroyed ? clearInterval(t) : res.write('x')), 20);
        });
        const started = Date.now();
        const r = await post(f, { timeoutMs: 400 });
        expect(r).toEqual({ ok: false, rejected: false, error: 'timed out after 400 ms' });
        expect(Date.now() - started).toBeLessThan(3000);
    });

    it('M4: 200 headers with a body that never ends is ok well before the deadline; 204 with no body is ok', async () => {
        const f = await fake((_n, _req, res) => {
            res.writeHead(200);
            res.write('partial');
        });
        const started = Date.now();
        expect(await post(f, { timeoutMs: 5000 })).toEqual({ ok: true });
        expect(Date.now() - started).toBeLessThan(2000);
        const g = await fake(() => 204);
        expect(await post(g)).toEqual({ ok: true });
    });

    it('M4: a 400 with a 5 KiB body is rejected with error text from at most 1 KiB, clamped', async () => {
        const f = await fake((_n, _req, res) => {
            res.writeHead(400).end('\u0007bad‮ '.repeat(1) + 'y'.repeat(5 * 1024));
        });
        const r = await post(f);
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.rejected).toBe(true);
            // U+0007 and U+202E become spaces (the second sits beside a real one).
            expect(r.error).toMatch(/^HTTP 400: bad {2}y+$/);
            expect(Array.from(r.error.slice('HTTP 400: '.length)).length).toBe(200);
        }
    });

    it('a 500 whose body is cut at 1 KiB resolves without waiting for the end', async () => {
        const f = await fake((_n, _req, res) => {
            res.writeHead(500);
            res.write('z'.repeat(2048));
        });
        const r = await post(f, { timeoutMs: 5000 });
        expect(r).toMatchObject({ ok: false, rejected: false, error: `HTTP 500: ${'z'.repeat(200)}` });
    });

    it('a connection closed mid-response is retryable', async () => {
        const f = await fake((_n, _req, res) => {
            res.writeHead(500);
            res.write('a');
            setTimeout(() => res.socket?.destroy(), 30);
        });
        const r = await post(f, { timeoutMs: 5000 });
        expect(r).toMatchObject({ ok: false, rejected: false });
    });

    it('refuses before connecting: http, userinfo, a blocked host, a bad CA', async () => {
        const f = await fake();
        const target = (url: string, ca_pem: string | null = null) => postWebhook({ url, secret: SECRET, ca_pem }, [event('1')]);
        expect(await target('http://127.0.0.1/in')).toEqual({ ok: false, rejected: false, error: 'the webhook URL must be https:// with no credentials' });
        expect(await target('https://u:p@127.0.0.1/in')).toEqual({ ok: false, rejected: false, error: 'the webhook URL must be https:// with no credentials' });
        expect(await target('https://169.254.169.254/in')).toEqual({ ok: false, rejected: false, error: '169.254.169.254 is link-local, which Atlas does not send to' });
        expect(await target('not a url')).toMatchObject({ ok: false, rejected: false });
        expect(await target(f.url, `${tls.cert}\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n`)).toEqual({
            ok: false,
            rejected: false,
            error: 'the CA certificate must be PEM CERTIFICATE blocks only',
        });
        expect(f.requests).toBe(0);
    });

    it('with no pinned CA the default roots refuse a self-signed receiver; a missing delivery id gets a UUID', async () => {
        const f = await fake();
        const r = await postWebhook({ url: f.url, secret: SECRET, ca_pem: null }, [event('1')]);
        expect(r).toMatchObject({ ok: false, rejected: false, error: expect.stringMatching(/self.signed|certificate/i) });
        const g = await fake();
        expect(await postWebhook({ url: g.url, secret: SECRET, ca_pem: tls.cert }, [event('1')])).toEqual({ ok: true });
        expect(g.deliveries[0]?.delivery).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('a name with no port dials 443 through the guarded lookup', async () => {
        const r = await postWebhook({ url: 'https://no-such-host.invalid/in', secret: SECRET, ca_pem: null }, [event('1')]);
        expect(r).toMatchObject({ ok: false, rejected: false, error: expect.stringMatching(/ENOTFOUND|EAI_AGAIN/) });
    });

    it('a connection refused is retryable and names the error', async () => {
        const f = await fake();
        const url = f.url;
        await f.close();
        fakes = [];
        const r = await postWebhook({ url, secret: SECRET, ca_pem: tls.cert }, [event('1')]);
        expect(r).toMatchObject({ ok: false, rejected: false, error: expect.stringMatching(/ECONNREFUSED/) });
    });
});

describe('caCerts', () => {
    it('accepts one or several CERTIFICATE blocks with whitespace around them', () => {
        expect(caCerts(tls.cert)).toHaveLength(1);
        expect(caCerts(`\n${tls.cert}\n\n${other.cert}  \n`)).toHaveLength(2);
    });

    it('refuses text outside the blocks, a private key block, no block, and a block that does not parse', () => {
        expect(() => caCerts(`junk\n${tls.cert}`)).toThrow('the CA certificate must be PEM CERTIFICATE blocks only');
        expect(() => caCerts(`${tls.cert}trailing`)).toThrow('the CA certificate must be PEM CERTIFICATE blocks only');
        expect(() => caCerts(`${tls.cert}\n${tls.key}`)).toThrow('the CA certificate must be PEM CERTIFICATE blocks only');
        expect(() => caCerts('junk')).toThrow('the CA certificate must be PEM CERTIFICATE blocks only');
        expect(() => caCerts(`${tls.cert}\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n`)).toThrow('the CA certificate does not parse');
    });
});

describe('clampError', () => {
    it('turns bidi, zero-width, line separators, NUL and controls into spaces', () => {
        expect(clampError('a‮b​c d\u0000e\r\nf')).toBe('a b c d e f');
    });

    it('cuts at exactly 200 code points and never splits a surrogate pair', () => {
        const cut = clampError('😀'.repeat(300));
        expect(Array.from(cut)).toHaveLength(200);
        expect(cut).toBe('😀'.repeat(200));
        expect(clampError(`${'x'.repeat(199)}😀tail`)).toBe(`${'x'.repeat(199)}😀`);
    });
});
