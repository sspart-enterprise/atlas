// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { lookup } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { ApiError } from '../utils/errors.js';
import { isTestRun } from './git-providers/host-env.js';

// ADR 0045 Decision 6 — where a log sink may send. RFC 1918 and fc00::/7 stay
// allowed (an on-prem SIEM lives there); these never are. Loopback only on a
// test run (host-env.ts's rule, never NODE_ENV=production): the e2e fakes.

function subnets(...nets: Array<[string, number]>): BlockList {
    const list = new BlockList();
    for (const [net, prefix] of nets) list.addSubnet(net, prefix, net.includes(':') ? 'ipv6' : 'ipv4');
    return list;
}

// Order matters: ::1 and :: sit inside ::/96, so their own reason wins.
const RULES: Array<[reason: string, list: BlockList]> = [
    // Inside ranges otherwise allowed (fc00::/7; CGNAT): AWS IMDS over IPv6, Alibaba Cloud's metadata service.
    ['cloud metadata', subnets(['fd00:ec2::254', 128], ['100.100.100.200', 32])],
    ['loopback', subnets(['127.0.0.0', 8], ['::1', 128])],
    ['link-local', subnets(['169.254.0.0', 16], ['fe80::', 10])],
    ['unspecified', subnets(['0.0.0.0', 8], ['::', 128])],
    ['multicast', subnets(['224.0.0.0', 4], ['ff00::', 8])],
    ['broadcast', subnets(['255.255.255.255', 32])],
    ['IPv4-compatible', subnets(['::', 96])],
];

// Allowed for an org admin's log sink, never for a member's own webhook (strict).
const PRIVATE = subnets(['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['fc00::', 7]);

function ruleFor(addr: string, type: 'ipv4' | 'ipv6', allowLoopback: boolean, allowPrivate: boolean): string | null {
    for (const [reason, list] of RULES) {
        if (list.check(addr, type)) return reason === 'loopback' && allowLoopback ? null : reason;
    }
    return !allowPrivate && PRIVATE.check(addr, type) ? 'private' : null;
}

/** The 16 bytes of a canonical (WHATWG-printed, all-hex) IPv6 address. */
function v6Bytes(addr: string): number[] {
    const [head = '', tail] = addr.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t];
    return groups.flatMap((g) => {
        const n = parseInt(g, 16);
        return [n >> 8, n & 255];
    });
}

// RFC 6052 §2.2: where the IPv4 octets sit for a /48, /56, /64 and /96 NAT64 prefix (octet 8 is always skipped).
const NAT64_AT = [
    [6, 7, 9, 10],
    [7, 9, 10, 11],
    [9, 10, 11, 12],
    [12, 13, 14, 15],
];

/**
 * Every IPv4 address `b` may carry, each of which must pass on its own: the
 * network can deliver to it. Mapped ::ffff:0:0/96, SIIT ::ffff:0:0:0/96, NAT64
 * 64:ff9b::/96 and the local-use 64:ff9b:1::/48 (any RFC 6052 length, since the
 * operator's is unknown, so every position is checked), 6to4 2002::/16, and Teredo 2001::/32 (the client
 * address is the last 32 bits inverted).
 */
function embeddedV4(b: number[]): string[] {
    const v4 = (at: number[], flip = 0) => at.map((i) => ((b[i] ?? 0) ^ flip) & 255).join('.');
    const g = (i: number) => ((b[2 * i] ?? 0) << 8) | (b[2 * i + 1] ?? 0);
    const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
    const last = [12, 13, 14, 15];
    const out: string[] = [];
    if (zero(0, 10) && g(5) === 0xffff) out.push(v4(last));
    if (zero(0, 8) && g(4) === 0xffff && g(5) === 0) out.push(v4(last));
    if (g(0) === 0x64 && g(1) === 0xff9b && zero(4, 12)) out.push(v4(last));
    // 0.0.0.0/8 here is the zero padding of a position the prefix does not use (a translator never dials it), not an address.
    if (g(0) === 0x64 && g(1) === 0xff9b && g(2) === 1) out.push(...NAT64_AT.map((at) => v4(at)).filter((a) => !a.startsWith('0.')));
    if (g(0) === 0x2002) out.push(v4([2, 3, 4, 5]));
    if (g(0) === 0x2001 && g(1) === 0) out.push(v4(last, 255));
    return out;
}

/** Why Atlas refuses to send to `ip` (`loopback`, `link-local`, …), or null when it may. Anything that is not a bare IP is refused. */
export function blockedAddress(ip: string, allowLoopback: boolean, allowPrivate = true): string | null {
    let addr = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip;
    // isIP accepts `fe80::1%eth0`; a zone names an interface, not a host.
    if (addr.includes('%')) return 'zone ID';
    const family = isIP(addr);
    if (family === 0) return 'not an IP address';
    if (family === 4) return ruleFor(addr, 'ipv4', allowLoopback, allowPrivate);
    // WHATWG URL canonicalises (lower case, compressed, dotted tail → hex), so one parser sees every spelling.
    addr = new URL(`https://[${addr}]`).hostname.slice(1, -1);
    for (const inner of embeddedV4(v6Bytes(addr))) {
        const reason = ruleFor(inner, 'ipv4', allowLoopback, allowPrivate);
        if (reason) return reason;
    }
    return ruleFor(addr, 'ipv6', allowLoopback, allowPrivate);
}

/** `dns.lookup` that fails when any resolved address is refused. On the agent/socket it is the connect-time check, so a rebinding DNS answer can't slip in between check and connect. */
export function guardedLookupFor(allowPrivate: boolean): LookupFunction {
    return (hostname, options, callback) => {
        lookup(hostname, options, (err, address, family) => {
            if (err) return callback(err, address, family);
            const allowLoopback = isTestRun();
            for (const ip of typeof address === 'string' ? [address] : address.map((a) => a.address)) {
                const reason = blockedAddress(ip, allowLoopback, allowPrivate);
                if (reason) return callback(new Error(`${hostname} resolves to ${ip} (${reason}), which Atlas does not send to`), address, family);
            }
            callback(null, address, family);
        });
    };
}
export const guardedLookup = guardedLookupFor(true);

/**
 * The host as Atlas will dial it (decimal / octal / hex IPv4 and IPv6 spellings
 * canonicalised, brackets stripped); throws a 400 for a malformed host, a zone
 * ID, or an IP literal `blockedAddress` refuses. Run at save and before every
 * connect: Node skips `lookup` for an IP literal, so this is its only check.
 */
export function assertOutboundHost(host: string, allowPrivate = true): string {
    const bad = (why: string) => new ApiError('validation_error', `${host} ${why}`, 400);
    let h = host.trim();
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
    if (h.includes('%')) throw bad('has a zone ID or an escape, which Atlas does not send to');
    if (h === '' || /[\s/\\@?#]/.test(h)) throw bad('is not a host name or IP address');
    let norm: string;
    try {
        norm = new URL(`https://${h.includes(':') ? `[${h}]` : h}`).hostname;
    } catch {
        throw bad('is not a host name or IP address');
    }
    if (norm.startsWith('[')) norm = norm.slice(1, -1);
    if (isIP(norm)) {
        const reason = blockedAddress(norm, isTestRun(), allowPrivate);
        if (reason) throw bad(`is ${reason}, which Atlas does not send to`);
    }
    return norm;
}
