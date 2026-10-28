import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import {
    RUNNER_CLOSE,
    RUNNER_PROTOCOL_VERSION,
    type IAgentRunPayload,
    type ICheckoutPreparePayload,
    type ICommandRunPayload,
    type IGitOpPayload,
    type ILocalRpcPayload,
    type IPromptOneshotPayload,
    type IRepoOpPayload,
    type IRunnerCapabilities,
    type ITerminalJobPayload,
    type RunnerJobType,
    type RunnerToServer,
    type ServerToRunner,
} from '@atlas/shared';
import { runAgent } from './agent-run.js';
import { runCommand } from './command.js';
import { runnerDir } from './config.js';
import { gitOp, prepareCheckout } from './git.js';
import { startMcpProxy, type IMcpProxy } from './mcp-proxy.js';
import { probeCapabilities } from './probe.js';
import { localRpc, systemOpener, type Opener } from './local-rpc.js';
import { promptOneshot } from './oneshot.js';
import { repoOp } from './repo-op.js';
import { createTerminalHost } from './terminal.js';
import pkg from '../package.json' with { type: 'json' };

export const RUNNER_VERSION: string = pkg.version;

export interface IStartRunnerOptions {
    url: string;
    token: string;
    name: string;
    workspace: string;
    /** 0 = any free port (tests); the default is the spec's 4500. */
    proxyPort?: number;
    /** Defaults to ATLAS_AI_ENABLED === 'true'. */
    aiEnabled?: boolean;
    /** Where unacknowledged results are kept across restarts; defaults to the runner's config folder. */
    stateDir?: string;
    heartbeatMs?: number;
    /** Skips probing the machine (tests). */
    capabilities?: IRunnerCapabilities;
    log?: (line: string) => void;
    /** Opens a folder in the file browser (Reveal); tests record the call instead. */
    opener?: Opener;
}

export interface IRunnerHandle {
    /** Resolves on the server's welcome; rejects when the server refuses this runner. */
    ready: Promise<string>;
    /** Number of jobs running right now. */
    liveJobs: () => string[];
    /** A network blip: the socket drops, jobs keep running, the runner reconnects after `afterMs`. */
    disconnect: (afterMs: number) => void;
    /** The runner dies: jobs stop, nothing reconnects. */
    kill: () => Promise<void>;
    /** Graceful stop: close the socket and the proxy. */
    stop: () => Promise<void>;
}

interface ILiveJob {
    controller: AbortController;
}

/** `atlas-runner run`: one outbound socket per runner (spec §7.3). */
export async function startRunner(opts: IStartRunnerOptions): Promise<IRunnerHandle> {
    const log = opts.log ?? ((line: string) => process.stdout.write(`${line}\n`));
    const aiEnabled = opts.aiEnabled ?? process.env['ATLAS_AI_ENABLED'] === 'true';
    const capabilities = opts.capabilities ?? (await probeCapabilities(aiEnabled));
    const resultsDir = join(opts.stateDir ?? runnerDir(opts.name), 'results');
    mkdirSync(resultsDir, { recursive: true });
    mkdirSync(opts.workspace, { recursive: true });
    const proxy: IMcpProxy = await startMcpProxy(opts.url, opts.proxyPort ?? 4500);
    const wsUrl = `${opts.url.replace(/\/+$/, '').replace(/^http/, 'ws')}/api/runners/connect`;
    const jobs = new Map<string, ILiveJob>();
    // Tells the server a reconnect of this process from a second process using the same name.
    const instance = randomUUID();
    let ws: WebSocket | null = null;
    let stopped = false;
    let refused = false;
    let backoff = 1_000;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let resolveReady: (id: string) => void = () => undefined;
    let rejectReady: (err: Error) => void = () => undefined;
    const ready = new Promise<string>((res, rej) => {
        resolveReady = res;
        rejectReady = rej;
    });
    ready.catch(() => undefined);

    const send = (msg: RunnerToServer): boolean => {
        if (ws?.readyState !== WebSocket.OPEN) return false;
        ws.send(JSON.stringify(msg));
        return true;
    };

    // Spec §7.3 durability: a result is on disk until the server acks it, so a
    // reconnect (or a runner restart) resends it.
    const resultFile = (jobId: string) => join(resultsDir, `${jobId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
    const resendResults = () => {
        for (const f of readdirSync(resultsDir)) {
            if (!f.endsWith('.json')) continue;
            try {
                send(JSON.parse(readFileSync(join(resultsDir, f), 'utf8')) as RunnerToServer);
            } catch {
                rmSync(join(resultsDir, f), { force: true });
            }
        }
    };

    const terminals = createTerminalHost({
        workspace: opts.workspace,
        proxyUrl: proxy.url,
        allowToken: (t) => proxy.allow(t),
        revokeToken: (t) => proxy.revoke(t),
        send: (msg) => void send(msg),
    });

    const execute = async (type: RunnerJobType, payload: unknown, jobId: string, signal: AbortSignal): Promise<unknown> => {
        const progress = (line: string) => send({ type: 'job.event', job_id: jobId, stream: 'progress', lines: [line] });
        switch (type) {
            case 'checkout.prepare':
                return prepareCheckout(opts.workspace, payload as ICheckoutPreparePayload, progress);
            case 'git.op':
                return gitOp(opts.workspace, payload as IGitOpPayload);
            case 'command.run':
                return runCommand(opts.workspace, payload as ICommandRunPayload);
            case 'terminal':
                return terminals.run(payload as ITerminalJobPayload);
            case 'prompt.oneshot':
                return promptOneshot(payload as IPromptOneshotPayload, aiEnabled, signal);
            case 'local.rpc':
                return localRpc(opts.workspace, payload as ILocalRpcPayload, opts.opener ?? systemOpener);
            case 'repo.op':
                return repoOp(opts.workspace, payload as IRepoOpPayload, progress);
            case 'agent.run': {
                const p = payload as IAgentRunPayload;
                proxy.allow(p.run_token);
                try {
                    return await runAgent(
                        {
                            workspace: opts.workspace,
                            proxyUrl: proxy.url,
                            aiEnabled,
                            signal,
                            onLine: (stream, line) => send({ type: 'job.event', job_id: jobId, stream, lines: [line] }),
                        },
                        p,
                    );
                } finally {
                    proxy.revoke(p.run_token);
                }
            }
        }
    };

    const startJob = (jobId: string, type: RunnerJobType, payload: unknown) => {
        // Idempotent: a resent start for a job already running or already answered changes nothing.
        if (jobs.has(jobId)) return;
        if (existsSync(resultFile(jobId))) {
            resendResults();
            return;
        }
        const controller = new AbortController();
        jobs.set(jobId, { controller });
        log(`[job] ${type} ${jobId}`);
        void execute(type, payload, jobId, controller.signal)
            .then(
                (result): RunnerToServer => ({ type: 'job.result', job_id: jobId, ok: true, result }),
                (err: unknown): RunnerToServer => ({ type: 'job.result', job_id: jobId, ok: false, error: (err as Error).message ?? String(err) }),
            )
            .then((msg) => {
                jobs.delete(jobId);
                if (stopped && controller.signal.aborted) return;
                writeFileSync(resultFile(jobId), JSON.stringify(msg), 'utf8');
                send(msg);
            });
    };

    const onMessage = (raw: string) => {
        let msg: ServerToRunner;
        try {
            msg = JSON.parse(raw) as ServerToRunner;
        } catch {
            return;
        }
        if (msg.type === 'welcome') {
            backoff = 1_000;
            log(`[runner] ${msg.name} is online`);
            resolveReady(msg.runner_id);
            resendResults();
        } else if (msg.type === 'job.start') startJob(msg.job_id, msg.job_type, msg.payload);
        else if (msg.type === 'job.cancel') jobs.get(msg.job_id)?.controller.abort();
        else if (msg.type === 'pty.attach') terminals.attach(msg.session_id, msg.viewer);
        else if (msg.type === 'pty.detach') terminals.detach(msg.session_id, msg.viewer);
        else if (msg.type === 'pty.input') terminals.input(msg.session_id, msg.data);
        else if (msg.type === 'ack') rmSync(resultFile(msg.job_id), { force: true });
        else if (msg.type === 'refused') {
            refused = true;
            log(`[runner] refused: ${msg.message}`);
            rejectReady(new Error(msg.message));
        }
    };

    const connect = () => {
        if (stopped) return;
        const socket = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${opts.token}` } } as unknown as string[]);
        ws = socket;
        // Node's WebSocket defaults to 'blob', which Buffer.from cannot read: a binary frame threw out of onmessage.
        socket.binaryType = 'arraybuffer';
        socket.onopen = () => {
            send({
                type: 'hello',
                version: RUNNER_VERSION,
                protocol: RUNNER_PROTOCOL_VERSION,
                instance,
                os: process.platform,
                hostname: hostname(),
                workspace_path: opts.workspace,
                capabilities,
                live_jobs: [...jobs.keys()],
                live_sessions: terminals.live(),
            });
        };
        socket.onmessage = (ev) => onMessage(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString('utf8'));
        socket.onerror = () => undefined;
        socket.onclose = (ev) => {
            if (ws === socket) ws = null;
            terminals.dropViewers();
            if (ev.code === RUNNER_CLOSE.refused || ev.code === 1008) {
                refused = true;
                rejectReady(new Error(ev.reason || 'The server refused this runner'));
            }
            if (stopped || refused) return;
            reconnectTimer = setTimeout(connect, backoff);
            backoff = Math.min(backoff * 2, 30_000);
        };
    };

    const heartbeat = setInterval(() => send({ type: 'heartbeat', live_jobs: [...jobs.keys()], live_sessions: terminals.live() }), opts.heartbeatMs ?? 15_000);
    heartbeat.unref();
    connect();

    const shutdown = async (abortJobs: boolean) => {
        stopped = true;
        clearInterval(heartbeat);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        if (abortJobs) for (const j of jobs.values()) j.controller.abort();
        terminals.killAll();
        ws?.close();
        ws = null;
        await proxy.close();
    };

    return {
        ready,
        liveJobs: () => [...jobs.keys()],
        disconnect: (afterMs) => {
            const socket = ws;
            ws = null;
            if (reconnectTimer) clearTimeout(reconnectTimer);
            if (socket) {
                terminals.dropViewers();
                // Our own close handler must not schedule a second reconnect.
                socket.onclose = null;
                socket.close();
            }
            reconnectTimer = setTimeout(connect, afterMs);
        },
        kill: () => shutdown(true),
        stop: () => shutdown(false),
    };
}
