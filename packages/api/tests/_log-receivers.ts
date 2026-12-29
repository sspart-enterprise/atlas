// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// In-process log-sink receivers for the W8 tests (ADR 0045): a TLS key pair
// made by the openssl CLI (nothing private is committed), a signed-webhook
// receiver and an RFC 5425 octet-counted syslog receiver. Both listen on
// port 0 unless told otherwise.
import { execFileSync } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTlsServer, type Server as TlsServer, type TLSSocket } from 'node:tls';

export interface TlsPair {
    cert: string;
    key: string;
}

/** A self-signed, CA-capable cert for CN localhost with SANs 127.0.0.1 and localhost. */
export function makeTlsPair(cn = 'localhost', sans = 'IP:127.0.0.1,DNS:localhost'): TlsPair {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-tls-'));
    try {
        const cfg = join(dir, 'req.cnf');
        writeFileSync(
            cfg,
            [
                '[req]',
                'distinguished_name = dn',
                'prompt = no',
                '[dn]',
                `CN = ${cn}`,
                '[v3]',
                `subjectAltName = ${sans}`,
                'basicConstraints = critical,CA:TRUE',
                'keyUsage = critical,digitalSignature,keyEncipherment,keyCertSign',
                'extendedKeyUsage = serverAuth',
            ].join('\n'),
        );
        execFileSync(
            'openssl',
            ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-config', cfg, '-extensions', 'v3'],
            { stdio: 'ignore' },
        );
        return { cert: readFileSync(join(dir, 'c.pem'), 'utf8'), key: readFileSync(join(dir, 'k.pem'), 'utf8') };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

interface WebhookDelivery {
    delivery: string | undefined;
    events: Array<Record<string, unknown>>;
    signatureOk: boolean;
}

/** What the webhook answers the nth (0-based) request: a status, 'hang' (never answers), or a handler that answers itself. */
type Respond = (n: number, req: IncomingMessage, res: ServerResponse) => number | 'hang' | void;

export interface FakeWebhook {
    port: number;
    url: string;
    deliveries: WebhookDelivery[];
    /** Every request seen, verified or not. */
    requests: number;
    /** End every hung response. */
    release(): void;
    close(): Promise<void>;
}

/** Verifies `X-Atlas-Signature` (`t=<unix>,v1=<hmac(secret, t + "." + body)>`, |now - t| <= 300 s); a bad one is a 401. */
export async function startFakeWebhook(o: { secret: string; tls: TlsPair; respond?: Respond; port?: number }): Promise<FakeWebhook> {
    const deliveries: WebhookDelivery[] = [];
    const hung: ServerResponse[] = [];
    let requests = 0;
    const server: HttpsServer = createHttpsServer({ cert: o.tls.cert, key: o.tls.key }, (req, res) => {
        const n = requests++;
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(req.headers['x-atlas-signature'] ?? ''));
            let signatureOk = false;
            if (m && Math.abs(Date.now() / 1000 - Number(m[1])) <= 300) {
                const want = Buffer.from(createHmac('sha256', o.secret).update(`${m[1]}.${body}`).digest('hex'));
                const got = Buffer.from(m[2] ?? '');
                signatureOk = want.length === got.length && timingSafeEqual(want, got);
            }
            if (!signatureOk) {
                res.writeHead(401).end('bad signature');
                return;
            }
            const delivery = req.headers['x-atlas-delivery'];
            deliveries.push({ delivery: Array.isArray(delivery) ? delivery[0] : delivery, events: JSON.parse(body) as WebhookDelivery['events'], signatureOk });
            const answer = o.respond ? o.respond(n, req, res) : 200;
            if (answer === 'hang') hung.push(res);
            else if (typeof answer === 'number') res.writeHead(answer).end();
        });
    });
    await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    return {
        port,
        url: `https://127.0.0.1:${port}/in`,
        deliveries,
        get requests() {
            return requests;
        },
        release: () => {
            for (const r of hung.splice(0)) r.writeHead(200).end();
        },
        close: async () => {
            for (const r of hung.splice(0)) r.destroy();
            server.closeAllConnections();
            await new Promise<void>((r) => server.close(() => r()));
        },
    };
}

export interface FakeSyslog {
    port: number;
    /** Each frame's SYSLOG-MSG, reassembled by byte count across chunk boundaries. */
    frames: string[];
    /** Connections accepted. */
    connections: number;
    close(): Promise<void>;
}

/**
 * RFC 5425 receiver. `mode`: 'close' (default) closes when the sender ends;
 * 'linger' keeps its side open (allowHalfOpen) and never closes; 'reset'
 * resets the TCP connection 100 ms after it opens, inside the sender's grace.
 */
export async function startFakeSyslog(o: { tls: TlsPair; mode?: 'close' | 'linger' | 'reset'; port?: number }): Promise<FakeSyslog> {
    const frames: string[] = [];
    const sockets = new Set<TLSSocket>();
    let connections = 0;
    const mode = o.mode ?? 'close';
    const server: TlsServer = createTlsServer({ cert: o.tls.cert, key: o.tls.key, allowHalfOpen: mode !== 'close' }, (socket) => {
        connections++;
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => undefined);
        if (mode === 'reset') return;
        let buf = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            for (;;) {
                const sp = buf.indexOf(0x20);
                if (sp < 0) return;
                const len = Number(buf.subarray(0, sp).toString('ascii'));
                if (buf.length < sp + 1 + len) return;
                frames.push(buf.subarray(sp + 1, sp + 1 + len).toString('utf8'));
                buf = buf.subarray(sp + 1 + len);
            }
        });
    });
    // A TLS socket has no TCP handle of its own: the RST goes out on the raw connection.
    if (mode === 'reset') server.on('connection', (raw: Socket) => setTimeout(() => raw.destroyed || raw.resetAndDestroy(), 100));
    await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', r));
    return {
        port: (server.address() as AddressInfo).port,
        frames,
        get connections() {
            return connections;
        },
        close: async () => {
            for (const s of sockets) s.destroy();
            await new Promise<void>((r) => server.close(() => r()));
        },
    };
}
