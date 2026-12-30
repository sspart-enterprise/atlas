// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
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
    type IStepExecPayload,
    type IRunnerCapabilities,
    type ITerminalJobPayload,
    type RunnerJobType,
    type RunnerToServer,
    type ServerToRunner,
} from '@atlas/shared';
import { runAgent } from './agent-run.js';
import { runCommand } from './command.js';
import { runnerDir, type IGitIdentity } from './config.js';
import { envFile, maskEnvText, maskEnvValues, maskJobResult, readEnvFile, setEnvFile } from './env-file.js';
import { gitOp, prepareCheckout } from './git.js';
import { withJobIdentity } from './git-identity.js';
import { startMcpProxy, type IMcpProxy } from './mcp-proxy.js';
import { probeCapabilities } from './probe.js';
import { localRpc, systemOpener, type Opener } from './local-rpc.js';
import { promptOneshot } from './oneshot.js';
import { repoOp } from './repo-op.js';
import { runStepExec } from './step-exec.js';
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
    /** Real CLIs unless ATLAS_AI_ENABLED === 'false'. */
    aiEnabled?: boolean;
    /** Where unacknowledged results are kept across restarts; defaults to the runner's config folder. */
    stateDir?: string;
    heartbeatMs?: number;
    /** Skips probing the machine (tests). */
    capabilities?: IRunnerCapabilities;
    log?: (line: string) => void;
    /** Read at start and on every Re-check, so an identity added meanwhile counts. */
    gitIdentities?: () => IGitIdentity[];
    /** Opens a folder in the file browser (Reveal); tests record the call instead. */
    opener?: Opener;
}

export interface IRunnerHandle {
    /** Resolves on the server's welcome; rejects when the server refuses this runner before that. */
    ready: Promise<string>;
    /** Resolves with the reason whenever the server refuses this runner for good (revoked, version), also after it was online. A name held by another process is retried. */
    refused: Promise<Error>;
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

/**
 * Env-file values never reach the server (ADR 0049): masked in job event lines, a failed job's
 * error, a result's text fields, and the probe text in `hello`/`capabilities`. PTY bytes are
 * the session owner's own screen and pass as they are (F14).
 */
function maskOutgoing(msg: RunnerToServer): RunnerToServer {
    switch (msg.type) {
        case 'job.event':
            return { ...msg, lines: maskEnvValues(msg.lines) };
        case 'job.result':
            return msg.ok ? { ...msg, result: maskJobResult(msg.result) } : { ...msg, error: maskEnvText(msg.error) };
        case 'hello':
        case 'capabilities':
            return { ...msg, capabilities: maskEnvValues(msg.capabilities) };
        default:
            return msg;
    }
}

/** `atlas-runner run`: one outbound socket per runner. */
export async function startRunner(opts: IStartRunnerOptions): Promise<IRunnerHandle> {
    const log = opts.log ?? ((line: string) => process.stdout.write(`${line}\n`));
    const aiEnabled = opts.aiEnabled ?? process.env['ATLAS_AI_ENABLED'] !== 'false';
    // Before probing, so a PATH or JAVA_HOME set there counts; a file others can read refuses to start.
    const envPath = join(opts.stateDir ?? runnerDir(opts.name), 'env');
    const loadEnv = () => {
        const f = readEnvFile(envPath);
        for (const w of f.warnings) log(`[runner] ${w}`);
        setEnvFile(f);
    };
    loadEnv();
    let identities: IGitIdentity[] = [];
    const probe = async (): Promise<IRunnerCapabilities> => {
        identities = opts.gitIdentities?.() ?? [];
        const git_identities = identities.map(({ name, type }) => ({ name, type }));
        if (!opts.capabilities) return { ...(await probeCapabilities(aiEnabled)), git_identities };
        const f = envFile();
        return { ...opts.capabilities, env_keys: f.keys, env_file: f.path, probed_at: new Date().toISOString(), git_identities };
    };
    // Sent in every hello; a `probe` from the server replaces it.
    let capabilities = await probe();
    const resultsDir = join(opts.stateDir ?? runnerDir(opts.name), 'results');
    mkdirSync(resultsDir, { recursive: true });
    mkdirSync(opts.workspace, { recursive: true });
    const proxyPort = opts.proxyPort ?? 4500;
    const proxy: IMcpProxy = await startMcpProxy(opts.url, proxyPort).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
            throw new Error(
                `Port ${proxyPort} (this runner's local MCP proxy) is in use: runner "${opts.name}" may already be running, or another program holds it (the Atlas server's MCP uses 4500). Run configure again without --proxy-port to pick a free port.`,
            );
        }
        throw err;
    });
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
    let resolveRefused: (err: Error) => void = () => undefined;
    const refusedP = new Promise<Error>((res) => (resolveRefused = res));
    const refuse = (message: string) => {
        refused = true;
        const err = new Error(message);
        rejectReady(err);
        resolveRefused(err);
    };

    const send = (msg: RunnerToServer): boolean => {
        if (ws?.readyState !== WebSocket.OPEN) return false;
        ws.send(JSON.stringify(maskOutgoing(msg)));
        return true;
    };

    // Durability: a result is on disk until the server acks it, so a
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
                return runCommand(opts.workspace, payload as ICommandRunPayload, signal);
            case 'terminal':
                return terminals.run(payload as ITerminalJobPayload);
            case 'prompt.oneshot':
                return promptOneshot(payload as IPromptOneshotPayload, aiEnabled, signal);
            case 'local.rpc':
                return localRpc(opts.workspace, payload as ILocalRpcPayload, opts.opener ?? systemOpener);
            case 'repo.op':
                return repoOp(opts.workspace, payload as IRepoOpPayload, progress);
            case 'step.exec':
                return runStepExec(opts.workspace, payload as IStepExecPayload, signal);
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

    // The Runner page's Re-check: re-read the env file, probe again, report. A file that became
    // readable by others keeps the env the runner already has.
    // One probe in flight per runner: Re-check pressed twice (or by owner and admin) joins it (review M7).
    let probing: Promise<void> | null = null;
    const reprobe = (): Promise<void> => (probing ??= doReprobe().finally(() => (probing = null)));
    const doReprobe = async () => {
        try {
            loadEnv();
        } catch (err) {
            log(`[runner] ${(err as Error).message}`);
        }
        capabilities = await probe();
        send({ type: 'capabilities', capabilities });
        log(`[runner] re-checked: ${Object.keys(capabilities.tools).length} tools, ${capabilities.env_keys.length} env keys`);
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
        void withJobIdentity(identities, type, payload, () => execute(type, payload, jobId, controller.signal))
            .then(
                (result): RunnerToServer => ({ type: 'job.result', job_id: jobId, ok: true, result }),
                (err: unknown): RunnerToServer => ({ type: 'job.result', job_id: jobId, ok: false, error: (err as Error).message ?? String(err) }),
            )
            .then((raw) => {
                jobs.delete(jobId);
                if (stopped && controller.signal.aborted) return;
                // Masked before it is kept for a resend, so a later change to the env file cannot unmask it.
                const msg = maskOutgoing(raw);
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
            if (!aiEnabled) log('[runner] SIMULATED: ATLAS_AI_ENABLED=false, so agent steps fake their output instead of running your AI CLIs');
            resolveReady(msg.runner_id);
            resendResults();
        } else if (msg.type === 'job.start') startJob(msg.job_id, msg.job_type, msg.payload);
        else if (msg.type === 'job.cancel') jobs.get(msg.job_id)?.controller.abort();
        else if (msg.type === 'pty.attach') terminals.attach(msg.session_id, msg.viewer);
        else if (msg.type === 'pty.detach') terminals.detach(msg.session_id, msg.viewer);
        else if (msg.type === 'pty.input') terminals.input(msg.session_id, msg.data);
        else if (msg.type === 'ack') rmSync(resultFile(msg.job_id), { force: true });
        else if (msg.type === 'probe') void reprobe();
        else if (msg.type === 'refused') {
            if (msg.reason === 'already_connected') {
                log(`[runner] ${msg.message} retrying in ${backoff / 1000} s`);
                return;
            }
            log(`[runner] refused: ${msg.message}`);
            refuse(msg.message);
        }
    };

    const connect = () => {
        if (stopped) return;
        const socket = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${opts.token}` } } as unknown as string[]);
        ws = socket;
        let opened = false;
        // Node's WebSocket defaults to 'blob', which Buffer.from cannot read: a binary frame threw out of onmessage.
        socket.binaryType = 'arraybuffer';
        socket.onopen = () => {
            opened = true;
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
            // A name held elsewhere is not final: the holder may be an API replica that crashed
            // and whose claim goes stale within a minute. Every other refusal is.
            const heldElsewhere = ev.code === RUNNER_CLOSE.refused && ev.reason === 'already connected';
            if ((ev.code === RUNNER_CLOSE.refused && !heldElsewhere) || ev.code === 1008) refuse(ev.reason || 'The server refused this runner');
            if (stopped || refused) return;
            const retry = () => {
                if (stopped || refused) return;
                reconnectTimer = setTimeout(connect, backoff);
                backoff = Math.min(backoff * 2, 30_000);
            };
            if (opened || heldElsewhere) return retry();
            // The upgrade itself was refused, and WebSocket does not say why. A
            // revoked token (or a deactivated user) is an HTTP 401 there: ask
            // once over plain HTTP, so a dead token ends the runner instead of
            // retrying silently forever. Anything else (server down) retries.
            void fetch(`${opts.url.replace(/\/+$/, '')}/api/runners/connect`, { headers: { Authorization: `Bearer ${opts.token}` } })
                .then((res) => {
                    if (res.status === 401) {
                        const message = `The server no longer accepts this runner's token (revoked, or its user was deactivated). Run: atlas-runner configure --url ${opts.url} --name ${opts.name} --workspace <folder>`;
                        log(`[runner] refused: ${message}`);
                        refuse(message);
                    }
                })
                .catch(() => undefined)
                .finally(retry);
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
        refused: refusedP,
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
