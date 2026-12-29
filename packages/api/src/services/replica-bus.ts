// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import pg from 'pg';
import { loadConfig } from '../config.js';
import { decrypt, encrypt } from './crypto.js';
import { liveReplicaIds, replicaId } from './replica.js';

// Replicas talk through Postgres LISTEN/NOTIFY on one dedicated connection per
// replica, which both listens and sends: one connection and one promise chain
// keep a replica's messages in order. A message is cut into frames under the
// 8000-byte NOTIFY limit. A broadcast is base64 JSON (SSE events carry no
// secrets); a directed message is encrypted with the master key, because it
// carries job payloads and a NOTIFY can land in a Postgres statement log.
// Delivery is best effort: while the connection is down, sends are dropped.

export type BusMessage = { t: string } & Record<string, unknown>;
// `from` is the sender's own claim in the frame header, unauthenticated: never authorise on it.
type Handler = (msg: BusMessage, from: string) => void | Promise<void>;

export const BUS_ALL = 'atlas_bus';
export const busChannel = (replica: string): string => `atlas_bus_${replica}`;

const CHUNK = 7000;
// Short: /api/ready reports the bus, so a long backoff after a DB blip keeps every replica out of the balancer.
const MAX_BACKOFF_MS = 5_000;

export const busHooks: { reconnected: Array<() => void> } = { reconnected: [] };

const handlers = new Map<string, Handler>();
let client: pg.Client | null = null;
let connected = false;
let started = false;
let seq = 0;
let chain: Promise<void> = Promise.resolve();
let queued = 0;
let notifies = 0;
let reconnectTimer: NodeJS.Timeout | null = null;
let backoffMs = 1_000;

export function encodeFrames(sender: string, seq: number, body: string): string[] {
    const n = Math.max(1, Math.ceil(body.length / CHUNK));
    const s = seq.toString(36);
    return Array.from({ length: n }, (_, i) => `${sender}:${s}:${i}:${n}:${body.slice(i * CHUNK, (i + 1) * CHUNK)}`);
}

/** Per sender, keeps the message being built; frame 0 or a new seq starts over. */
export function createAssembler(): (frame: string) => { from: string; body: string } | null {
    const building = new Map<string, { seq: string; parts: string[] }>();
    return (frame) => {
        const m = /^([^:]+):([^:]+):(\d+):(\d+):/.exec(frame);
        if (!m) return null;
        const [head, from = '', s = '', iStr = '', nStr = ''] = m;
        const i = Number(iStr);
        const n = Number(nStr);
        let cur = building.get(from);
        if (i === 0 || cur?.seq !== s) {
            cur = { seq: s, parts: [] };
            building.set(from, cur);
        }
        if (cur.parts.length !== i) {
            building.delete(from);
            return null;
        }
        cur.parts.push(frame.slice(head.length));
        if (cur.parts.length < n) return null;
        building.delete(from);
        return { from, body: cur.parts.join('') };
    };
}

export function onBus(t: string, handler: Handler): void {
    handlers.set(t, handler);
}

export function busConnected(): boolean {
    return connected;
}

// ponytail: the send chain is an unbounded in-memory queue; a slow or stalled database grows it
// with every broadcast (each SSE event is one). Cap it (drop oldest, count drops) if memory shows it.
function send(channel: string, body: string): void {
    if (!started) return;
    const frames = encodeFrames(replicaId(), seq++, body);
    queued++;
    chain = chain.then(async () => {
        try {
            const c = client;
            if (!c || !connected) return;
            for (const f of frames) {
                await c.query('select pg_notify($1, $2)', [channel, f]);
                notifies++;
            }
        } catch (err) {
            console.warn(`[bus] send failed: ${(err as Error).message}`);
        } finally {
            queued--;
        }
    });
}

/** `queue` = sends enqueued and not yet finished; `notifies` = lifetime pg_notify frames sent. */
export function busStats(): { queue: number; notifies: number; connected: boolean } {
    return { queue: queued, notifies, connected };
}

export function busBroadcast(msg: BusMessage): void {
    if (liveReplicaIds().length <= 1) return;
    send(BUS_ALL, Buffer.from(JSON.stringify(msg), 'utf8').toString('base64'));
}

export function busSendTo(replica: string, msg: BusMessage): void {
    if (!started) return;
    send(busChannel(replica), encrypt(JSON.stringify(msg)));
}

function deliver(from: string, json: string): void {
    const msg = JSON.parse(json) as BusMessage;
    const handler = handlers.get(msg.t);
    if (!handler) return;
    Promise.resolve(handler(msg, from)).catch((err: unknown) => {
        console.warn(`[bus] ${msg.t} handler for message from ${from} failed: ${(err as Error).message}`);
    });
}

async function connect(): Promise<void> {
    const me = replicaId();
    const c = new pg.Client({
        connectionString: loadConfig().databaseUrl,
        application_name: 'atlas-bus',
        // A half-open LISTEN connection otherwise goes silent without an error.
        keepAlive: true,
    });
    const assemble = { [BUS_ALL]: createAssembler(), [busChannel(me)]: createAssembler() };
    c.on('notification', (n) => {
        if (!n.payload || n.payload.startsWith(`${me}:`)) return;
        const take = assemble[n.channel];
        const got = take?.(n.payload);
        if (!got) return;
        try {
            deliver(got.from, n.channel === BUS_ALL ? Buffer.from(got.body, 'base64').toString('utf8') : decrypt(got.body));
        } catch (err) {
            console.warn(`[bus] message from ${got.from} failed: ${(err as Error).message}`);
        }
    });
    const lost = (): void => {
        if (client !== c) return;
        client = null;
        connected = false;
        c.end().catch(() => undefined);
        scheduleReconnect();
    };
    c.on('error', (err) => {
        console.warn(`[bus] connection lost: ${err.message}`);
        lost();
    });
    c.on('end', lost);
    client = c;
    try {
        await c.connect();
        await c.query(`LISTEN ${BUS_ALL}`);
        await c.query(`LISTEN ${busChannel(me)}`);
    } catch (err) {
        if (client === c) {
            client = null;
            c.end().catch(() => undefined);
        }
        throw err;
    }
    connected = true;
    backoffMs = 1_000;
}

function scheduleReconnect(): void {
    if (!started || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!started) return;
        connect().then(
            () => {
                for (const hook of busHooks.reconnected) {
                    try {
                        hook();
                    } catch (err) {
                        console.warn(`[bus] reconnected hook failed: ${(err as Error).message}`);
                    }
                }
            },
            (err: unknown) => {
                console.warn(`[bus] reconnect failed: ${(err as Error).message}`);
                backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
                scheduleReconnect();
            },
        );
    }, backoffMs);
    reconnectTimer.unref();
}

export async function startBus(): Promise<void> {
    started = true;
    try {
        await connect();
    } catch (err) {
        started = false;
        throw err;
    }
}

export async function stopBus(): Promise<void> {
    started = false;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    await chain;
    const c = client;
    client = null;
    connected = false;
    await c?.end();
}
