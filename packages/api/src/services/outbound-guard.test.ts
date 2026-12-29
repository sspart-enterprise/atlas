// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as NodeDns from 'node:dns';
import type { LookupAddress } from 'node:dns';

// guardedLookup resolves through node:dns; a test can make it answer anything.
const dnsAnswer = vi.hoisted(() => ({ value: null as null | string | LookupAddress[] }));
vi.mock('node:dns', async (orig) => {
    const real = await orig<typeof NodeDns>();
    return {
        ...real,
        lookup: (host: string, opts: { all?: boolean }, cb: (e: Error | null, a: string | LookupAddress[], f?: number) => void) => {
            const a = dnsAnswer.value;
            if (a === null) return real.lookup(host, opts as never, cb as never);
            if (typeof a === 'string') return cb(null, a, a.includes(':') ? 6 : 4);
            return cb(null, a);
        },
    };
});

import { assertOutboundHost, blockedAddress, guardedLookup } from './outbound-guard.js';
import { isTestRun } from './git-providers/host-env.js';

afterEach(() => {
    vi.unstubAllEnvs();
    dnsAnswer.value = null;
});

const lookupErr = (host: string, opts: object): Promise<Error | null> =>
    new Promise((resolve) => guardedLookup(host, opts as never, (err) => resolve(err)));

const production = () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ATLAS_E2E', '1');
};

describe('isTestRun', () => {
    it('is never true under NODE_ENV=production, even with ATLAS_E2E=1', () => {
        production();
        expect(isTestRun()).toBe(false);
        vi.stubEnv('NODE_ENV', 'test');
        expect(isTestRun()).toBe(true);
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('ATLAS_E2E', '1');
        expect(isTestRun()).toBe(true);
        vi.stubEnv('ATLAS_E2E', '');
        expect(isTestRun()).toBe(false);
    });
});

describe('blockedAddress', () => {
    it('a) refuses metadata, link-local, unspecified and multicast even with loopback allowed', () => {
        const refused: Record<string, string> = {
            '169.254.169.254': 'link-local',
            'fe80::1': 'link-local',
            '0.0.0.0': 'unspecified',
            '::': 'unspecified',
            '224.0.0.1': 'multicast',
            'ff02::1': 'multicast',
            '::ffff:169.254.169.254': 'link-local',
            '255.255.255.255': 'broadcast',
            'fd00:ec2::254': 'cloud metadata',
            '100.100.100.200': 'cloud metadata',
        };
        for (const [ip, why] of Object.entries(refused)) expect(blockedAddress(ip, true), ip).toBe(why);
        for (const ip of ['10.1.2.3', '192.168.1.10', '172.16.0.5', 'fd00::1', '2606:4700::1111']) expect(blockedAddress(ip, true), ip).toBeNull();
    });

    it('b) loopback only when allowed', () => {
        expect(blockedAddress('127.0.0.1', false)).toBe('loopback');
        expect(blockedAddress('::1', true)).toBeNull();
        expect(blockedAddress('[::1]', false)).toBe('loopback');
        expect(blockedAddress('::ffff:127.0.0.1', true)).toBeNull();
    });

    it('strict (a member’s own webhook): also refuses RFC 1918, fc00::/7 and CGNAT, still allows loopback on a test run', () => {
        for (const ip of ['10.1.2.3', '192.168.1.10', '172.16.0.5', '100.64.0.1', 'fd00::1', '::ffff:10.0.0.1']) expect(blockedAddress(ip, true, false), ip).toBe('private');
        expect(blockedAddress('169.254.169.254', true, false)).toBe('link-local');
        expect(blockedAddress('127.0.0.1', true, false)).toBeNull();
        expect(blockedAddress('2606:4700::1111', true, false)).toBeNull();
    });

    it('refuses a zone ID and anything that is not a bare IP', () => {
        expect(blockedAddress('fe80::1%eth0', true)).toBe('zone ID');
        expect(blockedAddress('example.com', true)).toBe('not an IP address');
    });
});

describe('guardedLookup', () => {
    it('c) under NODE_ENV=production, localhost resolves to loopback and is refused (single and all forms)', async () => {
        production();
        expect((await lookupErr('localhost', {}))?.message).toMatch(/localhost resolves to (127\.0\.0\.1|::1) \(loopback\)/);
        expect((await lookupErr('localhost', { all: true }))?.message).toMatch(/localhost resolves to (127\.0\.0\.1|::1) \(loopback\)/);
    });

    it('allows loopback on a test run and passes an allowed answer through', async () => {
        vi.stubEnv('NODE_ENV', 'test');
        expect(await lookupErr('localhost', {})).toBeNull();
        dnsAnswer.value = [{ address: '10.1.2.3', family: 4 }];
        expect(await lookupErr('siem.corp', { all: true })).toBeNull();
    });

    it('refuses a resolver answering a 6to4 or Teredo loopback, and any one bad address of several', async () => {
        production();
        dnsAnswer.value = '2002:7f00:1::1';
        expect((await lookupErr('evil.example', {}))?.message).toBe('evil.example resolves to 2002:7f00:1::1 (loopback), which Atlas does not send to');
        dnsAnswer.value = '2001:0:1:2:0:0:80ff:fffe';
        expect((await lookupErr('evil.example', {}))?.message).toMatch(/\(loopback\)/);
        dnsAnswer.value = [
            { address: '10.1.2.3', family: 4 },
            { address: '169.254.169.254', family: 4 },
        ];
        expect((await lookupErr('evil.example', { all: true }))?.message).toMatch(/169\.254\.169\.254 \(link-local\)/);
    });

    it('passes a DNS failure through', async () => {
        const err = await lookupErr('no-such-host.invalid', {});
        expect(err).toBeInstanceOf(Error);
        expect(err?.message).not.toMatch(/Atlas does not send/);
    });
});

describe('assertOutboundHost', () => {
    it('d) a refused IP literal is a 400 ApiError', () => {
        expect(() => assertOutboundHost('169.254.169.254')).toThrow(expect.objectContaining({ status: 400 }));
        expect(() => assertOutboundHost('169.254.169.254')).toThrow('169.254.169.254 is link-local, which Atlas does not send to');
    });

    it('F2/F3: every loopback spelling and IPv4-in-IPv6 form is refused under production', () => {
        production();
        const refused = [
            '127.0.0.1',
            '::ffff:7f00:1',
            '[::1]',
            '::127.0.0.1',
            '64:ff9b::a9fe:a9fe',
            '2130706433',
            '0177.0.0.1',
            '0x7f.1',
            '255.255.255.255',
            // Fix round: cloud metadata, SIIT, 6to4, Teredo, local NAT64 at /96 and /48.
            'fd00:ec2::254',
            '100.100.100.200',
            '::ffff:100.100.100.200',
            '::ffff:0:7f00:1',
            '::ffff:0:127.0.0.1',
            '2002:7f00:1::1',
            '2002:a9fe:a9fe::1',
            '2001:0:1:2:0:0:80ff:fffe',
            '64:ff9b:1::7f00:1',
            '64:ff9b:1:7f00:1::',
        ];
        for (const h of refused) expect(() => assertOutboundHost(h), h).toThrow(/which Atlas does not send to/);
    });

    it('allows private, 6to4 of private, NAT64 zero padding and public addresses, returning them canonical', () => {
        production();
        for (const h of ['2002:a01:203::1', '64:ff9b:1::808:808', '2606:4700::1111', 'fd00::1', '10.1.2.3']) expect(assertOutboundHost(h), h).toBe(h);
        expect(assertOutboundHost(' Logs.Corp ')).toBe('logs.corp');
        expect(assertOutboundHost('[FD00::1]')).toBe('fd00::1');
    });

    it('returns the canonical host on a test run (2130706433 -> 127.0.0.1)', () => {
        vi.stubEnv('NODE_ENV', 'test');
        expect(assertOutboundHost('2130706433')).toBe('127.0.0.1');
        expect(assertOutboundHost('0x7f.1')).toBe('127.0.0.1');
        expect(assertOutboundHost('[::1]')).toBe('::1');
    });

    it('refuses a zone, an escape, and malformed hosts', () => {
        expect(() => assertOutboundHost('fe80::1%eth0')).toThrow(/zone ID or an escape/);
        expect(() => assertOutboundHost('127%2e0.0.1')).toThrow(/zone ID or an escape/);
        for (const h of ['', ' ', 'a b', 'h/x', 'h\\x', 'u@h', 'h?x', 'h#x']) expect(() => assertOutboundHost(h), JSON.stringify(h)).toThrow(/is not a host name or IP address/);
        expect(() => assertOutboundHost('exa mple')).toThrow(expect.objectContaining({ status: 400 }));
        expect(() => assertOutboundHost('a..b:c')).toThrow(/is not a host name or IP address/);
    });
});
