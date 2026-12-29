// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createHmac, randomUUID, X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import type { IAuditEvent } from '@atlas/shared';
import { assertOutboundHost, guardedLookup } from './outbound-guard.js';
import { TRANSPORT_TIMEOUT_MS } from './transports/types.js';

// ADR 0045 Decision 9 — the webhook sink: a signed JSON array POSTed over
// HTTPS. The caller decrypts `secret` (log_sinks.secret_enc) just before the
// call; it goes into the HMAC only, never into an error or a log line.

export type DeliveryResult = { ok: true } | { ok: false; rejected: boolean; error: string };

// Enough for a receiver's error text; a bigger body is the receiver's problem, not a reason to buffer it (F5).
const MAX_RESPONSE_BYTES = 1024;
// The receiver refused this batch's content: retrying the same bytes cannot help.
const REJECTED_STATUSES = new Set([400, 413, 422]);

/** `t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`, the X-Atlas-Signature value. */
export function signBody(secret: string, body: string, t: number): string {
    return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

const CERT_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/** Every certificate in the pinned CA PEM, each parsed by X509Certificate; throws when any block (or anything else in the text) is not one (F27). */
export function caCerts(pem: string): string[] {
    const blocks = pem.match(CERT_BLOCK) ?? [];
    // Only whitespace may sit outside the blocks, and no other BEGIN (a private key) inside one.
    if (blocks.length === 0 || pem.replace(CERT_BLOCK, '').trim() !== '' || blocks.length !== (pem.match(/-----BEGIN /g) ?? []).length) {
        throw new Error('the CA certificate must be PEM CERTIFICATE blocks only');
    }
    try {
        return blocks.map((b) => new X509Certificate(b).toString());
    } catch {
        throw new Error('the CA certificate does not parse');
    }
}

/**
 * ≤200 printable characters of text that may come from the receiver (its body,
 * or a TLS error naming its certificate's SANs) (F23). Control, format (bidi
 * overrides) and line/paragraph separators become spaces; the cut never splits
 * a surrogate pair.
 */
export function clampError(text: string): string {
    return Array.from(text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim())
        .slice(0, 200)
        .join('')
        .trim();
}

/** Status plus the receiver's answer, clamped. */
function httpError(status: number, body: string): string {
    const text = clampError(body);
    return text ? `HTTP ${status}: ${text}` : `HTTP ${status}`;
}

/** POST `events` to the sink. Never throws. 2xx → ok; 400/413/422 → rejected (dead-letter); anything else, a 3xx, a refused address or the deadline → a retryable failure. */
export async function postWebhook(
    target: { url: string; secret: string; ca_pem: string | null },
    events: IAuditEvent[],
    o: { deliveryId?: string; timeoutMs?: number } = {},
): Promise<DeliveryResult> {
    const fail = (error: string): DeliveryResult => ({ ok: false, rejected: false, error });
    const timeoutMs = o.timeoutMs ?? TRANSPORT_TIMEOUT_MS;
    let url: URL;
    let hostname: string;
    let ca: string[] | undefined;
    try {
        url = new URL(target.url);
        // The schema already refuses these; a stored row is re-checked because it is about to leave the building.
        if (url.protocol !== 'https:' || url.username || url.password) return fail('the webhook URL must be https:// with no credentials');
        // Node skips `lookup` for an IP literal, so a literal host is checked here; a name is checked by guardedLookup.
        hostname = assertOutboundHost(url.hostname);
        ca = target.ca_pem ? caCerts(target.ca_pem) : undefined;
    } catch (err) {
        return fail(clampError((err as Error).message));
    }
    const body = JSON.stringify(events);
    const signature = signBody(target.secret, body, Math.floor(Date.now() / 1000));

    return new Promise<DeliveryResult>((resolve) => {
        // One deadline for the whole attempt (connect, TLS, response): a socket-idle
        // timer would let a slow-drip receiver hold the sink's lock forever (F5).
        const signal = AbortSignal.timeout(timeoutMs);
        const errorText = (err: Error) => (signal.aborted ? `timed out after ${timeoutMs} ms` : clampError(err.message));
        let settled = false;
        const settle = (r: DeliveryResult) => {
            if (!settled) {
                settled = true;
                resolve(r);
            }
        };
        const finish = (r: DeliveryResult) => {
            settle(r);
            req.destroy();
        };
        const req = request(
            {
                hostname,
                port: url.port || 443,
                path: `${url.pathname}${url.search}`,
                method: 'POST',
                lookup: guardedLookup,
                // No pooled socket: every attempt connects through guardedLookup afresh.
                agent: false,
                signal,
                // Replaces the default roots. TLS verification itself is never relaxed (F27).
                ...(ca ? { ca } : {}),
                headers: {
                    'content-type': 'application/json',
                    'content-length': Buffer.byteLength(body),
                    'user-agent': 'atlas-log-sink',
                    'X-Atlas-Signature': signature,
                    'X-Atlas-Delivery': o.deliveryId ?? randomUUID(),
                },
            },
            (res) => {
                const status = res.statusCode ?? 0;
                // Never followed: the Location could name any host, past this guard.
                if (status >= 300 && status < 400) return finish(fail(`redirects are not followed (HTTP ${status})`));
                // The status is the receiver's verdict: a 2xx body that never ends must not fail the attempt (M4).
                // The body is still read below, best-effort, until it ends, hits 1 KiB or the deadline aborts it.
                if (status >= 200 && status < 300) settle({ ok: true });
                const chunks: Buffer[] = [];
                let size = 0;
                const done = () => {
                    if (status >= 200 && status < 300) return finish({ ok: true });
                    const error = httpError(status, Buffer.concat(chunks).subarray(0, MAX_RESPONSE_BYTES).toString('utf8'));
                    finish({ ok: false, rejected: REJECTED_STATUSES.has(status), error });
                };
                res.on('data', (chunk: Buffer) => {
                    chunks.push(chunk);
                    size += chunk.length;
                    if (size >= MAX_RESPONSE_BYTES) done();
                });
                res.on('end', done);
                res.on('error', (err) => finish(fail(errorText(err))));
                res.on('close', () => finish(fail(errorText(new Error('the connection closed before the response ended')))));
            },
        );
        req.on('error', (err) => finish(fail(errorText(err))));
        req.end(body);
    });
}
