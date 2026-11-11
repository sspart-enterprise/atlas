// Terminal relay: browser viewers of a runner-pinned session, the
// runner on a fake socket.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { connectFake, makeRunner, until, type FakeSocket } from '../../tests/_fake-runner.js';
import { createPeer, type Peer } from '../../tests/_peer.js';
import { isRunnerOnline, registerRunnerBus, resetRunnerGateway } from './runner-rpc.js';
import { replicaId, replicaTimings, startReplica, stopReplica } from './replica.js';
import { startBus, stopBus } from './replica-bus.js';
import type { RunnerRow } from './runners.js';
import type { WebSocketLike } from './cli-session-host.js';
import { attachViewer, closeAllViewers } from './terminal-relay.js';

class FakeViewer implements WebSocketLike {
    frames: Array<string | Buffer | Uint8Array> = [];
    closed = false;
    throwOnSend = false;
    private handlers: Record<string, Array<(arg?: unknown) => void>> = {};
    send(data: string | Buffer | Uint8Array): void {
        if (this.throwOnSend) throw new Error('gone');
        this.frames.push(data);
    }
    close(): void {
        this.closed = true;
    }
    on(event: string, listener: (arg: never) => void): void {
        (this.handlers[event] ??= []).push(listener as (arg?: unknown) => void);
    }
    emit(event: string, arg?: unknown): void {
        for (const cb of this.handlers[event] ?? []) cb(arg);
    }
    text(): string[] {
        return this.frames.map((f) => Buffer.from(f as Uint8Array).toString('utf8'));
    }
}

let runner: RunnerRow;
let sock: FakeSocket;

async function session(id: string, status: 'active' | 'paused' = 'active', title = ''): Promise<void> {
    await testDb
        .insertInto('cli_sessions')
        .values({ id, project_id: null, runner_id: runner.id, user_id: runner.user_id, title, status, cli: 'claude', model: 'm', worktree_path: null, worktree_branch: null, claude_session_id: null, initial_prompt: null } as never)
        .execute();
}

async function statusOf(id: string): Promise<string> {
    return (await testDb.selectFrom('cli_sessions').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;
}

function viewerId(): string {
    const a = sock.of('pty.attach');
    return a[a.length - 1]!.viewer;
}

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    runner = await makeRunner();
    sock = await connectFake(runner);
});
afterEach(() => resetRunnerGateway());
afterAll(async () => {
    await closeTestDb();
});

describe('attachViewer', () => {
    it('tells the viewer and closes when the runner is offline', () => {
        const v = new FakeViewer();
        attachViewer('s1', 'ghost-runner', v);
        expect(v.text()[0]).toContain('offline');
        expect(v.closed).toBe(true);
    });

    it('survives an offline viewer that cannot be written to', () => {
        const v = new FakeViewer();
        v.throwOnSend = true;
        expect(() => attachViewer('s1', 'ghost-runner', v)).not.toThrow();
    });

    it('attaches, forwards keystrokes up and PTY bytes down, and detaches on close', () => {
        const v = new FakeViewer();
        attachViewer('s1', runner.id, v);
        const id = viewerId();
        v.emit('message', Buffer.from('ls\r'));
        expect(sock.of('pty.input')).toEqual([{ type: 'pty.input', session_id: 's1', data: 'ls\r' }]);

        sock.receive({ type: 'pty.data', session_id: 's1', viewers: [id], data: Buffer.from('hi').toString('base64') });
        sock.receive({ type: 'pty.data', session_id: 's1', viewers: [id], data: '{"cols":80}', text: true });
        // Addressed to a viewer of another session, or an unknown viewer: dropped.
        sock.receive({ type: 'pty.data', session_id: 's2', viewers: [id, 'nobody'], data: 'eA==' });
        expect(v.text()).toEqual(['hi', '{"cols":80}']);

        v.emit('close');
        v.emit('error', new Error('again'));
        expect(sock.of('pty.detach')).toEqual([{ type: 'pty.detach', session_id: 's1', viewer: id }]);
    });

    it('a viewer whose send throws does not break the relay', () => {
        const v = new FakeViewer();
        attachViewer('s1', runner.id, v);
        v.throwOnSend = true;
        expect(() => sock.receive({ type: 'pty.data', session_id: 's1', viewers: [viewerId()], data: 'eA==' })).not.toThrow();
    });
});

describe('session.status', () => {
    it('not_live closes the named viewer with a notice; without a viewer it is ignored', () => {
        const v = new FakeViewer();
        attachViewer('s1', runner.id, v);
        sock.receive({ type: 'session.status', session_id: 's1', status: 'not_live' });
        expect(v.closed).toBe(false);
        sock.receive({ type: 'session.status', session_id: 's1', status: 'not_live', viewer: viewerId() });
        expect(v.closed).toBe(true);
        expect(v.text().join('')).toContain('session not live');
        // Closing an already-closed viewer is a no-op.
        sock.receive({ type: 'session.status', session_id: 's1', status: 'not_live', viewer: viewerId() });
    });

    it('idle raises the waiting-for-input notification for an active session', async () => {
        await session('s-idle', 'active', 'My shell');
        sock.receive({ type: 'session.status', session_id: 's-idle', status: 'idle' });
        await until(async () => (await testDb.selectFrom('notifications').select('message').execute()).length > 0, 'notification');
        const [n] = await testDb.selectFrom('notifications').select(['message', 'link_url']).execute();
        expect(n).toMatchObject({ link_url: '/terminal/s-idle' });
        expect(n!.message).toContain('My shell');
    });

    it('exited closes every viewer of the session and pauses an active row', async () => {
        await session('s-exit');
        const a = new FakeViewer();
        const b = new FakeViewer();
        const other = new FakeViewer();
        attachViewer('s-exit', runner.id, a);
        attachViewer('s-exit', runner.id, b);
        attachViewer('s-other', runner.id, other);
        sock.receive({ type: 'session.status', session_id: 's-exit', status: 'exited', exit_code: 0 });
        expect(a.closed && b.closed).toBe(true);
        expect(other.closed).toBe(false);
        await until(async () => (await statusOf('s-exit')) === 'paused', 'paused');
    });

    it('a viewer that throws on close is still dropped', () => {
        const v = new FakeViewer();
        v.close = () => {
            throw new Error('already gone');
        };
        attachViewer('s1', runner.id, v);
        expect(() => sock.receive({ type: 'session.status', session_id: 's1', status: 'exited' })).not.toThrow();
    });
});

describe('runner arrives and leaves', () => {
    it('a dropped runner closes its viewers with a notice', () => {
        const v = new FakeViewer();
        attachViewer('s1', runner.id, v);
        sock.close();
        expect(v.closed).toBe(true);
        expect(v.text().join('')).toContain('the runner disconnected');
    });

    it('on hello, active sessions the runner no longer runs are paused; live ones stay active', async () => {
        await session('s-live');
        await session('s-dead');
        await session('s-paused', 'paused');
        sock.close();
        await connectFake(runner, { live_sessions: ['s-live'] });
        await until(async () => (await statusOf('s-dead')) === 'paused', 'reconciled');
        expect(await statusOf('s-live')).toBe('active');
    });

    it('a hello with nothing to reconcile writes nothing', async () => {
        await session('s-live');
        sock.close();
        await connectFake(runner, { live_sessions: ['s-live'] });
        expect(await statusOf('s-live')).toBe('active');
    });
});

describe('across replicas', () => {
    let peer: Peer;
    type Sent = { type: string; viewer?: string; data?: string };
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    const setRunner = (id: string, set: Record<string, unknown>) => testDb.updateTable('runners').set(set as never).where('id', '=', id).execute();
    const toRunner = (p: Peer): Sent[] => p.received.filter((m) => m.t === 'runner.to').map((m) => m['msg'] as Sent);
    async function found<T>(fn: () => T | undefined, what: string): Promise<T> {
        let v: T | undefined;
        await until(() => (v = fn()) !== undefined, what);
        return v as T;
    }
    /** `runner` is held by the peer, not by the fake socket here. */
    async function remoteRunner(): Promise<void> {
        runner = await makeRunner('remote');
        await setRunner(runner.id, { status: 'online', connected_replica: peer.id, connected_instance: 'i1' });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => isRunnerOnline(runner.id), 'mirror');
    }

    beforeAll(async () => {
        replicaTimings.beatMs = 3_600_000;
        registerRunnerBus();
        await startBus();
    });
    beforeEach(async () => {
        await startReplica({ onFenced: () => undefined });
        peer = await createPeer();
    });
    afterEach(async () => {
        await peer.close();
    });
    afterAll(async () => {
        await stopBus();
        await stopReplica();
    });

    it('a) a browser here drives a PTY whose runner is on another replica, bytes in order', async () => {
        await remoteRunner();
        await session('s-a');
        const ws = new FakeViewer();
        attachViewer('s-a', runner.id, ws);
        const attach = await found(() => toRunner(peer).find((m) => m.type === 'pty.attach'), 'attach');
        expect(attach.viewer!.startsWith(`${replicaId()}.`)).toBe(true);
        for (let i = 0; i < 20; i++) {
            await peer.sendTo(replicaId(), { t: 'runner.from', runnerId: runner.id, msg: { type: 'pty.data', session_id: 's-a', viewers: [attach.viewer], data: b64(`chunk${i};`) } });
        }
        await until(() => ws.frames.length === 20, 'twenty chunks');
        expect(ws.text().join('')).toBe([...Array(20).keys()].map((i) => `chunk${i};`).join(''));
        ws.emit('message', Buffer.from('ls\r'));
        await until(() => toRunner(peer).some((m) => m.type === 'pty.input' && m.data === 'ls\r'), 'input');
    });

    it('b) the holding replica sends each replica only its own viewers', async () => {
        const ws = new FakeViewer();
        attachViewer('s-b', runner.id, ws);
        const mine = viewerId();
        sock.receive({ type: 'pty.data', session_id: 's-b', viewers: [`${peer.id}.v1`, mine, 'gone-replica.v2'], data: b64('hi') });
        const fwd = await found(() => peer.received.find((m) => m.t === 'runner.from'), 'forwarded');
        expect((fwd['msg'] as { viewers: string[] }).viewers).toEqual([`${peer.id}.v1`]);
        expect(ws.text().join('')).toBe('hi');
    });

    it('b2) not_live goes to the replica of the viewer it names; idle stays here', async () => {
        sock.receive({ type: 'session.status', session_id: 's-b', status: 'not_live', viewer: `${peer.id}.v1` });
        await until(() => peer.received.some((m) => m.t === 'runner.from'), 'forwarded');
        await session('s-idle', 'active', 'Shell');
        sock.receive({ type: 'session.status', session_id: 's-idle', status: 'idle' });
        await until(async () => (await testDb.selectFrom('notifications').select('id').execute()).length > 0, 'notification');
        expect(peer.received.filter((m) => m.t === 'runner.from')).toHaveLength(1);
    });

    it('c) a PTY that exits closes viewers on every replica and pauses the session once', async () => {
        await session('s-c');
        const ws = new FakeViewer();
        attachViewer('s-c', runner.id, ws);
        sock.receive({ type: 'session.status', session_id: 's-c', status: 'exited', exit_code: 0 });
        await until(() => ws.closed, 'closed');
        await until(() => peer.received.some((m) => m.t === 'runner.from' && (m['msg'] as { status?: string }).status === 'exited'), 'broadcast');
        await until(async () => (await statusOf('s-c')) === 'paused', 'paused');
    });

    it('c2) an exit relayed by the holder closes the viewers here', async () => {
        await remoteRunner();
        await session('s-c2');
        const ws = new FakeViewer();
        attachViewer('s-c2', runner.id, ws);
        await peer.broadcast({ t: 'runner.from', runnerId: runner.id, msg: { type: 'session.status', session_id: 's-c2', status: 'exited', exit_code: 0 } });
        await until(() => ws.closed, 'closed');
    });

    it('d) a viewer of a runner on another replica is told when that runner goes away', async () => {
        await remoteRunner();
        const ws = new FakeViewer();
        attachViewer('s-d', runner.id, ws);
        await setRunner(runner.id, { status: 'offline', connected_replica: null });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => ws.closed, 'closed');
        expect(ws.text().join('')).toContain('the runner disconnected');
    });

    it('d2) a runner that moves to another replica forgot its viewers: they are closed here', async () => {
        const ws = new FakeViewer();
        attachViewer('s-d2', runner.id, ws);
        await setRunner(runner.id, { status: 'online', connected_replica: peer.id, connected_instance: 'i2' });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => ws.closed, 'closed');
        expect(ws.text().join('')).toContain('the runner disconnected');
    });

    it('d3) a runner that reconnects here forgot its viewers: they are closed, and every replica is told', async () => {
        const ws = new FakeViewer();
        attachViewer('s-d3', runner.id, ws);
        await connectFake(runner);
        expect(ws.closed).toBe(true);
        expect(ws.text().join('')).toContain('the runner disconnected');
        await until(() => peer.received.some((m) => m.t === 'runners.changed' && m['reconnected'] === runner.id), 'announced');
    });

    it('d4) a runner that reconnects to its holder elsewhere closes the viewers here', async () => {
        await remoteRunner();
        const ws = new FakeViewer();
        attachViewer('s-d4', runner.id, ws);
        await peer.broadcast({ t: 'runners.changed', reconnected: runner.id });
        await until(() => ws.closed, 'closed');
        expect(isRunnerOnline(runner.id)).toBe(true);
    });

    it('e) shutdown closes the browser terminals here with a notice and detaches them', async () => {
        const ws = new FakeViewer();
        attachViewer('s-e', runner.id, ws);
        const id = viewerId();
        closeAllViewers('restarting\r\n');
        expect(ws.closed).toBe(true);
        expect(ws.text().join('')).toContain('restarting');
        expect(sock.of('pty.detach')).toEqual([{ type: 'pty.detach', session_id: 's-e', viewer: id }]);
    });
});
