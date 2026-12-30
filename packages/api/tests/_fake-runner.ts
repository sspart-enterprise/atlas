// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A runner socket the test drives by hand: what `attachRunnerSocket` sees
// behind `/api/runners/connect`, minus the WebSocket. Tests read what the
// server sent (`of`) and answer as the runner would (`receive`, `autoReply`).
import { RUNNER_PROTOCOL_VERSION, type IRunnerCapabilities, type ServerToRunner } from '@atlas/shared';
import { attachRunnerSocket, runnerOnlineSettled } from '../src/services/runner-rpc.js';
import type { RunnerRow } from '../src/services/runners.js';
import { createTestUser } from './_auth.js';
import { testDb } from './_pg-db.js';

export const SIMULATED_CAPS: IRunnerCapabilities = {
    claude: false,
    copilot: false,
    ollama: false,
    codex: false,
    gemini: false,
    opencode: false,
    gh: false,
    glab: false,
    git: true,
    versions: {},
    logged_in: { gh: null, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null },
    simulated: true,
    arch: 'x64',
    tools: {},
    env_keys: [],
    env_file: '',
    probed_at: '', git_identities: [],
};

type StartMsg = Extract<ServerToRunner, { type: 'job.start' }>;
/** Answer a job: a value resolves it, a thrown Error fails it, undefined leaves it unanswered. */
export type JobReply = (start: StartMsg) => unknown;

export class FakeSocket {
    sent: ServerToRunner[] = [];
    closed: { code?: number | undefined; reason?: string | undefined } | null = null;
    throwOnSend = false;
    reply: JobReply | null = null;
    private handlers: { message: Array<(d: string) => void>; close: Array<() => void> } = { message: [], close: [] };

    send(data: string): void {
        if (this.throwOnSend) throw new Error('socket gone');
        const msg = JSON.parse(data) as ServerToRunner;
        this.sent.push(msg);
        if (msg.type === 'job.start' && this.reply) {
            const reply = this.reply;
            setImmediate(() => {
                let out: unknown;
                try {
                    out = reply(msg);
                } catch (err) {
                    this.receive({ type: 'job.result', job_id: msg.job_id, ok: false, error: (err as Error).message });
                    return;
                }
                if (out !== undefined) this.receive({ type: 'job.result', job_id: msg.job_id, ok: true, result: out });
            });
        }
    }
    close(code?: number, reason?: string): void {
        if (this.closed) return;
        this.closed = { code, reason };
        for (const cb of this.handlers.close) cb();
    }
    on(event: 'message' | 'close', cb: (d: string) => void): void {
        (this.handlers[event] as Array<(d: string) => void>).push(cb);
    }
    receive(msg: unknown): void {
        for (const cb of this.handlers.message) cb(typeof msg === 'string' ? msg : JSON.stringify(msg));
    }
    of<T extends ServerToRunner['type']>(type: T): Array<Extract<ServerToRunner, { type: T }>> {
        return this.sent.filter((m) => m.type === type) as Array<Extract<ServerToRunner, { type: T }>>;
    }
}

export async function until(fn: () => boolean | Promise<boolean>, what: string, timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await fn())) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 10));
    }
}

/** A runners row for a fresh (or the given) user. */
export async function makeRunner(name = 'laptop', userId?: string): Promise<RunnerRow> {
    const uid = userId ?? (await createTestUser()).user.id;
    const id = `runner-${Math.random().toString(36).slice(2)}`;
    await testDb.insertInto('runners').values({ id, user_id: uid, name, token_hash: `h-${id}` }).execute();
    return { id, user_id: uid, name, max_parallel_jobs: 1 };
}

/** An owner-less (shared) runners row. */
export async function makeSharedRunner(name = 'build-01', labels: string[] = []): Promise<RunnerRow> {
    const id = `runner-${Math.random().toString(36).slice(2)}`;
    await testDb.insertInto('runners').values({ id, user_id: null, name, labels, token_hash: `h-${id}` }).execute();
    return { id, user_id: null, name, max_parallel_jobs: 1 };
}

export function helloMsg(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        type: 'hello',
        version: '1.2.3',
        protocol: RUNNER_PROTOCOL_VERSION,
        instance: 'inst-1',
        os: 'linux',
        hostname: 'box',
        workspace_path: '/work',
        capabilities: SIMULATED_CAPS,
        live_jobs: [],
        live_sessions: [],
        ...over,
    };
}

/** Attach `sock` as `runner` and say hello; resolves once welcomed (or refused). */
export async function connectFake(runner: RunnerRow, over: Record<string, unknown> = {}, sock: FakeSocket = new FakeSocket()): Promise<FakeSocket> {
    attachRunnerSocket(sock, runner);
    sock.receive(helloMsg(over));
    await until(() => sock.of('welcome').length > 0 || sock.closed !== null, 'welcome');
    await runnerOnlineSettled();
    return sock;
}
