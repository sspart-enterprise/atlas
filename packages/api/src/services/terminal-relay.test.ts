// Spec §7.3 terminal relay: browser viewers of a runner-pinned session, the
// runner on a fake socket.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { connectFake, makeRunner, until, type FakeSocket } from '../../tests/_fake-runner.js';
import { resetRunnerGateway } from './runner-rpc.js';
import type { RunnerRow } from './runners.js';
import type { WebSocketLike } from './cli-session-host.js';
import { attachViewer } from './terminal-relay.js';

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
