// Runner end-to-end: the REAL `atlas-runner` CLI (packages/runner/bin, run
// through tsx exactly as `npm i -g …tgz` installs it) as a child process,
// registered through its own device-code flow, against this API listening on
// loopback in runner mode. AI is ON in the runner; `claude` on its PATH is
// tests/runner-e2e/fake-claude.mjs, `codex` is tests/runner-e2e/fake-codex.mjs
// and `gh` is tests/runner-e2e/fake-gh.cjs. Nothing in the gateway, the engine or the
// runner is mocked; the in-process twin is src/services/runner-integration.test.ts.
//
// The cases share one org, one project and two personal runners (plus a
// shared one that a single case registers and revokes) and run in order: the
// later chaos cases (restarts, revocation) build on the runners the first
// cases registered. Run: `pnpm -F @atlas/api test:runner-e2e`.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, Socket, type AddressInfo, type Server } from 'node:net';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RUNNER_CLOSE, RUNNER_PROTOCOL_VERSION, type ICommandRunResult, type ICheckoutPrepareResult, type IGitOpResult, type ILocalRpcResult, type IPromptOneshotResult } from '@atlas/shared';
import { buildApp } from '../../src/server.js';
import { TEST_ORIGIN } from '../_auth.js';
import { closeTestDb, testDb, truncateAll } from '../_pg-db.js';
import { insertAgent, insertItem } from '../_items.js';
import { testLicense } from '../_license.js';
import { ensureTestProject } from '../../src/services/test-project.js';
import { workflowsService } from '../../src/services/workflows.js';
import { kickWorkflowDispatch } from '../../src/services/workflow-engine.js';
import { ensureSetupToken } from '../../src/services/setup.js';
import { externalLinks } from '../../src/services/external-links.js';
import { callRunner, isRunnerOnline, resetRunnerGateway, runnerTimings } from '../../src/services/runner-rpc.js';

vi.mock('../../src/services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

const RUNNER_BIN = fileURLToPath(new URL('../../../runner/bin/atlas-runner.mjs', import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
const FAKE_GH = fileURLToPath(new URL('./fake-gh.cjs', import.meta.url));
const IS_WIN = process.platform === 'win32';

const scratch = mkdtempSync(join(tmpdir(), 'atlas-runner-e2e-'));
const fakeBin = join(scratch, 'bin');
const fakeClaude = join(fakeBin, IS_WIN ? 'claude.cmd' : 'claude');
const fakeCodex = join(fakeBin, IS_WIN ? 'codex.cmd' : 'codex');
const savedTimings = { ...runnerTimings };
const savedEnv = { ...process.env };

let app: FastifyInstance;
let port = 0;
let url = '';

// ── helpers ──────────────────────────────────────────────────────────────────

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 60_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 100));
    }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
    return new Promise((resolve) => {
        const s = createServer();
        s.listen(0, '127.0.0.1', () => {
            const p = (s.address() as AddressInfo).port;
            s.close(() => resolve(p));
        });
    });
}

async function listen(): Promise<void> {
    app = await buildApp({ logger: false });
    await app.listen({ port, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
    url = `http://127.0.0.1:${port}`;
}

/** A machine: its own HOME (CLI configs, transcripts), runner config root, workspace and proxy port. */
interface IMachine {
    home: string;
    workspace: string;
    proxyPort: number;
    env: NodeJS.ProcessEnv;
}

async function machine(label: string): Promise<IMachine> {
    const home = join(scratch, `home-${label}`);
    mkdirSync(home, { recursive: true });
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of ['DATABASE_URL', 'TEST_DATABASE_URL', 'ATLAS_EXECUTION', 'CLAUDE_CONFIG_DIR', 'ATLAS_RUNNER_SIM_STEP_MS']) delete env[k];
    Object.assign(env, {
        [pathKey]: `${fakeBin}${delimiter}${process.env[pathKey] ?? ''}`,
        HOME: home,
        USERPROFILE: home,
        COPILOT_HOME: join(home, '.copilot'),
        CODEX_HOME: join(home, '.codex'),
        ATLAS_RUNNER_HOME: join(home, '.atlas-runner'),
        ATLAS_AI_ENABLED: 'true',
        ATLAS_CLAUDE_BINARY: fakeClaude,
        ATLAS_CODEX_BINARY: fakeCodex,
        GIT_AUTHOR_NAME: `Runner ${label}`,
        GIT_AUTHOR_EMAIL: `${label}@runner.test`,
        GIT_COMMITTER_NAME: `Runner ${label}`,
        GIT_COMMITTER_EMAIL: `${label}@runner.test`,
    });
    // gh.exe is node.exe (see fake-gh.cjs): the preload makes it gh, and is a no-op in every other node.
    if (IS_WIN) env['NODE_OPTIONS'] = `${env['NODE_OPTIONS'] ?? ''} --require "${FAKE_GH.split('\\').join('/')}"`.trim();
    return { home, workspace: join(home, 'work'), proxyPort: await freePort(), env };
}

class RunnerProcess {
    out = '';
    readonly exited: Promise<number | null>;
    private readonly child: ChildProcess;

    constructor(args: string[], m: IMachine) {
        this.child = spawn(process.execPath, [RUNNER_BIN, ...args], { env: m.env, cwd: m.home, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        this.child.stdout?.on('data', (c: Buffer) => (this.out += c.toString()));
        this.child.stderr?.on('data', (c: Buffer) => (this.out += c.toString()));
        this.exited = new Promise((resolve) => this.child.on('exit', (code) => resolve(code)));
    }

    /** Hard kill (TerminateProcess / SIGKILL): no graceful shutdown, like a crash or a closed laptop lid. */
    async kill(): Promise<void> {
        if (this.child.exitCode !== null || this.child.signalCode !== null) return;
        this.child.kill('SIGKILL');
        await this.exited;
    }

    count(re: RegExp): number {
        return this.out.match(new RegExp(re.source, 'g'))?.length ?? 0;
    }
}

const live: RunnerProcess[] = [];

function runRunner(name: string, m: IMachine): RunnerProcess {
    const p = new RunnerProcess(['run', '--name', name], m);
    live.push(p);
    return p;
}

interface IRegistered {
    name: string;
    runnerId: string;
    token: string;
    m: IMachine;
    proc: RunnerProcess;
}

/** `atlas-runner configure` → code on stdout → the user approves → token saved; then `atlas-runner run`. */
async function register(cookie: string, name: string, m: IMachine, serverUrl = url, shared?: { labels: string[] }): Promise<IRegistered> {
    const configure = new RunnerProcess(['configure', '--url', serverUrl, '--name', name, '--workspace', m.workspace, '--proxy-port', String(m.proxyPort)], m);
    const code = await until('the device code on stdout', () => /enter code\s+(\S+)/.exec(configure.out)?.[1]);
    const payload = { user_code: code, approve: true, ...(shared ? { shared: true, labels: shared.labels } : {}) };
    const approve = await app.inject({ method: 'POST', url: '/api/runners/approve', headers: { cookie, origin: TEST_ORIGIN }, payload });
    expect(approve.statusCode).toBe(200);
    expect(await configure.exited).toBe(0);
    expect(configure.out).toContain(`Runner "${name}" is connected.`);
    const config = JSON.parse(readFileSync(join(m.home, '.atlas-runner', name, 'config.json'), 'utf8')) as { runner_id: string; token: string };
    const proc = runRunner(name, m);
    await until(`runner ${name} online`, () => proc.out.includes(`${name} is online`) && isRunnerOnline(config.runner_id));
    return { name, runnerId: config.runner_id, token: config.token, m, proc };
}

function cookieOf(res: { headers: Record<string, unknown> }): string {
    const raw = res.headers['set-cookie'];
    const first = (Array.isArray(raw) ? raw[0] : raw) as string;
    return first.split(';')[0] as string;
}

async function deliveryWorkflow(projectId: string): Promise<string> {
    // raises_pr off: only the PR case below turns it on.
    for (const id of workflowsService.templateAgentIds('delivery')) await insertAgent({ id, status: 'active' });
    const wf = await workflowsService.createFromTemplate('delivery', projectId);
    const graph = {
        ...wf.graph,
        nodes: wf.graph.nodes.map((n) => (n.type === 'script' ? { ...n, command: n.id === 'check-tests' ? 'node --test' : 'node -e "console.log(1)"' } : n)),
    };
    await testDb
        .updateTable('workflows')
        .set({ graph: JSON.stringify(graph), raises_pr: false, push_code: true, status: 'active', trigger: 'item_ready' })
        .where('id', '=', wf.id)
        .execute();
    return wf.id;
}

async function queueTask(projectId: string, workflowId: string, ownerId: string, title: string): Promise<string> {
    const repo = await testDb.selectFrom('project_repos').select('id').where('project_id', '=', projectId).executeTakeFirstOrThrow();
    const id = await insertItem({ type: 'task', project_id: projectId, title, status: 'ready', repo_ids: [repo.id] });
    await testDb.updateTable('items').set({ owner_user_id: ownerId, workflow_id: workflowId }).where('id', '=', id).execute();
    return id;
}

async function runOf(itemId: string) {
    return testDb.selectFrom('workflow_runs').selectAll().where('item_id', '=', itemId).where('parent_workflow_run_id', 'is', null).executeTakeFirst();
}

async function finished(itemId: string, timeoutMs = 150_000) {
    return until(
        'the run to leave running',
        async () => {
            const r = await runOf(itemId);
            return r && r.status !== 'running' ? r : null;
        },
        timeoutMs,
    );
}

/** The fake CLI's knobs for the next agent step on that machine. */
function tuneFakeClaude(m: IMachine, control: { lines?: number; sleepMs?: number }): void {
    writeFileSync(join(m.home, 'fake-claude.json'), JSON.stringify(control));
}

/** A TCP hop between a runner and the API that the test can cut (Wi-Fi blip, half-open socket). */
interface IHop {
    url: string;
    /** Drop the runner's side only: the server keeps a dead socket it has not noticed (half-open). */
    cutRunnerSide: () => void;
    close: () => Promise<void>;
}

function tcpHop(target: () => number): Promise<IHop> {
    const pairs: Array<{ down: Socket; up: Socket }> = [];
    const server: Server = createServer((down) => {
        const up = new Socket();
        up.connect(target(), '127.0.0.1');
        down.pipe(up);
        up.pipe(down);
        const pair = { down, up };
        pairs.push(pair);
        const forget = () => pairs.splice(pairs.indexOf(pair) >>> 0, 1);
        down.on('error', () => up.destroy());
        up.on('error', () => down.destroy());
        down.on('close', () => {
            forget();
            up.destroy();
        });
    });
    return new Promise((resolve) =>
        server.listen(0, '127.0.0.1', () =>
            resolve({
                url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
                cutRunnerSide: () => {
                    for (const p of pairs.splice(0)) {
                        p.down.unpipe(p.up);
                        p.up.unpipe(p.down);
                        p.down.destroy();
                        // `up` stays open and silent: the server sees no close.
                    }
                },
                close: () =>
                    new Promise<void>((r) => {
                        for (const p of pairs.splice(0)) {
                            p.down.destroy();
                            p.up.destroy();
                        }
                        server.close(() => r());
                    }),
            }),
        ),
    );
}

interface IStream {
    text: () => string;
    send: (s: string) => void;
    closed: Promise<void>;
}

function openStream(sessionId: string, cookie: string): Promise<IStream> {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/api/cli/sessions/${sessionId}/stream`, { headers: { cookie, origin: TEST_ORIGIN } } as unknown as string[]);
        ws.binaryType = 'arraybuffer';
        let buf = '';
        let onClosed: () => void = () => undefined;
        const closed = new Promise<void>((r) => (onClosed = r));
        ws.onmessage = (ev) => {
            buf += typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString('utf8');
        };
        ws.onclose = () => onClosed();
        ws.onerror = () => reject(new Error('stream failed'));
        ws.onopen = () => resolve({ text: () => buf, send: (s) => ws.send(s), closed });
    });
}

// ── state shared by the ordered cases ────────────────────────────────────────

let admin = { id: '', cookie: '' };
let member = { id: '', cookie: '' };
let projectId = '';
let workflowId = '';
let a: IRegistered;
let b: IRegistered;
let hop: IHop;

beforeAll(async () => {
    mkdirSync(fakeBin, { recursive: true });
    for (const [shim, script] of [
        [fakeClaude, FAKE_CLAUDE],
        [fakeCodex, FAKE_CODEX],
    ] as const) {
        if (IS_WIN) writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
        else {
            writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
            chmodSync(shim, 0o755);
        }
    }
    if (IS_WIN) {
        try {
            linkSync(process.execPath, join(fakeBin, 'gh.exe'));
        } catch {
            copyFileSync(process.execPath, join(fakeBin, 'gh.exe'));
        }
    } else {
        writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`);
        chmodSync(join(fakeBin, 'gh'), 0o755);
    }
    process.env['ATLAS_AI_ENABLED'] = 'false';
    process.env['ATLAS_WORKSPACE_PATH'] = join(scratch, 'server-workspace');
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) process.env[k] = 'Runner E2E';
    for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) process.env[k] = 'e2e@runner.test';
    await truncateAll();
    await listen();

    // First-boot setup creates the break-glass admin and signs them in.
    const token = (await ensureSetupToken({ warn: () => undefined })) as string;
    const setup = await app.inject({
        method: 'POST',
        url: '/api/setup',
        headers: { origin: TEST_ORIGIN },
        payload: { setup_token: token, admin: { email: 'ada@acme.test', display_name: 'Ada', password: 'correct horse battery' }, org_name: 'Acme', scheduling_timezone: 'UTC', license: testLicense({ mode: 'offline' }) },
    });
    expect(setup.statusCode).toBe(201);
    admin = { id: (setup.json() as { user: { id: string } }).user?.id ?? '', cookie: cookieOf(setup) };
    if (!admin.id) admin.id = (await testDb.selectFrom('users').select('id').where('email', '=', 'ada@acme.test').executeTakeFirstOrThrow()).id;

    const created = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: admin.cookie, origin: TEST_ORIGIN },
        payload: { email: 'bob@acme.test', display_name: 'Bob', org_role: 'member', password: 'another long password' },
    });
    expect(created.statusCode).toBe(201);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: TEST_ORIGIN }, payload: { email: 'bob@acme.test', password: 'another long password' } });
    expect(login.statusCode).toBe(200);
    member = { id: (login.json() as { id: string }).id, cookie: cookieOf(login) };

    projectId = await ensureTestProject();
    await testDb.insertInto('project_members').values({ project_id: projectId, user_id: member.id, role: 'member' }).onConflict((oc) => oc.doNothing()).execute();
    workflowId = await deliveryWorkflow(projectId);
}, 120_000);

afterAll(async () => {
    for (const p of live) await p.kill();
    await hop?.close();
    resetRunnerGateway();
    Object.assign(runnerTimings, savedTimings);
    await app?.close();
    for (const k of ['ATLAS_AI_ENABLED', 'ATLAS_WORKSPACE_PATH', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
    }
    await closeTestDb();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

// ── the cases ────────────────────────────────────────────────────────────────

describe('atlas-runner process ↔ API (runner mode)', () => {
    it('registers through `atlas-runner configure`, comes online and reports what it probed', async () => {
        const m = await machine('ada');
        a = await register(admin.cookie, 'laptop', m);

        const mine = await app.inject({ method: 'GET', url: '/api/runners', headers: { cookie: admin.cookie } });
        const row = (mine.json() as Array<{ id: string; status: string; capabilities: { claude: boolean; simulated: boolean; versions: Record<string, string> } }>)[0];
        expect(row).toMatchObject({ id: a.runnerId, status: 'online' });
        expect(row?.capabilities.claude).toBe(true);
        expect(row?.capabilities.simulated).toBe(false);
        expect(row?.capabilities.versions['claude']).toContain('fake-claude e2e');
        expect(row?.capabilities.versions['codex']).toBe('codex-cli 9.9.9 (fake-codex e2e)');
        // configure registered the runner's local proxy as the `atlas` MCP server for the claude it found.
        const claudeJson = JSON.parse(readFileSync(join(m.home, '.claude.json'), 'utf8')) as { mcpServers: Record<string, { url: string }> };
        expect(claudeJson.mcpServers['atlas']?.url).toBe(`http://127.0.0.1:${m.proxyPort}/mcp`);
        // Bob's list does not show Ada's runner.
        expect((await app.inject({ method: 'GET', url: '/api/runners', headers: { cookie: member.cookie } })).json()).toEqual([]);
    });

    it('runs a Task end to end on the runner: checkout, real-CLI agent steps, Script steps, push', async () => {
        tuneFakeClaude(a.m, { lines: 3 });
        const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E happy path');
        await kickWorkflowDispatch('test');
        const run = await finished(itemId);
        expect({ status: run.status, park_reason: run.park_reason, runner_id: run.runner_id }).toEqual({ status: 'completed', park_reason: null, runner_id: a.runnerId });

        const jobs = await testDb.selectFrom('runner_jobs').select(['type', 'status', 'runner_id']).where('workflow_run_id', '=', run.id).execute();
        expect(new Set(jobs.map((j) => j.type))).toEqual(new Set(['checkout.prepare', 'agent.run', 'command.run', 'git.op']));
        expect(jobs.filter((j) => j.status !== 'done' || j.runner_id !== a.runnerId)).toEqual([]);
        // The runner process logged each job it ran.
        expect(a.proc.count(/\[job\] agent\.run /)).toBe(jobs.filter((j) => j.type === 'agent.run').length);

        const steps = await testDb.selectFrom('agent_runs').select(['status', 'outcome_kind', 'output_text']).where('workflow_run_id', '=', run.id).execute();
        expect(steps.length).toBeGreaterThanOrEqual(5);
        for (const s of steps) {
            expect(s).toMatchObject({ status: 'completed', outcome_kind: 'done' });
            // The CLI's transcript streamed back as job events.
            expect(s.output_text).toContain('fake-claude working on /atlas-');
        }
        const gates = await testDb.selectFrom('run_gate_results').select('verdict').where('workflow_run_id', '=', run.id).execute();
        expect(gates.map((g) => g.verdict)).toEqual(['pass', 'pass', 'pass']);

        // End pushed the branch from the runner's clone; the agent's file is in it, and
        // the agent reached the API through the runner's local proxy with its run token.
        const repo = await testDb.selectFrom('project_repos').select('git_path').where('project_id', '=', projectId).executeTakeFirstOrThrow();
        const branch = `atlas/wf/${itemId}`;
        const agentFile = execFileSync('git', ['-C', repo.git_path, 'show', `${branch}:e2e-agent.txt`], { encoding: 'utf8' });
        expect(agentFile).toContain('proxy_authorized=200');
        expect(agentFile).toContain('proxy_bogus=401');
        expect(execFileSync('git', ['-C', repo.git_path, 'log', '-1', '--format=%an', branch], { encoding: 'utf8' }).trim()).toBe('Runner ada');
        // With no live job the proxy admits nobody.
        expect((await fetch(`http://127.0.0.1:${a.m.proxyPort}/api/agents`)).status).toBe(401);
        expect((await fetch(`http://127.0.0.1:${a.m.proxyPort}/mcp`, { method: 'POST', headers: { authorization: 'Bearer atr_x' }, body: '{}' })).status).toBe(401);
    });

    it('closes a Task whose PR merged on a repo with no server credential: the owner’s runner reads it with its gh', async () => {
        await testDb.updateTable('workflows').set({ raises_pr: true }).where('id', '=', workflowId).execute();
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E PR via runner gh');
            await kickWorkflowDispatch('test');
            expect(await finished(itemId)).toMatchObject({ status: 'completed', runner_id: a.runnerId });
            const repo = await testDb.selectFrom('project_repos').select('credential_id').where('project_id', '=', projectId).executeTakeFirstOrThrow();
            expect(repo.credential_id).toBeNull();
            const statusOf = async () => (await testDb.selectFrom('items').select('status').where('id', '=', itemId).executeTakeFirstOrThrow()).status;
            const link = () => testDb.selectFrom('item_external_links').select(['url', 'pr_state']).where('item_id', '=', itemId).executeTakeFirstOrThrow();
            // The fake gh opened the PR from the runner; the Task waits for review.
            expect(await link()).toEqual({ url: 'https://github.com/atlas-e2e-fake/repo/pull/7', pr_state: null });
            expect(await statusOf()).toBe('in_review');

            const tick = async () => {
                await testDb.updateTable('item_external_links').set({ pr_state_checked_at: null }).where('item_id', '=', itemId).execute();
                await externalLinks.syncReviewedTaskPrs();
            };
            await tick();
            expect((await link()).pr_state).toBe('open');
            expect(await statusOf()).toBe('in_review');

            writeFileSync(join(a.m.home, 'fake-gh.json'), JSON.stringify({ state: 'MERGED' }));
            await tick();
            expect((await link()).pr_state).toBe('merged');
            expect(await statusOf()).toBe('done');
            expect(a.proc.count(/\[job\] local\.rpc /)).toBeGreaterThanOrEqual(2);
        } finally {
            await testDb.updateTable('workflows').set({ raises_pr: false }).where('id', '=', workflowId).execute();
        }
    });

    it('a) runs a Codex Task end to end on the runner and opens the PR', async () => {
        const agentIds = [...new Set(workflowsService.templateAgentIds('delivery'))];
        const saved = await testDb.selectFrom('agents').select(['id', 'cli', 'model', 'prompt_md']).where('id', 'in', agentIds).execute();
        // Only agents with a body get a staged `.claude/commands/atlas-<slug>.md`; the seeded ones here have none.
        await testDb.updateTable('agents').set({ cli: 'codex', model: 'gpt-5.3-codex', prompt_md: 'Do the e2e step.' }).where('id', 'in', agentIds).execute();
        await testDb.updateTable('workflows').set({ raises_pr: true }).where('id', '=', workflowId).execute();
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E Codex happy path');
            await kickWorkflowDispatch('test');
            const run = await finished(itemId);
            expect({ status: run.status, park_reason: run.park_reason, runner_id: run.runner_id }).toEqual({ status: 'completed', park_reason: null, runner_id: a.runnerId });

            const steps = await testDb
                .selectFrom('agent_runs')
                .select(['status', 'outcome_kind', 'output_text', 'input_tokens', 'cache_read_tokens', 'output_tokens', 'total_cost_usd', 'trace_summary'])
                .where('workflow_run_id', '=', run.id)
                .execute();
            expect(steps.length).toBeGreaterThanOrEqual(5);
            for (const step of steps) {
                expect(step).toMatchObject({ status: 'completed', outcome_kind: 'done', input_tokens: 6, cache_read_tokens: 4, output_tokens: 20, total_cost_usd: null });
                expect(step.output_text).toContain('fake-codex working on Follow the instructions in .claude/commands/atlas-');
                expect(step.trace_summary).toMatchObject({ source: 'codex', tools: { command_execution: 1, file_change: 1 } });
            }

            const repo = await testDb.selectFrom('project_repos').select('git_path').where('project_id', '=', projectId).executeTakeFirstOrThrow();
            const agentFile = execFileSync('git', ['-C', repo.git_path, 'show', `atlas/wf/${itemId}:e2e-agent.txt`], { encoding: 'utf8' });
            expect(agentFile).toContain('proxy_authorized=200');
            expect(agentFile).toContain('proxy_bogus=401');
            // The pointer prompt names a command file that was staged in the run's folder.
            expect(agentFile).toContain('command_file=true');
            // The run token reaches codex by env var name only, never in argv.
            expect(agentFile).toContain('token_in_argv=false');
            expect(agentFile).toContain('bearer_token_env_var=ATLAS_RUN_TOKEN');
            const link = await testDb.selectFrom('item_external_links').select('url').where('item_id', '=', itemId).executeTakeFirstOrThrow();
            expect(link.url).toMatch(/\/pull\/\d+$/);
        } finally {
            await testDb.updateTable('workflows').set({ raises_pr: false }).where('id', '=', workflowId).execute();
            for (const s of saved) await testDb.updateTable('agents').set({ cli: s.cli, model: s.model, prompt_md: s.prompt_md }).where('id', '=', s.id).execute();
        }
    });

    it('b) relays a Codex terminal and stores its transcript on Stop', async () => {
        const created = await app.inject({ method: 'POST', url: '/api/cli/sessions', headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { project_id: projectId, branch_name: 'e2e-codex-term', cli: 'codex' } });
        expect(created.statusCode).toBe(201);
        const session = created.json() as { id: string; runner_id: string };
        expect(session.runner_id).toBe(a.runnerId);

        const viewer = await openStream(session.id, admin.cookie);
        await until('the PTY greeting', () => viewer.text().includes('[fake-codex] new session'));
        viewer.send('hello codex\r');
        await until('the typed line echoed back', () => viewer.text().includes('echo: hello codex'));

        const stopped = await app.inject({ method: 'POST', url: `/api/cli/sessions/${session.id}/stop`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: {} });
        expect(stopped.statusCode).toBe(200);
        await viewer.closed;
        const row = await testDb.selectFrom('cli_sessions').select(['transcript_jsonl', 'output_tokens', 'total_cost_usd']).where('id', '=', session.id).executeTakeFirstOrThrow();
        expect(row.transcript_jsonl).toContain('session_meta');
        expect(row).toMatchObject({ output_tokens: expect.any(Number), total_cost_usd: null });
    });

    it('c) a Codex step that is not logged in errors with the CLI message instead of hanging', async () => {
        const agentIds = [...new Set(workflowsService.templateAgentIds('delivery'))];
        const saved = await testDb.selectFrom('agents').select(['id', 'cli', 'model']).where('id', 'in', agentIds).execute();
        await testDb.updateTable('agents').set({ cli: 'codex', model: 'gpt-5.3-codex' }).where('id', 'in', agentIds).execute();
        writeFileSync(join(a.m.home, 'fake-codex.json'), JSON.stringify({ mode: 'auth' }));
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E Codex not logged in');
            await kickWorkflowDispatch('test');
            const run = await until('the run to park', async () => {
                const r = await runOf(itemId);
                return r && r.status !== 'running' ? r : null;
            });
            expect(run.status).toBe('waiting_for_owner');
            const step = await testDb.selectFrom('agent_runs').select(['status', 'output_text']).where('workflow_run_id', '=', run.id).executeTakeFirstOrThrow();
            expect(step.status).toBe('error');
            expect(step.output_text).toContain('Not logged in. Run codex login.');
            // Free the repo for the next Task (ADR 0029).
            const stop = await app.inject({ method: 'POST', url: `/api/workflow-runs/${run.id}/stop`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN } });
            expect(stop.statusCode).toBe(200);
        } finally {
            rmSync(join(a.m.home, 'fake-codex.json'), { force: true });
            for (const s of saved) await testDb.updateTable('agents').set({ cli: s.cli, model: s.model }).where('id', '=', s.id).execute();
        }
    });

    it('answers every job type over the gateway: checkout, command, git, local rpc, one-shot', async () => {
        const repo = await testDb.selectFrom('project_repos').selectAll().where('project_id', '=', projectId).executeTakeFirstOrThrow();
        const ref = { run_id: 'e2e-direct', repos: [{ id: repo.id, name: repo.name, url: repo.git_path, default_branch: repo.default_branch ?? 'main' }], branch: 'e2e/direct' };
        const progress: string[] = [];
        const prepared = await callRunner<ICheckoutPrepareResult>(a.runnerId, 'checkout.prepare', { ...ref, push_upstream: false, commit_message: null }, { onEvent: (_s, l) => progress.push(...l) });
        expect(existsSync(prepared.cwd)).toBe(true);
        expect(prepared.cwd.startsWith(a.m.workspace)).toBe(true);
        expect(progress.join('\n')).toMatch(/cloning|fetching/);

        const cmd = (command: string, timeout_ms = 60_000) =>
            callRunner<ICommandRunResult>(a.runnerId, 'command.run', { ...ref, repo_id: repo.id, command, timeout_ms, redact: ['s3cr3t-value'], log: { step_id: 'e2e', step_label: 'E2E' } });
        expect(await cmd('node -e "console.log(\'ok s3cr3t-value\')"')).toMatchObject({ kind: 'pass', output: 'ok ***' });
        expect(await cmd('node -e "process.exit(3)"')).toMatchObject({ kind: 'fail', exit_code: 3 });
        expect(await cmd('node -e "setTimeout(() => {}, 20000)"', 1_500)).toEqual({ kind: 'unavailable', reason: 'the check timed out after 1500ms' });
        // Large output: the verdict and a capped tail come back, the full log stays on the runner.
        const big = await cmd('node -e "for (let i = 0; i < 30000; i++) console.log(String(i).padStart(99, \'.\'))"');
        expect(big.kind).toBe('pass');
        expect((big as { output: string }).output.length).toBe(4000);
        expect((big as { output: string }).output.endsWith('29999')).toBe(true);

        const head = await callRunner<IGitOpResult>(a.runnerId, 'git.op', { ...ref, repo_id: repo.id, op: 'exec', args: ['rev-parse', '--abbrev-ref', 'HEAD'] });
        expect(head.code).toBe(0);
        expect(Buffer.from(head.stdout_b64 ?? '', 'base64').toString().trim()).toBe('e2e/direct');

        const list = await callRunner<ILocalRpcResult>(a.runnerId, 'local.rpc', { op: 'fs.list', path: a.m.home });
        expect((list as { entries: Array<{ name: string }> }).entries.map((e) => e.name)).toContain('work');
        expect(await callRunner(a.runnerId, 'local.rpc', { op: 'fs.home' })).toEqual({ path: a.m.home });
        // The folder picker route goes the same way, for the runner's owner only.
        const picker = await app.inject({ method: 'GET', url: `/api/runners/${a.runnerId}/fs?op=list&path=${encodeURIComponent(a.m.home)}`, headers: { cookie: admin.cookie } });
        expect(picker.json().entries).toContainEqual({ name: 'work', is_directory: true });
        expect((await app.inject({ method: 'GET', url: `/api/runners/${a.runnerId}/fs?op=home`, headers: { cookie: member.cookie } })).statusCode).toBe(404);

        expect(await callRunner<IPromptOneshotResult>(a.runnerId, 'prompt.oneshot', { prompt: 'Summarise the memory', cli: 'claude', model: 'm', format: 'text' })).toEqual({
            simulated: false,
            text: 'FAKE-ONESHOT: Summarise the memory\n',
        });

        // Concurrency: several jobs in flight at once on one runner all settle, each with its own result.
        const many = await Promise.all([
            ...[1, 2, 3, 4].map((i) => cmd(`node -e "setTimeout(() => console.log('job ${i}'), 300)"`)),
            ...[1, 2, 3].map(() => callRunner(a.runnerId, 'local.rpc', { op: 'fs.home' })),
        ]);
        expect(many.slice(0, 4).map((r) => (r as { output: string }).output)).toEqual(['job 1', 'job 2', 'job 3', 'job 4']);

        // A job the runner does not answer in time fails on the server side and is cancelled:
        // the server's job.cancel kills the command's whole tree, so its mark never lands.
        const mark = join(scratch, 'cancelled-command-ran').split('\\').join('/');
        const lingering = `node -e "setTimeout(() => require('fs').writeFileSync('${mark}', 'x'), 4000)"`;
        await expect(callRunner(a.runnerId, 'command.run', { ...ref, repo_id: repo.id, command: lingering, timeout_ms: 60_000, redact: [], log: { step_id: 't', step_label: 'T' } }, { timeoutMs: 800 })).rejects.toThrow(
            /did not answer within 800 ms/,
        );
        await new Promise((r) => setTimeout(r, 5_000));
        expect(existsSync(mark)).toBe(false);
    });

    it('relays a terminal from the runner process’s PTY: create, attach, type, stop with transcript', async () => {
        const created = await app.inject({ method: 'POST', url: '/api/cli/sessions', headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { project_id: projectId, branch_name: 'e2e-term', cli: 'claude' } });
        expect(created.statusCode).toBe(201);
        const session = created.json() as { id: string; runner_id: string; worktree_path: string };
        expect(session.runner_id).toBe(a.runnerId);
        expect(session.worktree_path.startsWith(a.m.workspace)).toBe(true);

        const viewer = await openStream(session.id, admin.cookie);
        await until('the PTY greeting through the relay', () => viewer.text().includes('[fake-claude] new session'));
        viewer.send('hello relay\r');
        await until('the typed line echoed back', () => viewer.text().includes('echo: hello relay'));

        const stopped = await app.inject({ method: 'POST', url: `/api/cli/sessions/${session.id}/stop`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: {} });
        expect(stopped.statusCode).toBe(200);
        expect(stopped.json()).toMatchObject({ session: { status: 'closed' } });
        await viewer.closed;
        const row = await testDb.selectFrom('cli_sessions').select(['status', 'transcript_jsonl']).where('id', '=', session.id).executeTakeFirstOrThrow();
        expect(row.transcript_jsonl).toContain('hello from fake claude');
    });

    it('gives each user’s Task to that user’s runner only', async () => {
        hop = await tcpHop(() => port);
        b = await register(member.cookie, 'bob-box', await machine('bob'), hop.url);
        const before = a.proc.count(/\[job\] /);
        const itemId = await queueTask(projectId, workflowId, member.id, 'Bob’s task');
        await kickWorkflowDispatch('test');
        const run = await finished(itemId);
        expect(run).toMatchObject({ status: 'completed', runner_id: b.runnerId });
        const jobs = await testDb.selectFrom('runner_jobs').select('runner_id').where('workflow_run_id', '=', run.id).execute();
        expect(new Set(jobs.map((j) => j.runner_id))).toEqual(new Set([b.runnerId]));
        // Ada's runner process was sent nothing for it.
        expect(a.proc.count(/\[job\] /)).toBe(before);
        expect(b.proc.count(/\[job\] agent\.run /)).toBeGreaterThan(0);
        // Bob's own work picks Bob's runner, never Ada's, and Ada's runner is not Bob's to name.
        const standalone = await app.inject({ method: 'POST', url: '/api/cli/sessions/standalone', headers: { cookie: member.cookie, origin: TEST_ORIGIN }, payload: { folder_path: b.m.home, runner_id: a.runnerId } });
        expect(standalone.statusCode).toBe(404);
    });

    it('completes a Task on a shared runner while its owner’s runner is offline', async () => {
        // Cara: a project member whose own runner is registered, then dies.
        const created = await app.inject({
            method: 'POST',
            url: '/api/admin/users',
            headers: { cookie: admin.cookie, origin: TEST_ORIGIN },
            payload: { email: 'cara@acme.test', display_name: 'Cara', org_role: 'member', password: 'a third long password' },
        });
        expect(created.statusCode).toBe(201);
        const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: TEST_ORIGIN }, payload: { email: 'cara@acme.test', password: 'a third long password' } });
        expect(login.statusCode).toBe(200);
        const cara = { id: (login.json() as { id: string }).id, cookie: cookieOf(login) };
        await testDb.insertInto('project_members').values({ project_id: projectId, user_id: cara.id, role: 'member' }).execute();
        const hers = await register(cara.cookie, 'cara-box', await machine('cara'));
        await hers.proc.kill();
        await until('cara-box offline', () => !isRunnerOnline(hers.runnerId));
        const shared = await register(admin.cookie, 'build-01', await machine('shared'), url, { labels: ['linux'] });
        expect(await testDb.selectFrom('runners').select(['user_id', 'labels']).where('id', '=', shared.runnerId).executeTakeFirstOrThrow()).toEqual({ user_id: null, labels: ['linux'] });

        // Not allowed yet: the Task waits.
        const itemId = await queueTask(projectId, workflowId, cara.id, 'Cara’s task');
        await kickWorkflowDispatch('test');
        await sleep(1500);
        expect(await runOf(itemId)).toBeUndefined();

        // An org admin allows shared runners on the project: dispatch starts it there.
        const allow = await app.inject({ method: 'PATCH', url: `/api/projects/${projectId}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { shared_runners: true } });
        expect(allow.statusCode).toBe(200);
        const run = await finished(itemId);
        expect(run).toMatchObject({ status: 'completed', runner_id: shared.runnerId, started_by_user_id: cara.id });
        const jobs = await testDb.selectFrom('runner_jobs').select('runner_id').where('workflow_run_id', '=', run.id).execute();
        expect(new Set(jobs.map((j) => j.runner_id))).toEqual(new Set([shared.runnerId]));
        // The push carries the shared machine's git identity, not Cara's.
        const repo = await testDb.selectFrom('project_repos').select('git_path').where('project_id', '=', projectId).executeTakeFirstOrThrow();
        expect(execFileSync('git', ['-C', repo.git_path, 'log', '-1', '--format=%an', `atlas/wf/${itemId}`], { encoding: 'utf8' }).trim()).toBe('Runner shared');

        // Interactive work stays personal: Cara cannot open a terminal on the shared machine.
        const terminal = await app.inject({ method: 'POST', url: '/api/cli/sessions/standalone', headers: { cookie: cara.cookie, origin: TEST_ORIGIN }, payload: { folder_path: shared.m.home, runner_id: shared.runnerId } });
        expect(terminal.statusCode).toBe(404);

        // Leave the stack as the later cases expect it: switch off, shared runner revoked.
        const disallow = await app.inject({ method: 'PATCH', url: `/api/projects/${projectId}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { shared_runners: false } });
        expect(disallow.statusCode).toBe(200);
        const revoke = await app.inject({ method: 'DELETE', url: `/api/runners/${shared.runnerId}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN } });
        expect(revoke.statusCode).toBe(204);
        expect(await shared.proc.exited).toBe(1);
    });

    it('survives a network blip mid-job: the runner reconnects (replacing its half-open socket) and the result arrives', async () => {
        const repo = await testDb.selectFrom('project_repos').selectAll().where('project_id', '=', projectId).executeTakeFirstOrThrow();
        const ref = { run_id: 'e2e-blip', repos: [{ id: repo.id, name: repo.name, url: repo.git_path, default_branch: repo.default_branch ?? 'main' }], branch: 'e2e/blip' };
        await callRunner(b.runnerId, 'checkout.prepare', { ...ref, push_upstream: false, commit_message: null });
        const onlineBefore = b.proc.count(/is online/);
        const slow = callRunner<ICommandRunResult>(b.runnerId, 'command.run', { ...ref, repo_id: repo.id, command: 'node -e "setTimeout(() => console.log(\'survived\'), 3000)"', timeout_ms: 60_000, redact: [], log: { step_id: 'b', step_label: 'B' } });
        await sleep(500);
        hop.cutRunnerSide();
        await until('the runner to reconnect', () => b.proc.count(/is online/) > onlineBefore, 30_000);
        expect(await slow).toMatchObject({ kind: 'pass', output: 'survived' });
        expect(isRunnerOnline(b.runnerId)).toBe(true);
    });

    it('parks the run runner_offline when the runner process dies mid-step and does not come back', async () => {
        Object.assign(runnerTimings, { graceMs: 2_000, sweepMs: 200 });
        tuneFakeClaude(b.m, { sleepMs: 60_000 });
        const itemId = await queueTask(projectId, workflowId, member.id, 'Bob’s doomed task');
        await kickWorkflowDispatch('test');
        await until('an agent step running on the runner', async () => (await testDb.selectFrom('runner_jobs').select('id').where('runner_id', '=', b.runnerId).where('type', '=', 'agent.run').where('status', 'in', ['sent', 'running']).executeTakeFirst()) ?? null);
        await b.proc.kill();

        const run = await until('the park', async () => {
            const r = await runOf(itemId);
            return r?.status === 'waiting_for_owner' ? r : null;
        });
        const events = await testDb.selectFrom('workflow_run_events').select(['kind', 'park_kind']).where('workflow_run_id', '=', run.id).execute();
        expect(events).toContainEqual({ kind: 'parked', park_kind: 'runner_offline' });
        expect((await testDb.selectFrom('runner_jobs').select('status').where('workflow_run_id', '=', run.id).where('type', '=', 'agent.run').executeTakeFirstOrThrow()).status).toBe('lost');
        expect((await testDb.selectFrom('runners').select('status').where('id', '=', b.runnerId).executeTakeFirstOrThrow()).status).toBe('offline');
        const resume = await app.inject({ method: 'POST', url: `/api/workflow-runs/${run.id}/resume`, headers: { cookie: member.cookie, origin: TEST_ORIGIN } });
        expect(resume.statusCode).toBe(409);
        expect(resume.json().error).toMatch(/Waiting for runner bob-box/);
        // Stopping a parked run whose runner is gone still works (and frees the repo for the next Task: ADR 0029).
        const stop = await app.inject({ method: 'POST', url: `/api/workflow-runs/${run.id}/stop`, headers: { cookie: member.cookie, origin: TEST_ORIGIN } });
        expect(stop.statusCode).toBe(200);
        expect((await runOf(itemId))?.status).not.toBe('waiting_for_owner');
        Object.assign(runnerTimings, savedTimings);
    });

    it('reattaches a step when the runner process is restarted within the grace period', async () => {
        Object.assign(runnerTimings, { graceMs: 120_000 });
        tuneFakeClaude(b.m, { sleepMs: 3_000 });
        b.proc = runRunner('bob-box', b.m);
        await until('bob-box back online', () => isRunnerOnline(b.runnerId) && b.proc.out.includes('is online'));
        const itemId = await queueTask(projectId, workflowId, member.id, 'Bob’s restarted task');
        await kickWorkflowDispatch('test');
        const step = await until('an agent step running on the runner', async () => (await testDb.selectFrom('runner_jobs').select(['id', 'agent_run_id']).where('runner_id', '=', b.runnerId).where('type', '=', 'agent.run').where('status', 'in', ['sent', 'running']).executeTakeFirst()) ?? null);
        await b.proc.kill();
        await until('the server to see it offline', () => !isRunnerOnline(b.runnerId));
        tuneFakeClaude(b.m, {});
        b.proc = runRunner('bob-box', b.m);

        const run = await finished(itemId);
        expect(run.status).toBe('completed');
        // The step the dead process held was re-sent to the new one and finished there.
        expect(b.proc.out).toContain(`[job] agent.run ${step.id}`);
        expect((await testDb.selectFrom('agent_runs').select('status').where('id', '=', step.agent_run_id as string).executeTakeFirstOrThrow()).status).toBe('completed');
        expect(await testDb.selectFrom('runner_jobs').select('id').where('workflow_run_id', '=', run.id).where('status', '=', 'lost').execute()).toEqual([]);
        Object.assign(runnerTimings, savedTimings);
    });

    it('continues a run parked runner_offline once the runner process is restarted after the grace period', async () => {
        Object.assign(runnerTimings, { graceMs: 2_000, sweepMs: 200 });
        tuneFakeClaude(b.m, { sleepMs: 60_000 });
        const itemId = await queueTask(projectId, workflowId, member.id, 'Bob’s late-restart task');
        await kickWorkflowDispatch('test');
        await until('an agent step running on the runner', async () => (await testDb.selectFrom('runner_jobs').select('id').where('runner_id', '=', b.runnerId).where('type', '=', 'agent.run').where('status', 'in', ['sent', 'running']).executeTakeFirst()) ?? null);
        await b.proc.kill();
        const parked = await until('the park', async () => {
            const r = await runOf(itemId);
            return r?.status === 'waiting_for_owner' ? r : null;
        });

        // Owner ruling 2026-10-29: nobody presses Resume, the reconnect does it.
        tuneFakeClaude(b.m, {});
        b.proc = runRunner('bob-box', b.m);
        const run = await until('the run to complete', async () => {
            const r = await runOf(itemId);
            return r?.status === 'completed' ? r : null;
        }, 150_000);
        expect(run.id).toBe(parked.id);
        const kinds = (await testDb.selectFrom('workflow_run_events').select('kind').where('workflow_run_id', '=', run.id).orderBy('created_at').execute()).map((e) => e.kind);
        expect(kinds.indexOf('resumed')).toBeGreaterThan(kinds.indexOf('parked'));
        Object.assign(runnerTimings, savedTimings);
    });

    it('reconnects with backoff after the API restarts', async () => {
        const onlineBefore = a.proc.count(/is online/);
        await app.close();
        resetRunnerGateway();
        await sleep(2_500);
        await listen();
        await until('ada’s runner back', () => isRunnerOnline(a.runnerId) && a.proc.count(/is online/) > onlineBefore, 45_000);
        expect(await callRunner(a.runnerId, 'local.rpc', { op: 'fs.home' })).toEqual({ path: a.m.home });
    });

    it('refuses a second process under the same runner name and keeps the first', async () => {
        // Same machine: the configured proxy port is taken, and the message says why.
        const second = runRunner('laptop', a.m);
        expect(await second.exited).toBe(1);
        expect(second.out).toContain(`Port ${a.m.proxyPort} (this runner's local MCP proxy) is in use. Is runner "laptop" already running?`);
        // Another machine holding the same token (another instance id): the server refuses it.
        const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/api/runners/connect`, { headers: { Authorization: `Bearer ${a.token}` } } as unknown as string[]);
        const got: string[] = [];
        const closed = new Promise<number>((resolve) => (ws.onclose = (ev) => resolve(ev.code)));
        ws.onmessage = (ev) => got.push(String(ev.data));
        ws.onopen = () =>
            ws.send(JSON.stringify({ type: 'hello', version: '0.2.0', protocol: RUNNER_PROTOCOL_VERSION, instance: 'other-machine', os: 'linux', hostname: 'h', workspace_path: '/w', capabilities: {}, live_jobs: [], live_sessions: [] }));
        expect(await closed).toBe(RUNNER_CLOSE.refused);
        expect(JSON.parse(got[0] ?? '{}')).toEqual({ type: 'refused', reason: 'already_connected', message: 'Runner "laptop" is already connected from another process.' });
        expect(isRunnerOnline(a.runnerId)).toBe(true);
        expect(await callRunner(a.runnerId, 'local.rpc', { op: 'fs.home' })).toEqual({ path: a.m.home });
    });

    it('refuses another protocol version with an "update your runner" message', async () => {
        const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/api/runners/connect`, { headers: { Authorization: `Bearer ${a.token}` } } as unknown as string[]);
        const got: string[] = [];
        const closed = new Promise<number>((resolve) => (ws.onclose = (ev) => resolve(ev.code)));
        ws.onmessage = (ev) => got.push(String(ev.data));
        ws.onopen = () =>
            ws.send(JSON.stringify({ type: 'hello', version: '0.0.1', protocol: 999, instance: 'x', os: 'linux', hostname: 'h', workspace_path: '/w', capabilities: {}, live_jobs: [], live_sessions: [] }));
        expect(await closed).toBe(RUNNER_CLOSE.refused);
        expect(JSON.parse(got[0] ?? '{}')).toMatchObject({ type: 'refused', reason: 'version' });
        expect(got[0]).toMatch(new RegExp(`Update your runner: this server speaks runner protocol ${RUNNER_PROTOCOL_VERSION}, yours speaks 999\\. Reinstall it: npm i -g .*/runner/atlas-runner\\.tgz`));
        // The real runner on that token is untouched.
        expect(isRunnerOnline(a.runnerId)).toBe(true);
    });

    it('revoking a runner closes it (4400) and the process exits; the revoked token cannot reconnect', async () => {
        const res = await app.inject({ method: 'DELETE', url: `/api/runners/${a.runnerId}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN } });
        expect(res.statusCode).toBe(204);
        expect(await a.proc.exited).toBe(1);
        expect(a.proc.out).toContain('This runner was revoked');

        const again = runRunner('laptop', a.m);
        const code = await Promise.race([again.exited, sleep(20_000).then(() => 'still running' as const)]);
        expect({ code, out: again.out.trim() }).toEqual({ code: 1, out: expect.stringMatching(/revoked|not recognised|configure/i) });
    });
});
