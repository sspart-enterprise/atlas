// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { RUNNER_CLOSE, RUNNER_PROTOCOL_VERSION, type IRunnerCapabilities, type RunnerToServer, type ServerToRunner } from '@atlas/shared';

const probe = vi.hoisted(() => ({ calls: [] as boolean[], gate: null as Promise<void> | null }));
vi.mock('./probe.js', () => ({
    probeCapabilities: async (ai: boolean) => {
        probe.calls.push(ai);
        // A test can hold a probe open to see a second Re-check join it.
        if (probe.gate) await probe.gate;
        return { git: true, gh: false, glab: false, claude: false, copilot: false, ollama: false, codex: false, gemini: false, opencode: false, versions: {}, logged_in: { gh: null, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null }, simulated: !ai, arch: 'x64', tools: { node: 'v22' }, env_keys: [], env_file: '', probed_at: new Date().toISOString(), git_identities: [] };
    },
}));

const { startRunner, RUNNER_VERSION } = await import('./client.js');

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-client-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CAPS: IRunnerCapabilities = { git: true, gh: false, glab: false, claude: false, copilot: false, ollama: false, codex: false, gemini: false, opencode: false, versions: {}, logged_in: { gh: null, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null }, simulated: true, arch: 'x64', tools: {}, env_keys: [], env_file: '', probed_at: '', git_identities: [] };

// ── A minimal RFC 6455 server: enough of the Org server's side of /api/runners/connect ──

interface IPeer {
    headers: IncomingHttpHeaders;
    url: string;
    messages: RunnerToServer[];
    send: (msg: ServerToRunner) => void;
    sendRaw: (text: string, opcode?: number) => void;
    close: (code: number, reason?: string) => void;
    drop: () => void;
    closed: boolean;
}

function frame(opcode: number, payload: Buffer): Buffer {
    const len = payload.length;
    let head: Buffer;
    if (len < 126) head = Buffer.from([0x80 | opcode, len]);
    else if (len < 65_536) head = Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]);
    else {
        head = Buffer.alloc(10);
        head[0] = 0x80 | opcode;
        head[1] = 127;
        head.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([head, payload]);
}

function wsServer(): Promise<{ server: Server; url: string; peers: IPeer[]; next: () => Promise<IPeer> }> {
    const peers: IPeer[] = [];
    const waiting: Array<(p: IPeer) => void> = [];
    const server = createServer();
    server.on('upgrade', (req, socket: Duplex) => {
        const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        const peer: IPeer = {
            headers: req.headers,
            url: req.url ?? '',
            messages: [],
            closed: false,
            send: (msg) => peer.sendRaw(JSON.stringify(msg)),
            sendRaw: (text, opcode = 1) => {
                if (!peer.closed) socket.write(frame(opcode, Buffer.from(text, 'utf8')));
            },
            close: (code, reason = '') => {
                const body = Buffer.alloc(2 + Buffer.byteLength(reason));
                body.writeUInt16BE(code, 0);
                body.write(reason, 2);
                socket.write(frame(8, body));
                peer.closed = true;
                socket.end();
            },
            drop: () => {
                peer.closed = true;
                socket.destroy();
            },
        };
        let buf = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            for (;;) {
                if (buf.length < 2) return;
                const opcode = (buf[0] ?? 0) & 15;
                const masked = ((buf[1] ?? 0) & 128) !== 0;
                let len = (buf[1] ?? 0) & 127;
                let off = 2;
                if (len === 126) {
                    if (buf.length < 4) return;
                    len = buf.readUInt16BE(2);
                    off = 4;
                } else if (len === 127) {
                    if (buf.length < 10) return;
                    len = Number(buf.readBigUInt64BE(2));
                    off = 10;
                }
                const maskAt = off;
                if (masked) off += 4;
                if (buf.length < off + len) return;
                const data = Buffer.from(buf.subarray(off, off + len));
                if (masked) for (let i = 0; i < len; i++) data[i] = (data[i] ?? 0) ^ (buf[maskAt + (i % 4)] ?? 0);
                buf = buf.subarray(off + len);
                if (opcode === 1) peer.messages.push(JSON.parse(data.toString('utf8')) as RunnerToServer);
                else if (opcode === 8 && !peer.closed) {
                    peer.closed = true;
                    socket.end(frame(8, data.subarray(0, 2)));
                }
            }
        });
        socket.on('error', () => undefined);
        socket.on('close', () => {
            peer.closed = true;
        });
        peers.push(peer);
        waiting.shift()?.(peer);
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address() as AddressInfo;
            let seen = 0;
            resolve({
                server,
                url: `http://127.0.0.1:${port}/`,
                peers,
                next: () => {
                    const have = peers[seen];
                    seen++;
                    return have ? Promise.resolve(have) : new Promise<IPeer>((r) => waiting.push(r));
                },
            });
        });
    });
}

async function until<T>(fn: () => T | undefined | null | false, timeoutMs = 10_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > deadline) throw new Error('timed out waiting');
        await new Promise((r) => setTimeout(r, 15));
    }
}

const resultOf = (peer: IPeer, jobId: string, from = 0) =>
    until(() => peer.messages.slice(from).find((m): m is Extract<RunnerToServer, { type: 'job.result' }> => m.type === 'job.result' && m.job_id === jobId));

function base(url: string, extra: Partial<Parameters<typeof startRunner>[0]> = {}) {
    const lines: string[] = [];
    const stateDir = mkdtempSync(join(root, 'state-'));
    return {
        lines,
        stateDir,
        opts: {
            url,
            token: 'atrn_tok',
            name: 'laptop',
            workspace: join(root, 'ws'),
            proxyPort: 0,
            aiEnabled: false,
            stateDir,
            heartbeatMs: 40,
            capabilities: CAPS,
            log: (l: string) => lines.push(l),
            opener: async () => 'Finder',
            ...extra,
        },
    };
}

describe('runner client', () => {
    it('says hello with its token and capabilities, goes online on welcome and heartbeats', async () => {
        const srv = await wsServer();
        const { opts, lines, stateDir } = base(srv.url);
        const runner = await startRunner(opts);
        try {
            const peer = await srv.next();
            expect(peer.url).toBe('/api/runners/connect');
            expect(peer.headers['authorization']).toBe('Bearer atrn_tok');
            const hello = await until(() => peer.messages.find((m) => m.type === 'hello'));
            // W11 (9a877062): the probe stamps the env file path, its keys and the probe time on the given capabilities.
            const caps = { ...CAPS, env_keys: [], env_file: join(stateDir, 'env'), probed_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) };
            expect(hello).toMatchObject({ version: RUNNER_VERSION, protocol: RUNNER_PROTOCOL_VERSION, capabilities: caps, live_jobs: [], live_sessions: [] });
            // A message type this runner does not know is ignored.
            peer.sendRaw(JSON.stringify({ type: 'mystery' }));
            peer.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            expect(await runner.ready).toBe('r-1');
            expect(lines).toContain('[runner] laptop is online');
            expect(lines.some((l) => l.startsWith('[runner] SIMULATED'))).toBe(true);
            await until(() => peer.messages.some((m) => m.type === 'heartbeat'));
            runner.disconnect(10);
            const again = await srv.next();
            await until(() => again.messages.some((m) => m.type === 'hello'));
        } finally {
            await runner.stop();
            // A reconnect scheduled after stop does nothing.
            runner.disconnect(1);
            await new Promise((r) => setTimeout(r, 100));
            srv.server.close();
        }
        // Outside `finally`, so a failure above is reported as itself, not as a peer count.
        expect(srv.peers).toHaveLength(2);
    });

    it('runs jobs, ignores junk frames, keeps each result on disk until the server acks it', async () => {
        const srv = await wsServer();
        const { opts, stateDir, lines } = base(srv.url);
        const runner = await startRunner(opts);
        try {
            const peer = await srv.next();
            peer.sendRaw('not json');
            peer.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            await runner.ready;

            peer.send({ type: 'job.start', job_id: 'job/1:home', job_type: 'local.rpc', payload: { op: 'fs.home' } });
            const home = await resultOf(peer, 'job/1:home');
            expect(home.ok).toBe(true);
            expect(lines).toContain('[job] local.rpc job/1:home');
            const files = () => readdirSync(join(stateDir, 'results'));
            expect(files()).toEqual(['job_1_home.json']);
            peer.send({ type: 'ack', job_id: 'job/1:home' });
            await until(() => files().length === 0);

            peer.send({ type: 'job.start', job_id: 'bad', job_type: 'local.rpc', payload: { op: 'fs.list', path: join(root, 'missing') } });
            expect(await resultOf(peer, 'bad')).toMatchObject({ ok: false, error: 'Path not found' });

            // A binary frame carries the same JSON.
            peer.sendRaw(JSON.stringify({ type: 'job.start', job_id: 'bin', job_type: 'prompt.oneshot', payload: { prompt: 'hi', cli: 'claude', model: 'haiku', format: 'text' } }), 2);
            expect(await resultOf(peer, 'bin')).toMatchObject({ ok: true, result: { simulated: true } });

            peer.send({ type: 'job.start', job_id: 'script', job_type: 'repo.op', payload: { op: 'testScript', body_sh: 'exit 0', evidence: {} } });
            expect(await resultOf(peer, 'script')).toMatchObject({ ok: true, result: { kind: 'passed' } });

            peer.send({ type: 'job.start', job_id: 'cmd', job_type: 'command.run', payload: { run_id: 'r', repos: [{ id: 'x', name: 'x', url: 'x', default_branch: 'main' }], branch: 'b', repo_id: 'x', command: 'echo hi', timeout_ms: 1000, redact: [], log: { step_id: 's', step_label: 'S' } } });
            expect(await resultOf(peer, 'cmd')).toMatchObject({ ok: true, result: { kind: 'unavailable' } });

            peer.send({ type: 'job.start', job_id: 'step', job_type: 'step.exec', payload: { run_id: 'r', repos: [{ id: 'x', name: 'x', url: 'x', default_branch: 'main' }], branch: 'b', repo_id: 'x', action: { kind: 'extract', spec: { file: 'a.json', mode: 'json', pattern: 'v', var: 'v' } } } });
            expect(await resultOf(peer, 'step')).toMatchObject({ ok: true, result: { kind: 'unavailable', reason: 'the checkout is not on this runner' } });

            peer.send({ type: 'job.start', job_id: 'git', job_type: 'git.op', payload: { run_id: 'r', repos: [], branch: 'b', repo_id: 'x', op: 'exec', args: ['status'] } });
            expect(await resultOf(peer, 'git')).toMatchObject({ ok: false, error: 'Repo x is not part of this run' });

            peer.send({ type: 'job.start', job_id: 'co', job_type: 'checkout.prepare', payload: { run_id: 'r', repos: [{ id: 'nope', name: 'nope', url: join(root, 'no-such-origin'), default_branch: 'main' }], branch: 'b', push_upstream: false, commit_message: null } });
            expect(await resultOf(peer, 'co')).toMatchObject({ ok: false });
            expect(peer.messages.some((m) => m.type === 'job.event' && m.job_id === 'co' && m.stream === 'progress' && m.lines[0]?.includes('cloning'))).toBe(true);

            // Terminal traffic for a session this runner does not host.
            peer.send({ type: 'pty.attach', session_id: 's-1', viewer: 'v-1' });
            await until(() => peer.messages.find((m) => m.type === 'session.status' && m.status === 'not_live' && m.viewer === 'v-1'));
            peer.send({ type: 'pty.input', session_id: 's-1', data: 'ls' });
            peer.send({ type: 'pty.detach', session_id: 's-1', viewer: 'v-1' });
            peer.send({ type: 'job.start', job_id: 'term', job_type: 'terminal', payload: { action: 'pause', session_id: 's-1' } });
            expect(await resultOf(peer, 'term')).toMatchObject({ ok: true, result: {} });
            // A terminal whose CLI is missing: its session token is allowed on the proxy, then revoked.
            process.env['ATLAS_CLAUDE_BINARY'] = join(root, 'missing-cli.exe');
            try {
                peer.send({
                    type: 'job.start',
                    job_id: 'term-miss',
                    job_type: 'terminal',
                    payload: { action: 'start', session_id: 's-2', cli: 'claude', model: 'm', cli_session_id: 'c', checkout: null, folder: root, bundle: {}, setup: [], redact: [], initial_prompt: null, session_token: 'ats_x', idle_ms: 1000 },
                });
                expect(await resultOf(peer, 'term-miss')).toMatchObject({ ok: false });
            } finally {
                delete process.env['ATLAS_CLAUDE_BINARY'];
            }
        } finally {
            await runner.stop();
            srv.server.close();
        }
    });

    it('streams a simulated agent run, dedupes a resent start, cancels, and resends a stored result', async () => {
        const srv = await wsServer();
        const { opts } = base(srv.url);
        const runner = await startRunner(opts);
        try {
            const peer = await srv.next();
            peer.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            await runner.ready;
            const agent = {
                run_id: 'agent-run-1',
                agent: { id: 'a', slug: 'coder', cli: 'claude', model: 'sonnet', effort: null },
                item_attached: false,
                checkout: null,
                bundle: {},
                home_files: {},
                setup: [],
                redact: [],
                run_token: 'atr_client',
                checklist_ids: [],
            };
            peer.send({ type: 'job.start', job_id: 'a-1', job_type: 'agent.run', payload: agent });
            const done = await resultOf(peer, 'a-1');
            expect(done).toMatchObject({ ok: true, result: { exit: 0 } });
            expect(peer.messages.filter((m) => m.type === 'job.event' && m.job_id === 'a-1' && m.stream === 'stdout')).toHaveLength(5);

            // A resent start for an answered job only resends the answer.
            const before = peer.messages.length;
            peer.send({ type: 'job.start', job_id: 'a-1', job_type: 'agent.run', payload: agent });
            await resultOf(peer, 'a-1', before);

            peer.send({ type: 'job.start', job_id: 'a-2', job_type: 'agent.run', payload: agent });
            await until(() => runner.liveJobs().includes('a-2'));
            peer.send({ type: 'job.start', job_id: 'a-2', job_type: 'agent.run', payload: agent });
            peer.send({ type: 'job.cancel', job_id: 'a-2' });
            peer.send({ type: 'job.cancel', job_id: 'unknown' });
            expect(await resultOf(peer, 'a-2')).toMatchObject({ ok: true, result: { exit: null } });
            expect(peer.messages.filter((m) => m.type === 'job.result' && m.job_id === 'a-2')).toHaveLength(1);
        } finally {
            await runner.stop();
            srv.server.close();
        }
    });

    it('reconnects after a drop, reports live jobs in hello and resends results the server never acked', async () => {
        const srv = await wsServer();
        const { opts, stateDir } = base(srv.url);
        const runner = await startRunner(opts);
        try {
            const first = await srv.next();
            first.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            await runner.ready;
            first.send({ type: 'job.start', job_id: 'j-1', job_type: 'local.rpc', payload: { op: 'fs.home' } });
            await resultOf(first, 'j-1');
            // Junk in the spool is dropped; other files are left alone.
            writeFileSync(join(stateDir, 'results', 'broken.json'), '{', 'utf8');
            writeFileSync(join(stateDir, 'results', 'notes.txt'), 'x', 'utf8');
            first.drop();

            const second = await srv.next();
            expect(await until(() => second.messages.find((m) => m.type === 'hello'))).toBeTruthy();
            second.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            expect(await resultOf(second, 'j-1')).toMatchObject({ ok: true });
            expect(existsSync(join(stateDir, 'results', 'broken.json'))).toBe(false);
            expect(existsSync(join(stateDir, 'results', 'notes.txt'))).toBe(true);

            // A blip while a job runs: the result waits on disk and goes out after the reconnect.
            second.send({ type: 'job.start', job_id: 'j-2', job_type: 'agent.run', payload: { run_id: 'x', agent: { id: 'a', slug: 's', cli: 'claude', model: 'm', effort: null }, item_attached: false, checkout: null, bundle: {}, home_files: {}, setup: [], redact: [], run_token: 'atr_blip', checklist_ids: [] } });
            await until(() => runner.liveJobs().includes('j-2'));
            runner.disconnect(50);
            const third = await srv.next();
            const hello = await until(() => third.messages.find((m): m is Extract<RunnerToServer, { type: 'hello' }> => m.type === 'hello'));
            expect(Array.isArray(hello.live_jobs)).toBe(true);
            await until(() => !runner.liveJobs().includes('j-2'));
            third.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            expect(await resultOf(third, 'j-2')).toMatchObject({ ok: true, result: { exit: 0 } });

            // Disconnecting with no socket only schedules the reconnect, which stop() cancels.
            runner.disconnect(10_000);
            runner.disconnect(10_000);
        } finally {
            await runner.stop();
            srv.server.close();
        }
    });

    it('stops for good when the server refuses it', async () => {
        const srv = await wsServer();
        for (const how of ['message', 'code', 'policy'] as const) {
            const { opts, lines } = base(srv.url);
            const runner = await startRunner(opts);
            const peer = await srv.next();
            if (how === 'message') {
                peer.send({ type: 'refused', reason: 'version', message: 'Update your runner' });
                await expect(runner.ready).rejects.toThrow('Update your runner');
                expect(lines).toContain('[runner] refused: Update your runner');
                peer.close(1000);
            } else if (how === 'code') {
                peer.close(RUNNER_CLOSE.refused, 'revoked');
                await expect(runner.ready).rejects.toThrow('revoked');
            } else {
                peer.close(1008);
                await expect(runner.ready).rejects.toThrow('The server refused this runner');
            }
            await new Promise((r) => setTimeout(r, 1_200));
            expect(srv.peers.filter((p) => p === peer)).toHaveLength(1);
            await runner.stop();
        }
        // Nobody reconnected after any refusal.
        expect(srv.peers).toHaveLength(3);
        srv.server.close();
    });

    it('keeps retrying while another process holds its name (the old claim may be from a crashed API replica)', async () => {
        const srv = await wsServer();
        const { opts, lines } = base(srv.url);
        const runner = await startRunner(opts);
        try {
            const peer = await srv.next();
            peer.send({ type: 'refused', reason: 'already_connected', message: 'Runner "laptop" is already connected from another process.' });
            peer.close(RUNNER_CLOSE.refused, 'already connected');
            const again = await srv.next();
            again.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            await expect(runner.ready).resolves.toBe('r-1');
            expect(lines.some((l) => l.includes('already connected from another process') && l.includes('retrying'))).toBe(true);
        } finally {
            await runner.stop();
            srv.server.close();
        }
    });

    it('reports a refusal that comes after it was online (revoked while connected)', async () => {
        const srv = await wsServer();
        const { opts } = base(srv.url);
        const runner = await startRunner(opts);
        const peer = await srv.next();
        peer.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
        await runner.ready;
        peer.send({ type: 'refused', reason: 'revoked', message: 'This runner was revoked.' });
        peer.close(RUNNER_CLOSE.refused, 'revoked');
        expect((await runner.refused).message).toBe('This runner was revoked.');
        await runner.stop();
        srv.server.close();
    });

    it('ends on a revoked token refused at the upgrade (HTTP 401), but keeps retrying a server that is merely down', async () => {
        let status = 503;
        const server = createServer((_req, res) => {
            res.statusCode = status;
            res.end('{}');
        });
        let upgrades = 0;
        server.on('upgrade', (_req, socket: Duplex) => {
            upgrades++;
            socket.end(`HTTP/1.1 ${status} Nope\r\nContent-Length: 0\r\n\r\n`);
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        const { opts, lines } = base(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
        const runner = await startRunner(opts);
        // 503: not a verdict on the token; the runner retries with backoff.
        await until(() => upgrades >= 2, 10_000);
        status = 401;
        const err = await runner.refused;
        expect(err.message).toMatch(/no longer accepts this runner's token .*atlas-runner configure --url .* --name laptop/);
        await expect(runner.ready).rejects.toThrow(/no longer accepts/);
        expect(lines.some((l) => l.startsWith('[runner] refused: The server no longer accepts'))).toBe(true);
        const seen = upgrades;
        await new Promise((r) => setTimeout(r, 2_500));
        expect(upgrades).toBe(seen);
        await runner.stop();
        server.close();
    });

    it('keeps waiting for a server that is not listening at all', async () => {
        const closed = createServer();
        await new Promise<void>((r) => closed.listen(0, '127.0.0.1', () => r()));
        const { port } = closed.address() as AddressInfo;
        await new Promise<void>((r) => closed.close(() => r()));
        const runner = await startRunner(base(`http://127.0.0.1:${port}`).opts);
        const outcome = await Promise.race([runner.refused.then(() => 'refused'), new Promise((r) => setTimeout(() => r('still trying'), 1_500))]);
        expect(outcome).toBe('still trying');
        await runner.stop();
    });

    it('says which runner holds its proxy port when that port is taken', async () => {
        const blocker = createServer();
        await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
        const { port } = blocker.address() as AddressInfo;
        const { opts } = base('http://127.0.0.1:1', { proxyPort: port });
        await expect(startRunner(opts)).rejects.toThrow(`Port ${port} (this runner's local MCP proxy) is in use: runner "laptop" may already be running`);
        // Any other failure is passed through as it is.
        await expect(startRunner(base('http://127.0.0.1:1', { proxyPort: -1 }).opts)).rejects.toThrow(/port/i);
        blocker.close();
    });

    it('kill aborts running jobs without keeping their results', async () => {
        const srv = await wsServer();
        const { opts, stateDir } = base(srv.url);
        const runner = await startRunner(opts);
        const peer = await srv.next();
        peer.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
        await runner.ready;
        peer.send({ type: 'job.start', job_id: 'k-1', job_type: 'agent.run', payload: { run_id: 'x', agent: { id: 'a', slug: 's', cli: 'claude', model: 'm', effort: null }, item_attached: false, checkout: null, bundle: {}, home_files: {}, setup: [], redact: [], run_token: 'atr_kill', checklist_ids: [] } });
        await until(() => runner.liveJobs().includes('k-1'));
        await runner.kill();
        await until(() => runner.liveJobs().length === 0);
        expect(readdirSync(join(stateDir, 'results'))).toEqual([]);
        srv.server.close();
    });

    it('defaults: probes the machine, runs real AI unless ATLAS_AI_ENABLED=false, keeps state under the runner folder and logs to stdout', async () => {
        const srv = await wsServer();
        process.env['ATLAS_RUNNER_HOME'] = join(root, 'home');
        delete process.env['ATLAS_AI_ENABLED'];
        const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        try {
            const runner = await startRunner({ url: srv.url, token: 't', name: 'desk', workspace: join(root, 'ws2'), proxyPort: 0 });
            const peer = await srv.next();
            const hello = await until(() => peer.messages.find((m): m is Extract<RunnerToServer, { type: 'hello' }> => m.type === 'hello'));
            expect(hello.capabilities.simulated).toBe(false);
            expect(probe.calls).toEqual([true]);
            peer.send({ type: 'welcome', runner_id: 'r-2', name: 'desk' });
            await runner.ready;
            expect(write).toHaveBeenCalledWith('[runner] desk is online\n');
            expect(existsSync(join(root, 'home', 'desk', 'results'))).toBe(true);
            peer.send({ type: 'job.start', job_id: 'd-1', job_type: 'local.rpc', payload: { op: 'fs.home' } });
            expect(await resultOf(peer, 'd-1')).toMatchObject({ ok: true });
            await runner.stop();
        } finally {
            write.mockRestore();
            delete process.env['ATLAS_AI_ENABLED'];
            delete process.env['ATLAS_RUNNER_HOME'];
            srv.server.close();
        }
    });
});

describe.skipIf(process.platform === 'win32')('runner client: env file and Re-check (W11 Tasks 2–3, fix round M7)', () => {
    const SECRET = 'client-secret-12345';
    const writeEnv = (stateDir: string, text: string, mode = 0o600) => {
        writeFileSync(join(stateDir, 'env'), text);
        chmodSync(join(stateDir, 'env'), mode);
    };

    it('masks env values in hello capabilities, job events, result text, a failed job error and the result file; jobs get the env file', async () => {
        const srv = await wsServer();
        const { opts, stateDir, lines } = base(srv.url, { capabilities: { ...CAPS, versions: { git: `git ${SECRET}` } } });
        writeEnv(stateDir, `SECRET_TOKEN=${SECRET}\nnot a pair\n`);
        const runner = await startRunner(opts);
        // Parse warnings go to the runner's log at start.
        expect(lines).toContain('[runner] env file line 2 ignored: no "="');
        try {
            const peer = await srv.next();
            const hello = await until(() => peer.messages.find((m): m is Extract<RunnerToServer, { type: 'hello' }> => m.type === 'hello'));
            expect(hello.capabilities.versions).toEqual({ git: 'git ***' });
            expect(hello.capabilities.env_keys).toEqual(['SECRET_TOKEN']);
            peer.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            await runner.ready;

            // The env file reaches the job, and the value comes back masked in its result text.
            peer.send({ type: 'job.start', job_id: 'env-1', job_type: 'repo.op', payload: { op: 'testScript', body_sh: 'echo "v=$SECRET_TOKEN"; exit 1', evidence: {} } });
            expect(await resultOf(peer, 'env-1')).toMatchObject({ ok: true, result: { kind: 'failed', output: 'v=***' } });
            // Kept on disk for a resend already masked.
            expect(readFileSync(join(stateDir, 'results', 'env-1.json'), 'utf8')).not.toContain(SECRET);

            // A progress line and a failed job's error both carry the value: a clone of a path named after it.
            const url = join(root, `${SECRET}-missing`);
            peer.send({ type: 'job.start', job_id: 'env-2', job_type: 'checkout.prepare', payload: { run_id: 'r', repos: [{ id: 'nope', name: 'nope', url, default_branch: 'main' }], branch: 'b', push_upstream: false, commit_message: null } });
            const failed = await resultOf(peer, 'env-2');
            expect(failed.ok).toBe(false);
            const events = peer.messages.filter((m): m is Extract<RunnerToServer, { type: 'job.event' }> => m.type === 'job.event' && m.job_id === 'env-2');
            expect(events.some((e) => e.lines.some((l) => l.includes('cloning') && l.includes('***')))).toBe(true);
            expect(JSON.stringify(peer.messages)).not.toContain(SECRET);
        } finally {
            await runner.stop();
            srv.server.close();
        }
    });

    it('a group-readable env file refuses start', async () => {
        const { opts, stateDir } = base('http://127.0.0.1:1/');
        writeEnv(stateDir, 'A=b\n', 0o640);
        await expect(startRunner(opts)).rejects.toThrow(`${join(stateDir, 'env')} is readable by other users. Run: chmod 600 ${join(stateDir, 'env')}`);
    });

    it('on probe re-reads the env file and re-sends capabilities; a now group-readable file keeps the old env; hello carries the latest', async () => {
        const srv = await wsServer();
        const { opts, stateDir, lines } = base(srv.url);
        writeEnv(stateDir, 'FIRST_KEY=first-value-1\n');
        const runner = await startRunner(opts);
        try {
            const peer = await srv.next();
            peer.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            await runner.ready;
            const caps = (from: number) => until(() => peer.messages.slice(from).find((m): m is Extract<RunnerToServer, { type: 'capabilities' }> => m.type === 'capabilities'));

            writeEnv(stateDir, 'SECOND_KEY=second-value-2\n');
            let from = peer.messages.length;
            peer.send({ type: 'probe' });
            expect((await caps(from)).capabilities.env_keys).toEqual(['SECOND_KEY']);
            expect(lines).toContain('[runner] re-checked: 0 tools, 1 env keys');

            writeEnv(stateDir, 'THIRD_KEY=third-value-3\n', 0o644);
            from = peer.messages.length;
            peer.send({ type: 'probe' });
            const kept = await caps(from);
            expect(kept.capabilities.env_keys).toEqual(['SECOND_KEY']);
            expect(lines.some((l) => l.startsWith('[runner] ') && l.includes('is readable by other users. Run: chmod 600'))).toBe(true);
            // The old values stay masked (add-only), the new file's value was never read.
            expect(JSON.stringify(kept)).not.toContain('second-value-2');

            runner.disconnect(10);
            const again = await srv.next();
            const hello = await until(() => again.messages.find((m): m is Extract<RunnerToServer, { type: 'hello' }> => m.type === 'hello'));
            expect(hello.capabilities).toEqual(kept.capabilities);
        } finally {
            await runner.stop();
            srv.server.close();
        }
    });

    it('M7) a second probe while one runs joins it: one probe, one capabilities message', async () => {
        const srv = await wsServer();
        // No given capabilities: the (mocked) machine probe runs.
        const { capabilities: _given, ...opts } = base(srv.url).opts;
        const runner = await startRunner(opts);
        try {
            const peer = await srv.next();
            peer.send({ type: 'welcome', runner_id: 'r-1', name: 'laptop' });
            await runner.ready;
            probe.calls.length = 0;
            let release: () => void = () => undefined;
            probe.gate = new Promise<void>((r) => (release = r));
            const from = peer.messages.length;
            peer.send({ type: 'probe' });
            await until(() => probe.calls.length === 1);
            peer.send({ type: 'probe' });
            await new Promise((r) => setTimeout(r, 100));
            release();
            probe.gate = null;
            await until(() => peer.messages.slice(from).some((m) => m.type === 'capabilities'));
            await new Promise((r) => setTimeout(r, 100));
            expect(probe.calls).toHaveLength(1);
            expect(peer.messages.slice(from).filter((m) => m.type === 'capabilities')).toHaveLength(1);

            // Once it settled, the next Re-check probes again.
            peer.send({ type: 'probe' });
            await until(() => peer.messages.slice(from).filter((m) => m.type === 'capabilities').length === 2);
            expect(probe.calls).toHaveLength(2);
        } finally {
            probe.gate = null;
            await runner.stop();
            srv.server.close();
        }
    });
});
