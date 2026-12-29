// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A second API replica as a test double: its own `api_replicas` row and a raw
// LISTEN connection that decodes bus frames the way a real replica would.

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { testDb } from './_pg-db.js';
import { decrypt, encrypt } from '../src/services/crypto.js';
import { refreshLive } from '../src/services/replica.js';
import { BUS_ALL, busChannel, createAssembler, encodeFrames, type BusMessage } from '../src/services/replica-bus.js';

export type Peer = {
    id: string;
    received: BusMessage[];
    raw: string[];
    broadcast(msg: BusMessage): Promise<void>;
    sendTo(replica: string, msg: BusMessage): Promise<void>;
    close(): Promise<void>;
};

export async function createPeer(): Promise<Peer> {
    const id = randomUUID().replaceAll('-', '');
    await testDb.insertInto('api_replicas').values({ id, hostname: 'peer-host', execution: 'runner' }).execute();
    await refreshLive();
    const client = new pg.Client({ connectionString: process.env['DATABASE_URL'], application_name: 'atlas-bus-peer' });
    await client.connect();
    const received: BusMessage[] = [];
    const raw: string[] = [];
    const own = busChannel(id);
    const assemble = { [BUS_ALL]: createAssembler(), [own]: createAssembler() };
    client.on('notification', (n) => {
        if (!n.payload || n.payload.startsWith(`${id}:`)) return;
        raw.push(n.payload);
        const got = assemble[n.channel]?.(n.payload);
        if (!got) return;
        const json = n.channel === BUS_ALL ? Buffer.from(got.body, 'base64').toString('utf8') : decrypt(got.body);
        received.push(JSON.parse(json) as BusMessage);
    });
    await client.query(`LISTEN ${BUS_ALL}`);
    await client.query(`LISTEN ${own}`);
    let seq = 0;
    const send = async (channel: string, body: string): Promise<void> => {
        for (const f of encodeFrames(id, seq++, body)) await client.query('select pg_notify($1, $2)', [channel, f]);
    };
    let closed = false;
    return {
        id,
        received,
        raw,
        broadcast: (msg) => send(BUS_ALL, Buffer.from(JSON.stringify(msg), 'utf8').toString('base64')),
        sendTo: (replica, msg) => send(busChannel(replica), encrypt(JSON.stringify(msg))),
        close: async () => {
            if (closed) return;
            closed = true;
            await client.end();
        },
    };
}
