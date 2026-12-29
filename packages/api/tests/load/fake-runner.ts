// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A protocol-level fake runner over a real WebSocket (protocol 4). It runs no
// CLI and touches no disk: agent steps stream `lines` stdout lines over
// `agentMs`, every other job answers after `jobMs` with a canned result, and
// a terminal echoes what is typed. It speaks the protocol the way the real
// client (`packages/runner/src/client.ts`) does where the server cares:
// `job.start` is idempotent by job id, hello and every heartbeat list the jobs
// in flight and the open sessions, a stored result is resent on welcome until
// the server acks it.
import { randomUUID } from 'node:crypto';
import type { IAgentRunPayload, RunnerToServer, ServerToRunner } from '@atlas/shared';
import { helloMsg } from '../_fake-runner.js';

const HEARTBEAT_MS = 15_000;

interface IJob {
    timers: NodeJS.Timeout[];
}

type ResultMsg = Extract<RunnerToServer, { type: 'job.result' }>;

/** The simulated-run text of `packages/runner/src/agent-run.ts` (ticks every checklist id). */
function simulatedOutput(checklistIds: number[]): string {
    const checklist = checklistIds.length ? `\nchecklist:\n${checklistIds.map((id) => `  - id: ${id}\n    passed: true`).join('\n')}` : '';
    return `[SIMULATED — ATLAS_AI_ENABLED=false on the runner; unset it to use the real CLI]\n\n\`\`\`atlas-outcome\noutcome: done\nsummary: Simulated run.${checklist}\n\`\`\``;
}

/** The canned answers of `workflow-engine-runner.test.ts`, plus terminals and commands. */
function cannedResult(type: string, payload: Record<string, unknown>): unknown {
    if (type === 'checkout.prepare') {
        const repos = Array.isArray(payload['repos']) ? (payload['repos'] as Array<{ id: string }>) : [];
        return { cwd: '/load', paths: Object.fromEntries(repos.map((r) => [r.id, '/load'])), freshly_created: true };
    }
    if (type === 'git.op') {
        switch (payload['op']) {
            case 'commitPending':
                return { message: null };
            case 'hasChanges':
                return { changed: true };
            case 'push':
                return { pushed: true };
            case 'openPr':
                return { url: null };
            case 'exec':
                return { code: 0, stdout_b64: '', stderr: '' };
            default:
                return {};
        }
    }
    if (type === 'command.run') return { kind: 'pass', output: 'ok', exit_code: 0, log_path: null };
    if (type === 'terminal') {
        const action = payload['action'];
        if (action === 'start' || action === 'resume') return { cwd: '/load' };
        if (action === 'kill') return { transcript: null };
        return {};
    }
    return {};
}

export class LoadRunner {
    reconnects = 0;
    jobsDone = 0;
    private ws: WebSocket | null = null;
    private closed = false;
    private everOpened = false;
    private backoff = 1000;
    private heartbeat: NodeJS.Timeout | null = null;
    private reconnectTimer: NodeJS.Timeout | null = null;
    private readonly instance = randomUUID();
    private readonly jobs = new Map<string, IJob>();
    /** Sent and not yet acked: resent on welcome, dropped on `ack`. */
    private readonly results = new Map<string, ResultMsg>();
    /** session id → attached viewer ids. A session is live from terminal start/resume to pause/kill. */
    private readonly sessions = new Map<string, Set<string>>();

    constructor(private readonly o: { url: string; token: string; name: string; agentMs: number; lines: number; jobMs: number }) {}

    /** Resolves on the first `welcome`; later drops reconnect by themselves. */
    connect(): Promise<void> {
        return new Promise((resolve, reject) => {
            let welcomed = false;
            this.open((ok, why) => {
                if (welcomed) return;
                welcomed = true;
                if (ok) resolve();
                else reject(new Error(`runner ${this.o.name}: ${why}`));
            });
        });
    }

    async close(): Promise<void> {
        this.closed = true;
        if (this.heartbeat) clearInterval(this.heartbeat);
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        for (const j of this.jobs.values()) for (const t of j.timers) clearTimeout(t);
        this.jobs.clear();
        const ws = this.ws;
        this.ws = null;
        if (!ws || ws.readyState === WebSocket.CLOSED) return;
        await new Promise<void>((r) => {
            ws.addEventListener('close', () => r());
            ws.close();
            setTimeout(r, 2000).unref();
        });
    }

    private open(onWelcome: (ok: boolean, why?: string) => void): void {
        if (this.closed) return;
        const url = `${this.o.url.replace(/^http/, 'ws')}/api/runners/connect`;
        // Node's WebSocket takes undici's `headers` init; the cast is the one runner-process.e2e.ts uses.
        const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${this.o.token}` } } as unknown as string[]);
        this.ws = ws;
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => {
            this.send(helloMsg({ instance: this.instance, hostname: this.o.name, live_jobs: [...this.jobs.keys()], live_sessions: [...this.sessions.keys()] }));
        };
        ws.onmessage = (ev) => {
            const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString('utf8');
            let msg: ServerToRunner;
            try {
                msg = JSON.parse(raw) as ServerToRunner;
            } catch {
                return;
            }
            if (msg.type === 'welcome') {
                this.backoff = 1000;
                if (this.everOpened) this.reconnects++;
                this.everOpened = true;
                for (const r of this.results.values()) this.send(r);
                onWelcome(true);
            } else if (msg.type === 'refused') onWelcome(false, msg.message);
            else this.onMessage(msg);
        };
        ws.onerror = () => undefined;
        ws.onclose = () => {
            if (this.ws === ws) this.ws = null;
            for (const viewers of this.sessions.values()) viewers.clear();
            if (this.closed) return;
            this.reconnectTimer = setTimeout(() => this.open(onWelcome), this.backoff);
            this.backoff = Math.min(this.backoff * 2, 5000);
        };
        if (!this.heartbeat) {
            this.heartbeat = setInterval(() => this.send({ type: 'heartbeat', live_jobs: [...this.jobs.keys()], live_sessions: [...this.sessions.keys()] }), HEARTBEAT_MS);
            this.heartbeat.unref();
        }
    }

    private send(msg: unknown): void {
        const ws = this.ws;
        if (ws?.readyState !== WebSocket.OPEN) return;
        try {
            ws.send(JSON.stringify(msg));
        } catch {
            /* the close handler reconnects */
        }
    }

    private onMessage(msg: ServerToRunner): void {
        switch (msg.type) {
            case 'job.start':
                this.start(msg.job_id, msg.job_type, (msg.payload ?? {}) as Record<string, unknown>);
                return;
            case 'job.cancel': {
                const j = this.jobs.get(msg.job_id);
                if (j) for (const t of j.timers) clearTimeout(t);
                this.jobs.delete(msg.job_id);
                return;
            }
            case 'ack':
                this.results.delete(msg.job_id);
                return;
            case 'pty.attach':
                this.sessions.get(msg.session_id)?.add(msg.viewer);
                this.send({ type: 'pty.data', session_id: msg.session_id, viewers: [msg.viewer], data: '' });
                return;
            case 'pty.detach':
                this.sessions.get(msg.session_id)?.delete(msg.viewer);
                return;
            case 'pty.input': {
                const viewers = this.sessions.get(msg.session_id);
                if (!viewers || viewers.size === 0) return;
                this.send({ type: 'pty.data', session_id: msg.session_id, viewers: [...viewers], data: Buffer.from(msg.data, 'utf8').toString('base64') });
                return;
            }
            default:
                return;
        }
    }

    private start(jobId: string, type: string, payload: Record<string, unknown>): void {
        // Idempotent: a resent start for a running job changes nothing; for an answered one, the answer goes again.
        if (this.jobs.has(jobId)) return;
        const stored = this.results.get(jobId);
        if (stored) {
            this.send(stored);
            return;
        }
        const job: IJob = { timers: [] };
        this.jobs.set(jobId, job);
        const finish = (result: unknown) => {
            if (!this.jobs.delete(jobId)) return;
            const msg: ResultMsg = { type: 'job.result', job_id: jobId, ok: true, result };
            this.results.set(jobId, msg);
            this.jobsDone++;
            this.send(msg);
        };
        if (type === 'agent.run') {
            const p = payload as unknown as IAgentRunPayload;
            const step = this.o.agentMs / Math.max(1, this.o.lines);
            for (let i = 0; i < this.o.lines; i++) {
                job.timers.push(setTimeout(() => this.send({ type: 'job.event', job_id: jobId, stream: 'stdout', lines: [`load ${p.run_id} ${i} ${Date.now()}`] }), Math.round(step * i)));
            }
            job.timers.push(setTimeout(() => finish({ exit: 0, output: simulatedOutput(p.checklist_ids ?? []) }), this.o.agentMs));
            return;
        }
        if (type === 'terminal') {
            const sid = String(payload['session_id'] ?? '');
            const action = payload['action'];
            if (action === 'start' || action === 'resume') this.sessions.set(sid, this.sessions.get(sid) ?? new Set());
            else this.sessions.delete(sid);
        }
        job.timers.push(setTimeout(() => finish(cannedResult(type, payload)), this.o.jobMs));
    }
}
