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
    ['loopback', subnets(['127.0.0.0', 8], ['::1', 128])],
    ['link-local', subnets(['169.254.0.0', 16], ['fe80::', 10])],
    ['unspecified', subnets(['0.0.0.0', 8], ['::', 128])],
    ['multicast', subnets(['224.0.0.0', 4], ['ff00::', 8])],
    ['broadcast', subnets(['255.255.255.255', 32])],
    ['IPv4-compatible', subnets(['::', 96])],
];

// An IPv4 address carried in IPv6 (mapped ::ffff:0:0/96, NAT64 64:ff9b::/96),
// as the canonical form prints it: the last two groups in hex.
const EMBEDDED_V4 = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

/** Why Atlas refuses to send to `ip` (`loopback`, `link-local`, …), or null when it may. Anything that is not a bare IP is refused. */
function blockedAddress(ip: string, allowLoopback: boolean): string | null {
    let addr = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip;
    // isIP accepts `fe80::1%eth0`; a zone names an interface, not a host.
    if (addr.includes('%')) return 'zone ID';
    const family = isIP(addr);
    if (family === 0) return 'not an IP address';
    if (family === 6) {
        // WHATWG URL canonicalises (lower case, compressed, dotted tail → hex), so one regex sees every spelling.
        addr = new URL(`https://[${addr}]`).hostname.slice(1, -1);
        const m = EMBEDDED_V4.exec(addr);
        if (m) {
            const hi = parseInt(m[1] ?? '0', 16);
            const lo = parseInt(m[2] ?? '0', 16);
            addr = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
        }
    }
    const type = isIP(addr) === 4 ? 'ipv4' : 'ipv6';
    for (const [reason, list] of RULES) {
        if (list.check(addr, type)) return reason === 'loopback' && allowLoopback ? null : reason;
    }
    return null;
}

/** `dns.lookup` that fails when any resolved address is refused. On the agent/socket it is the connect-time check, so a rebinding DNS answer can't slip in between check and connect. */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, options, (err, address, family) => {
        if (err) return callback(err, address, family);
        const allowLoopback = isTestRun();
        for (const ip of typeof address === 'string' ? [address] : address.map((a) => a.address)) {
            const reason = blockedAddress(ip, allowLoopback);
            if (reason) return callback(new Error(`${hostname} resolves to ${ip} (${reason}), which Atlas does not send to`), address, family);
        }
        callback(null, address, family);
    });
};

/**
 * The host as Atlas will dial it (decimal / octal / hex IPv4 and IPv6 spellings
 * canonicalised, brackets stripped); throws a 400 for a malformed host, a zone
 * ID, or an IP literal `blockedAddress` refuses. Run at save and before every
 * connect: Node skips `lookup` for an IP literal, so this is its only check.
 */
export function assertOutboundHost(host: string): string {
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
        const reason = blockedAddress(norm, isTestRun());
        if (reason) throw bad(`is ${reason}, which Atlas does not send to`);
    }
    return norm;
}
