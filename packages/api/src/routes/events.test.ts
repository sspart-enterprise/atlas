// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { App } from '../http/app.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { TEST_ORIGIN, addMember, createTestUser } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { broadcastSSE } from './events.js';
import { cliSessionScope, closeAllStreams, itemScope, refreshStreamScopes, registerSseBus, runScope, runStartScope } from '../services/sse-streams.js';
import { createPeer, type Peer } from '../../tests/_peer.js';
import { replicaTimings, setReplicaState, startReplica, stopReplica } from '../services/replica.js';
import { busHooks, startBus, stopBus } from '../services/replica-bus.js';

// A member receives the project's events, a non-member none;
// a user-scoped event reaches only that user; an unscoped one only admins.

let app: App;
let base: string;

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

type Listener = { received: string[]; ended: boolean; close: () => void };

function listen(cookie: string): Promise<Listener> {
    return new Promise((resolve, reject) => {
        const received: string[] = [];
        const req = http.get(`${base}/api/events`, { headers: { cookie, origin: TEST_ORIGIN } }, (res) => {
            const l: Listener = { received, ended: false, close: () => req.destroy() };
            res.setEncoding('utf8');
            res.on('end', () => {
                l.ended = true;
            });
            res.on('data', (chunk: string) => {
                for (const line of chunk.split('\n')) if (line.startsWith('data: ')) received.push(line.slice(6));
                if (chunk.includes(': connected')) resolve(l);
            });
        });
        req.on('error', (err) => {
            if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
        });
    });
}

const settle = () => new Promise((r) => setTimeout(r, 150));

describe('SSE scope', () => {
    it('sends a project event to members and org admins only', async () => {
        await insertProject('p1', 'PRO');
        const member = await createTestUser();
        const outsider = await createTestUser();
        const admin = await createTestUser({ org_role: 'admin' });
        await addMember('p1', member.user.id, 'viewer');
        const [m, o, a] = await Promise.all([listen(member.cookie), listen(outsider.cookie), listen(admin.cookie)]);
        broadcastSSE({ type: 'counts_changed', issueId: 'PRO-1' }, { projectId: 'p1' });
        await settle();
        expect(m.received.some((e) => e.includes('PRO-1'))).toBe(true);
        expect(a.received.some((e) => e.includes('PRO-1'))).toBe(true);
        expect(o.received).toEqual([]);
        [m, o, a].forEach((s) => s.close());
    });

    it('sends a user event to that user, and an admins event to admins', async () => {
        const one = await createTestUser();
        const two = await createTestUser();
        const admin = await createTestUser({ org_role: 'admin' });
        const [s1, s2, sa] = await Promise.all([listen(one.cookie), listen(two.cookie), listen(admin.cookie)]);
        broadcastSSE({ type: 'notification_created', notificationId: 7 }, { userId: one.user.id });
        broadcastSSE({ type: 'counts_changed', issueId: 'ADMINS' }, 'admins');
        await settle();
        expect(s1.received.some((e) => e.includes('"notificationId":7'))).toBe(true);
        expect(s2.received).toEqual([]);
        expect(sa.received.some((e) => e.includes('ADMINS'))).toBe(true);
        expect(s1.received.some((e) => e.includes('ADMINS'))).toBe(false);
        [s1, s2, sa].forEach((s) => s.close());
    });

    it('starts sending project events once someone joins the project', async () => {
        await insertProject('p1', 'PRO');
        const joiner = await createTestUser();
        const s = await listen(joiner.cookie);
        broadcastSSE({ type: 'counts_changed', issueId: 'BEFORE' }, { projectId: 'p1' });
        await addMember('p1', joiner.user.id, 'member');
        await refreshStreamScopes(joiner.user.id);
        broadcastSSE({ type: 'counts_changed', issueId: 'AFTER' }, { projectId: 'p1' });
        await settle();
        expect(s.received.some((e) => e.includes('BEFORE'))).toBe(false);
        expect(s.received.some((e) => e.includes('AFTER'))).toBe(true);
        s.close();
    });

    it("sends a workflow step's live output to its Task's owner and project admins, not the org or other members (ADR 0058)", async () => {
        await insertProject('p1', 'PRA');
        await insertProject('p2', 'PRB');
        await insertAgent({ id: 'ag' });
        const task = await insertItem({ type: 'task', project_id: 'p2' });
        // Workflow steps on an item store no project of their own.
        await testDb.insertInto('agent_runs').values({ id: 'step', agent_id: 'ag', project_id: null, item_id: task, status: 'in_progress' }).execute();
        const p1 = await createTestUser();
        const p2 = await createTestUser();
        const other = await createTestUser();
        const lead = await createTestUser();
        await addMember('p1', p1.user.id, 'member');
        await addMember('p2', p2.user.id, 'viewer');
        await addMember('p2', other.user.id, 'member');
        await addMember('p2', lead.user.id, 'admin');
        await testDb.updateTable('items').set({ owner_user_id: p2.user.id }).where('id', '=', task).execute();
        const [s1, s2, s3, s4] = await Promise.all([listen(p1.cookie), listen(p2.cookie), listen(other.cookie), listen(lead.cookie)]);
        broadcastSSE({ type: 'counts_changed', issueId: 'LIVE' }, runScope('step'));
        await settle();
        expect(s2.received.some((e) => e.includes('LIVE'))).toBe(true);
        expect(s4.received.some((e) => e.includes('LIVE'))).toBe(true);
        expect(s1.received).toEqual([]);
        expect(s3.received).toEqual([]);
        [s1, s2, s3, s4].forEach((s) => s.close());
    });

    it("sends a run's queued/status events to whoever started it and the project's admins, in order, before its row exists", async () => {
        await insertProject('p1', 'PRA');
        const starter = await createTestUser();
        const other = await createTestUser();
        const lead = await createTestUser();
        await addMember('p1', starter.user.id, 'member');
        await addMember('p1', other.user.id, 'member');
        await addMember('p1', lead.user.id, 'admin');
        const [s1, s2, s3] = await Promise.all([listen(starter.cookie), listen(other.cookie), listen(lead.cookie)]);
        const scope = runStartScope(starter.user.id, null, 'p1');
        broadcastSSE({ type: 'counts_changed', issueId: 'FIRST' }, scope);
        broadcastSSE({ type: 'counts_changed', issueId: 'SECOND' }, scope);
        await settle();
        expect(s1.received.map((e) => (JSON.parse(e) as { issueId: string }).issueId)).toEqual(['FIRST', 'SECOND']);
        expect(s3.received).toHaveLength(2);
        expect(s2.received).toEqual([]);
        [s1, s2, s3].forEach((s) => s.close());
    });
});

// An event about a row that is gone (deleted while its event was on the way) still goes somewhere: the admins.
describe('scopes of rows nobody can place', () => {
    it('an unknown item, run or terminal session is for the admins; a run with no row yet uses its item', async () => {
        expect(await itemScope('NO-SUCH-1')).toBe('admins');
        expect(await runScope('no-such-run')).toBe('admins');
        expect(await cliSessionScope('no-such-session')).toBe('admins');
        expect(await runStartScope(null, 'NO-SUCH-1', 'p1')).toBe('admins');
        expect(await runStartScope(null, null, 'p1')).toEqual({ work: { ownerUserId: null, projectId: 'p1' } });
    });
});

async function until(fn: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await fn())) {
        if (Date.now() > deadline) throw new Error('timed out');
        await new Promise((r) => setTimeout(r, 20));
    }
}

describe('SSE across replicas', () => {
    let peer: Peer;
    beforeAll(async () => {
        replicaTimings.beatMs = 3_600_000;
        registerSseBus();
        await startBus();
    });
    beforeEach(async () => {
        await startReplica({ onFenced: () => undefined });
        await insertProject('p1', 'PRO');
        peer = await createPeer();
    });
    afterEach(async () => {
        await peer.close();
    });
    afterAll(async () => {
        await stopBus();
        await stopReplica();
    });

    it('a) an event published on another replica reaches a local stream in its scope only', async () => {
        const member = await createTestUser();
        const outsider = await createTestUser();
        await addMember('p1', member.user.id, 'viewer');
        const [m, o] = await Promise.all([listen(member.cookie), listen(outsider.cookie)]);
        await peer.broadcast({
            t: 'sse',
            event: { type: 'counts_changed', issueId: 'PRO-1', timestamp: new Date().toISOString() },
            scope: { projectId: 'p1' },
        });
        await until(() => m.received.length === 1);
        expect(JSON.parse(m.received[0] ?? '{}')).toMatchObject({ type: 'counts_changed', issueId: 'PRO-1' });
        await settle();
        expect(o.received).toEqual([]);
        [m, o].forEach((s) => s.close());
    });

    it('b) a local broadcast is published with its scope for the other replicas', async () => {
        broadcastSSE({ type: 'counts_changed', issueId: 'PRO-1' }, { projectId: 'p1' });
        await until(() => peer.received.length === 1);
        expect(peer.received[0]).toMatchObject({ t: 'sse', scope: { projectId: 'p1' }, event: { type: 'counts_changed', issueId: 'PRO-1' } });
    });

    it('c) a scope still being looked up is published once it resolves', async () => {
        const item = await insertItem({ type: 'task', project_id: 'p1' });
        broadcastSSE({ type: 'counts_changed', issueId: item }, itemScope(item));
        await until(() => peer.received.length === 1);
        expect(peer.received[0]?.['scope']).toEqual({ work: { ownerUserId: null, projectId: 'p1' } });
    });

    it('d) a membership change made on another replica re-scopes local streams', async () => {
        const joiner = await createTestUser();
        const s = await listen(joiner.cookie);
        await addMember('p1', joiner.user.id, 'member');
        await peer.broadcast({ t: 'sse.scope', userId: joiner.user.id });
        await until(() => {
            broadcastSSE({ type: 'counts_changed', issueId: 'AFTER' }, { projectId: 'p1' });
            return s.received.length > 0;
        });
        s.close();
    });

    it('d2) a local scope refresh is published for the other replicas', async () => {
        await refreshStreamScopes('u-x');
        await until(() => peer.received.length === 1);
        expect(peer.received[0]).toEqual({ t: 'sse.scope', userId: 'u-x' });
    });

    it('a local broadcast reaches a local stream exactly once while the bus is up', async () => {
        const member = await createTestUser();
        await addMember('p1', member.user.id, 'viewer');
        const s = await listen(member.cookie);
        broadcastSSE({ type: 'counts_changed', issueId: 'ONCE' }, { projectId: 'p1' });
        await until(() => peer.received.length === 1);
        await settle();
        expect(s.received.filter((e) => e.includes('ONCE'))).toHaveLength(1);
        s.close();
    });

    it('a draining replica refuses a new stream, so one that was still loading its scope cannot hold server.close', async () => {
        const one = await createTestUser();
        setReplicaState('draining');
        try {
            const res = await fetch(`${base}/api/events`, { headers: { cookie: one.cookie, origin: TEST_ORIGIN } });
            expect(res.status).toBe(503);
            await res.body?.cancel();
        } finally {
            setReplicaState('ready');
        }
    });

    it('f) after the bus reconnects, local streams close so browsers reconnect and refetch what they missed', async () => {
        const one = await createTestUser();
        const s = await listen(one.cookie);
        for (const hook of busHooks.reconnected) hook();
        await until(() => s.ended);
    });

    it('e) closeAllStreams ends every local stream', async () => {
        const one = await createTestUser();
        const s = await listen(one.cookie);
        closeAllStreams();
        await until(() => s.ended);
    });
});
