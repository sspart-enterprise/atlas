// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { isIP } from 'node:net';
import { hostname as osHostname } from 'node:os';
import { connect } from 'node:tls';
import type { IAuditEvent } from '@atlas/shared';
import { caCerts, clampError, type DeliveryResult } from './log-sink-webhook.js';
import { assertOutboundHost, guardedLookup } from './outbound-guard.js';
import { TRANSPORT_TIMEOUT_MS } from './transports/types.js';

// ADR 0045 Decision 8 — the syslog sink: RFC 5424 messages over TLS with
// RFC 5425 octet counting. Every field a user can influence is neutralised
// (F6) so an audit row can never forge a second message or SD element.

// PRI 110 = facility 13 (log audit) × 8 + severity 6 (informational).
const PRI = '<110>1';
// 32473 is the IANA example enterprise number RFC 5424 reserves for documentation.
const SD_ID = 'atlas@32473';
/**
 * After every frame is flushed, how long a receiver that keeps the connection
 * open has to object before the batch counts as delivered. At least once is
 * accepted (F9); receivers dedupe on the event id.
 */
const ACCEPT_GRACE_MS = 2_000;

/** A header field as RFC 5424 PRINTUSASCII (33–126), cut to `max`; `-` (NILVALUE) when nothing printable is left. */
function headerField(value: string, max: number): string {
    return value.replace(/[^\x21-\x7e]/g, '').slice(0, max) || '-';
}

/** An SD-PARAM value: `\ " ]` escaped (§6.3.3), control characters as `\uXXXX` text so CR/LF can't end the message. */
function sdValue(value: string): string {
    return value.replace(/[\\"\]]/g, '\\$&').replace(/\p{Cc}/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function syslogMessage(e: IAuditEvent, hostname: string): string {
    const msgId = /^[\x21-\x7e]{1,32}$/.test(e.action) ? e.action : '-';
    const target = e.target_type === null && e.target_id === null ? null : `${e.target_type ?? '-'}:${e.target_id ?? '-'}`;
    // A null param is omitted rather than printed as `null` (F6).
    const params = Object.entries({ id: e.id, user: e.user_id, target })
        .filter((p): p is [string, string] => p[1] !== null)
        .map(([k, v]) => `${k}="${sdValue(v)}"`)
        .join(' ');
    // JSON.stringify escapes C0 but leaves DEL and C1 raw; inside JSON strings `\uXXXX` keeps it valid JSON.
    const msg = JSON.stringify(e).replace(/\p{Cc}/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    return `${PRI} ${headerField(e.created_at, 32)} ${headerField(hostname, 255)} atlas - ${msgId} [${SD_ID} ${params}] ${msg}`;
}

/** RFC 5425 framing: `MSG-LEN SP SYSLOG-MSG`, where MSG-LEN counts UTF-8 octets, not UTF-16 code units. */
export function syslogFrame(e: IAuditEvent, hostname: string): string {
    const msg = syslogMessage(e, hostname);
    return `${Buffer.byteLength(msg)} ${msg}`;
}

/** Send `events` as one TLS connection's worth of frames. Never throws and never `rejected`: syslog has no per-batch refusal, so every failure is retryable. */
export async function sendSyslog(
    target: { host: string; port: number; ca_pem: string | null },
    events: IAuditEvent[],
    o: { timeoutMs?: number } = {},
): Promise<DeliveryResult> {
    const timeoutMs = o.timeoutMs ?? TRANSPORT_TIMEOUT_MS;
    const fail = (error: string): DeliveryResult => ({ ok: false, rejected: false, error });
    let host: string;
    let ca: string[] | undefined;
    try {
        // Node skips `lookup` for an IP literal, so a literal host is checked here; a name is checked by guardedLookup.
        host = assertOutboundHost(target.host);
        ca = target.ca_pem ? caCerts(target.ca_pem) : undefined;
    } catch (err) {
        return fail(clampError((err as Error).message));
    }
    const hostname = osHostname();
    const payload = events.map((e) => syslogFrame(e, hostname)).join('');

    return new Promise<DeliveryResult>((resolve) => {
        let settled = false;
        let sent = false;
        let grace: NodeJS.Timeout | undefined;
        const finish = (r: DeliveryResult) => {
            if (!settled) {
                settled = true;
                clearTimeout(deadline);
                clearTimeout(grace);
                resolve(r);
            }
            socket.destroy();
        };
        const socket = connect(
            {
                host,
                port: target.port,
                servername: isIP(host) ? undefined : host,
                lookup: guardedLookup,
                // Replaces the default roots. TLS verification itself is never relaxed (F27).
                ...(ca ? { ca } : {}),
            },
            () => socket.end(payload),
        );
        // One deadline for the whole attempt (connect, TLS, write, close): a socket-idle
        // timer would let a slow-reading receiver hold the sink's lock forever (F5).
        // Once every frame is flushed, reaching it counts as delivered, like the grace.
        const deadline = setTimeout(
            () => finish(sent ? { ok: true } : fail(`timed out after ${timeoutMs} ms`)),
            timeoutMs,
        );
        // Delivered = every frame flushed, then the receiver closes or stays quiet for the grace.
        socket.on('finish', () => {
            sent = true;
            grace = setTimeout(() => finish({ ok: true }), ACCEPT_GRACE_MS);
        });
        socket.on('error', (err) => finish(fail(clampError(err.message))));
        socket.on('close', () => finish(sent ? { ok: true } : fail('the connection closed before the batch was sent')));
    });
}
