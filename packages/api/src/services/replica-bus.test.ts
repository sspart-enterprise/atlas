// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createPeer, type Peer } from '../../tests/_peer.js';
import { replicaTimings, startReplica, stopReplica, refreshLive } from './replica.js';
import {
    BUS_ALL,
    busBroadcast,
    busConnected,
    busHooks,
    busSendTo,
    createAssembler,
    encodeFrames,
    onBus,
    startBus,
    stopBus,
    type BusMessage,
} from './replica-bus.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(fn: () => boolean, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!fn()) {
        if (Date.now() > deadline) throw new Error('timed out');
        await sleep(10);
    }
}

async function removeReplicaRow(id: string): Promise<void> {
    await testDb.deleteFrom('api_replicas').where('id', '=', id).execute();
}

const listeners: pg.Client[] = [];
async function rawListen(channel: string): Promise<{ payloads: string[] }> {
    const client = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
    await client.connect();
    listeners.push(client);
    const payloads: string[] = [];
    client.on('notification', (n) => payloads.push(n.payload ?? ''));
    await client.query(`LISTEN "${channel}"`);
    return { payloads };
}

let peer: Peer;
const peers: Peer[] = [];
async function newPeer(): Promise<Peer> {
    const p = await createPeer();
    peers.push(p);
    return p;
}

beforeAll(async () => {
    await truncateAll();
    replicaTimings.beatMs = 3_600_000;
    await startReplica({ onFenced: () => undefined });
    await startBus();
});
beforeEach(async () => {
    peer = await newPeer();
});
afterEach(async () => {
    for (const p of peers.splice(0)) {
        await p.close();
        await removeReplicaRow(p.id);
    }
    for (const c of listeners.splice(0)) await c.end();
    await refreshLive();
});
afterAll(async () => {
    await stopBus();
    await stopReplica();
    await closeTestDb();
});

describe('frames', () => {
    it('split under the NOTIFY limit and reassemble; a new seq drops a half-built message', () => {
        const body = 'a'.repeat(15_000);
        const frames = encodeFrames('s1', 7, body);
        expect(frames).toHaveLength(3);
        const take = createAssembler();
        expect(take(frames[0] as string)).toBeNull();
        const next = encodeFrames('s1', 8, 'short');
        expect(take(next[0] as string)).toEqual({ from: 's1', body: 'short' });
        expect(take(frames[1] as string)).toBeNull();
        expect(take(frames[2] as string)).toBeNull();
        for (const f of frames.slice(0, 2)) expect(take(f)).toBeNull();
        expect(take(frames[2] as string)).toEqual({ from: 's1', body });
    });

    it('drops a frame with no header and a frame that skips ahead', () => {
        const take = createAssembler();
        expect(take('not a frame')).toBeNull();
        const frames = encodeFrames('s2', 1, 'b'.repeat(15_000));
        expect(take(frames[1] as string)).toBeNull();
        expect(take(frames[2] as string)).toBeNull();
    });
});

describe('replica bus', () => {
    it('a) a broadcast reaches another replica', async () => {
        busBroadcast({ t: 'x', n: 1 });
        await until(() => peer.received.length === 1);
        expect(peer.received[0]).toEqual({ t: 'x', n: 1 });
    });

    it('b) a message from another replica reaches the handler with its sender', async () => {
        const got: Array<[BusMessage, string]> = [];
        onBus('y', (m, from) => got.push([m, from]));
        await peer.broadcast({ t: 'y', n: 2 });
        await until(() => got.length === 1);
        expect(got[0]).toEqual([{ t: 'y', n: 2 }, peer.id]);
    });

    it('c) large multi-byte messages arrive whole and a burst keeps its order', async () => {
        const big = '語'.repeat(20_000);
        for (let i = 0; i < 50; i++) busBroadcast({ t: 'x', i, big: i === 25 ? big : '' });
        await until(() => peer.received.length === 50);
        expect(peer.received.map((m) => m['i'])).toEqual([...Array(50).keys()]);
        expect(peer.received[25]?.['big']).toBe(big);
        expect(Math.max(...peer.raw.map((p) => Buffer.byteLength(p)))).toBeLessThan(8000);
    });

    it('d) a directed message goes to that replica only, and never in clear', async () => {
        const other = await newPeer();
        busSendTo(peer.id, { t: 'x', secret: 'hunter2' });
        await until(() => peer.received.length === 1);
        expect(peer.received[0]).toEqual({ t: 'x', secret: 'hunter2' });
        expect(other.received).toEqual([]);
        expect(peer.raw.join('')).not.toContain('hunter2');
    });

    it('d2) a directed message from another replica is decrypted for the handler', async () => {
        const got: BusMessage[] = [];
        onBus('direct', (m) => got.push(m));
        const { replicaId } = await import('./replica.js');
        await peer.sendTo(replicaId(), { t: 'direct', v: 'ok' });
        await until(() => got.length === 1);
        expect(got[0]).toEqual({ t: 'direct', v: 'ok' });
    });

    it('e) a replica alone publishes nothing', async () => {
        await peer.close();
        await removeReplicaRow(peer.id);
        await refreshLive();
        const listener = await rawListen(BUS_ALL);
        busBroadcast({ t: 'x' });
        await sleep(200);
        expect(listener.payloads).toEqual([]);
    });

    it('f) reconnects after its connection is killed and runs the reconnected hooks', async () => {
        const hook = vi.fn();
        busHooks.reconnected.push(hook);
        await sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'atlas-bus' and datname = current_database()`.execute(testDb);
        await until(() => !busConnected());
        await until(() => busConnected(), 10_000);
        expect(hook).toHaveBeenCalledTimes(1);
        busBroadcast({ t: 'x', after: true });
        await until(() => peer.received.some((m) => m['after'] === true));
        busHooks.reconnected.length = 0;
    }, 20_000);

    it('g) a throwing handler does not stop later messages', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        onBus('bad', () => {
            throw new Error('boom');
        });
        const got: BusMessage[] = [];
        onBus('good', (m) => got.push(m));
        await peer.broadcast({ t: 'bad' });
        await peer.broadcast({ t: 'good' });
        await until(() => got.length === 1);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    it('g2) an async handler that rejects is logged with its type and sender', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        onBus('async-bad', async () => {
            throw new Error('later boom');
        });
        await peer.broadcast({ t: 'async-bad' });
        await until(() => warn.mock.calls.some((c) => String(c[0]).includes('later boom')));
        expect(String(warn.mock.calls.find((c) => String(c[0]).includes('later boom'))?.[0])).toContain(`async-bad handler for message from ${peer.id}`);
        warn.mockRestore();
    });
});

describe('replica bus connection failures', () => {
    const killBus = () =>
        sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'atlas-bus' and datname = current_database()`.execute(testDb);

    it('a message type with no handler is ignored', async () => {
        const got: BusMessage[] = [];
        onBus('known', (m) => got.push(m));
        await peer.broadcast({ t: 'unknown-type' });
        await peer.broadcast({ t: 'known' });
        await until(() => got.length === 1);
        expect(got).toEqual([{ t: 'known' }]);
    });

    it('a failed start reports the error, leaves the bus down and sends nothing; a later start works', async () => {
        await stopBus();
        const listener = await rawListen(`atlas_bus_${peer.id}`);
        const connect = vi.spyOn(pg.Client.prototype, 'connect').mockRejectedValueOnce(new Error('connection refused'));
        try {
            await expect(startBus()).rejects.toThrow('connection refused');
            expect(busConnected()).toBe(false);
            busSendTo(peer.id, { t: 'x' });
            await sleep(100);
            expect(listener.payloads).toEqual([]);
        } finally {
            connect.mockRestore();
        }
        await startBus();
        expect(busConnected()).toBe(true);
    });

    it('drops sends while down, retries a failed reconnect with backoff, then delivers again', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const connect = vi.spyOn(pg.Client.prototype, 'connect').mockRejectedValueOnce(new Error('still down'));
        try {
            await killBus();
            await until(() => !busConnected());
            busBroadcast({ t: 'x', lost: true });
            await until(() => warn.mock.calls.some((c) => String(c[0]).includes('[bus] reconnect failed: still down')), 5_000);
            await until(() => busConnected(), 10_000);
            busBroadcast({ t: 'x', after: true });
            await until(() => peer.received.some((m) => m['after'] === true));
            expect(peer.received.some((m) => m['lost'] === true)).toBe(false);
        } finally {
            connect.mockRestore();
            warn.mockRestore();
        }
    }, 20_000);

    it('stopping while a reconnect is pending cancels it', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            await killBus();
            await until(() => !busConnected());
            await stopBus();
            await sleep(1_300);
            expect(busConnected()).toBe(false);
        } finally {
            warn.mockRestore();
        }
        await startBus();
        expect(busConnected()).toBe(true);
    });
});
