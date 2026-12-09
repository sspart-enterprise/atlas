// Runner end-to-end: the REAL `atlas-runner` CLI (packages/runner/bin, run
// through tsx exactly as `npm i -g …tgz` installs it) as a child process,
// registered through its own device-code flow, against this API listening on
// loopback in runner mode. AI is ON in the runner; `claude` on its PATH is
// tests/runner-e2e/fake-claude.mjs, `codex` is tests/runner-e2e/fake-codex.mjs,
// `gemini` is tests/runner-e2e/fake-gemini.mjs, `opencode` is tests/runner-e2e/fake-opencode.mjs,
// `gh` is tests/runner-e2e/fake-gh.cjs and `glab` fake-glab.cjs. Nothing in the gateway, the engine or the
// runner is mocked; the in-process twin is src/services/runner-integration.test.ts.
//
// The cases share one org, one project and two personal runners (plus a
// shared one that a single case registers and revokes) and run in order: the
// later chaos cases (restarts, revocation) build on the runners the first
// cases registered. Run: `pnpm -F @atlas/api test:runner-e2e`.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer, Socket, type AddressInfo, type Server } from 'node:net';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RUNNER_CLOSE, RUNNER_PROTOCOL_VERSION, type ActionResult, type ICommandRunResult, type ICheckoutPrepareResult, type IGitOpResult, type ILocalRpcResult, type IPromptOneshotResult } from '@atlas/shared';
import { buildApp } from '../../src/server.js';
import { TEST_ORIGIN } from '../_auth.js';
import { closeTestDb, testDb, truncateAll } from '../_pg-db.js';
import { testLicense } from '../_license.js';
import { ensureTestProject } from '../../src/services/test-project.js';
import { workflowsService } from '../../src/services/workflows.js';
import { kickWorkflowDispatch } from '../../src/services/workflow-engine.js';
import { ensureSetupToken } from '../../src/services/setup.js';
import { externalLinks } from '../../src/services/external-links.js';
import { projectEnvFileService } from '../../src/services/project-env-file.js';
import { callRunner, isRunnerOnline, resetRunnerGateway, runnerTimings } from '../../src/services/runner-rpc.js';
import {
    cleanupRunners,
    cookieOf,
    deliveryWorkflow,
    installFakeClis,
    machine,
    queueTask,
    register as registerOn,
    runOf,
    runRunner,
    scratch,
    setupScript,
    sleep,
    tuneFakeClaude,
    until,
    type IMachine,
    type IRegistered,
} from './_harness.js';

vi.mock('../../src/services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

const savedTimings = { ...runnerTimings };
const savedEnv = { ...process.env };

let app: FastifyInstance;
let port = 0;
let url = '';

// ── helpers ──────────────────────────────────────────────────────────────────

async function listen(): Promise<void> {
    app = await buildApp({ logger: false });
    await app.listen({ port, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
    url = `http://127.0.0.1:${port}`;
}

const register = (cookie: string, name: string, m: IMachine, serverUrl = url, shared?: { labels: string[] }): Promise<IRegistered> => registerOn(app, cookie, name, m, serverUrl, shared);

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


/** A TCP hop between a runner and the API that the test can cut (Wi-Fi blip, half-open socket). */
interface IHop {
    url: string;
    /** Drop the runner's side only: the server keeps a dead socket it has not noticed (half-open). */
    cutRunnerSide: () => void;
    /** Everything the API sent the runner through this hop since the last call (the WS frames are not compressed). */
    takeSent: () => string;
    close: () => Promise<void>;
}

function tcpHop(target: () => number): Promise<IHop> {
    const pairs: Array<{ down: Socket; up: Socket }> = [];
    let sent: Buffer[] = [];
    const server: Server = createServer((down) => {
        const up = new Socket();
        up.connect(target(), '127.0.0.1');
        up.on('data', (c: Buffer) => sent.push(c));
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
                takeSent: () => {
                    const text = Buffer.concat(sent).toString('latin1');
                    sent = [];
                    return text;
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
    installFakeClis();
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
    // An admin-set password must be replaced before anything else opens (fb873252).
    const own = await app.inject({
        method: 'POST',
        url: '/api/auth/password',
        headers: { cookie: cookieOf(login), origin: TEST_ORIGIN },
        payload: { current_password: 'another long password', new_password: 'bob’s own long password' },
    });
    expect(own.statusCode).toBe(204);
    member = { id: (login.json() as { id: string }).id, cookie: cookieOf(own) };

    projectId = await ensureTestProject();
    await testDb.insertInto('project_members').values({ project_id: projectId, user_id: member.id, role: 'member' }).onConflict((oc) => oc.doNothing()).execute();
    workflowId = await deliveryWorkflow(projectId);
}, 120_000);

afterAll(async () => {
    await hop?.close();
    resetRunnerGateway();
    Object.assign(runnerTimings, savedTimings);
    await app?.close();
    for (const k of ['ATLAS_AI_ENABLED', 'ATLAS_WORKSPACE_PATH', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
    }
    await closeTestDb();
    await cleanupRunners();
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
        expect(row?.capabilities.versions['gemini']).toBe('0.68.0 (fake-gemini e2e)');
        expect(row?.capabilities.versions['opencode']).toBe('1.19.5');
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
            // The description the runner's gh was handed carries the run receipt (ADR 0015).
            const body = readFileSync(join(a.m.home, 'fake-gh-pr-body.md'), 'utf8');
            expect(body).toContain('## Run receipt');
            expect(body).toContain('| Agent | Model | Runs | Cost |');
            expect(body).toMatch(/\*\*Total: (\$\d+\.\d\d|n\/a)\*\* across \d+ agent runs?\./);
            expect(body).toMatch(/\| Coder \| \S+ \| \d+ \| \$\d+\.\d\d \|/);
            // One line per distinct check (last verdict wins), with its repo.
            expect(body).toContain('Checks: 2 passed, 0 failed.');
            expect(body).toContain('- `node --test` (atlas-test-sample) — pass');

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

    it('closes a Task whose MR merged on a GitLab repo with no server credential: the owner’s runner opens and reads it with glab', async () => {
        const glUrl = 'https://gitlab.com/atlas-e2e-fake/repo.git';
        const repo = await testDb.selectFrom('project_repos').select('git_path').where('project_id', '=', projectId).executeTakeFirstOrThrow();
        // The runner's git reads the "GitLab" repo from the local one, whether or not it has cloned it yet.
        const gitconfig = join(a.m.home, '.gitconfig');
        execFileSync('git', ['config', '--file', gitconfig, `url.${repo.git_path}.insteadOf`, glUrl]);
        await testDb.updateTable('workflows').set({ raises_pr: true }).where('id', '=', workflowId).execute();
        await testDb.updateTable('project_repos').set({ git_url: glUrl }).where('project_id', '=', projectId).execute();
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E MR via runner glab');
            await kickWorkflowDispatch('test');
            expect(await finished(itemId)).toMatchObject({ status: 'completed', park_reason: null, runner_id: a.runnerId });
            const statusOf = async () => (await testDb.selectFrom('items').select('status').where('id', '=', itemId).executeTakeFirstOrThrow()).status;
            const link = () => testDb.selectFrom('item_external_links').select(['url', 'pr_state']).where('item_id', '=', itemId).executeTakeFirstOrThrow();
            expect(await link()).toEqual({ url: 'https://gitlab.com/atlas-e2e-fake/repo/-/merge_requests/7', pr_state: null });
            // The run is marked completed a moment before its Task moves to review.
            await until('the Task in review', async () => (await statusOf()) === 'in_review');
            expect(readFileSync(join(a.m.home, 'fake-glab-mr-body.md'), 'utf8')).toContain('## Run receipt');

            await testDb.updateTable('item_external_links').set({ pr_state_checked_at: null }).where('item_id', '=', itemId).execute();
            await externalLinks.syncReviewedTaskPrs();
            expect((await link()).pr_state).toBe('open');

            writeFileSync(join(a.m.home, 'fake-glab.json'), JSON.stringify({ state: 'merged' }));
            await testDb.updateTable('item_external_links').set({ pr_state_checked_at: null }).where('item_id', '=', itemId).execute();
            await externalLinks.syncReviewedTaskPrs();
            expect((await link()).pr_state).toBe('merged');
            expect(await statusOf()).toBe('done');
        } finally {
            execFileSync('git', ['config', '--file', gitconfig, '--remove-section', `url.${repo.git_path}`]);
            await testDb.updateTable('project_repos').set({ git_url: '' }).where('project_id', '=', projectId).execute();
            await testDb.updateTable('workflows').set({ raises_pr: false }).where('id', '=', workflowId).execute();
        }
    });

    it('a Bitbucket Cloud Task in runner mode: the runner only pushes; the server opens the PR with the repo’s credential and its merge closes the Task', async () => {
        const bbUrl = 'https://bitbucket.org/atlas-e2e-fake/repo.git';
        const prUrl = 'https://bitbucket.org/atlas-e2e-fake/repo/pull-requests/1';
        const bbToken = 'ATCTTrunnere2eFAKEbbc0001';
        const api = '/repositories/atlas-e2e-fake/repo';
        let state = 'OPEN';
        const calls: Array<{ method: string; path: string; auth: string | undefined; body: Record<string, unknown> | null }> = [];
        const fake = createHttpServer((req, res) => {
            let raw = '';
            req.on('data', (c: Buffer) => (raw += c.toString()));
            req.on('end', () => {
                const call = { method: req.method ?? 'GET', path: (req.url ?? '/').split('?')[0] as string, auth: req.headers.authorization, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null };
                calls.push(call);
                const answer = ((): [number, unknown] => {
                    if (call.auth !== `Bearer ${bbToken}`) return [401, { error: { message: 'Unauthorized' } }];
                    if (call.method === 'GET' && call.path === `${api}/pullrequests`) return [200, { values: [] }];
                    if (call.method === 'POST' && call.path === `${api}/pullrequests`) return [201, { id: 1, links: { html: { href: prUrl } } }];
                    if (call.method === 'GET' && call.path === `${api}/pullrequests/1`) return [200, { id: 1, state, source: { commit: { hash: 'abc123def456' } } }];
                    if (call.method === 'GET' && call.path === `${api}/commit/abc123def456`) return [200, { hash: 'abc123def4560718293a4b5c6d7e8f9012345678' }];
                    if (call.method === 'GET' && call.path.endsWith('/statuses')) return [200, { values: [] }];
                    return [404, { error: { message: `unexpected ${call.method} ${call.path}` } }];
                })();
                res.writeHead(answer[0], { 'content-type': 'application/json' });
                res.end(JSON.stringify(answer[1]));
            });
        });
        await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
        const savedBase = process.env['ATLAS_BITBUCKET_API_BASE'];
        process.env['ATLAS_BITBUCKET_API_BASE'] = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
        const repo = await testDb.selectFrom('project_repos').select(['id', 'git_path']).where('project_id', '=', projectId).executeTakeFirstOrThrow();
        const gitconfig = join(a.m.home, '.gitconfig');
        execFileSync('git', ['config', '--file', gitconfig, `url.${repo.git_path}.insteadOf`, bbUrl]);
        const cred = await app.inject({ method: 'POST', url: '/api/credentials', headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { label: 'runner-e2e-bitbucket', kind: 'pat', host: 'bitbucket', token: bbToken } });
        expect(cred.statusCode).toBe(201);
        const credId = (cred.json() as { id: string }).id;
        await testDb.updateTable('workflows').set({ raises_pr: true }).where('id', '=', workflowId).execute();
        await testDb.updateTable('project_repos').set({ git_url: bbUrl, credential_id: credId }).where('id', '=', repo.id).execute();
        const rpcBefore = a.proc.count(/\[job\] local\.rpc /);
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E Bitbucket Cloud PR');
            await kickWorkflowDispatch('test');
            const run = await finished(itemId);
            expect(run).toMatchObject({ status: 'completed', park_reason: null, runner_id: a.runnerId });
            const statusOf = async () => (await testDb.selectFrom('items').select('status').where('id', '=', itemId).executeTakeFirstOrThrow()).status;
            const link = () => testDb.selectFrom('item_external_links').select(['url', 'pr_state']).where('item_id', '=', itemId).executeTakeFirstOrThrow();
            await until('the Task in review', async () => (await statusOf()) === 'in_review');
            expect(await link()).toEqual({ url: prUrl, pr_state: null });
            // The server opened it with the repo's credential; the description carries the run receipt.
            const posts = calls.filter((c) => c.method === 'POST');
            expect(posts).toHaveLength(1);
            expect(posts[0]?.body).toMatchObject({ source: { branch: { name: `atlas/wf/${itemId}` } } });
            expect(String(posts[0]?.body?.['description'])).toContain('## Run receipt');
            // The runner only pushed: a git.op job, no local.rpc (its gh/glab never ran), the branch on the "Bitbucket" origin.
            const jobs = await testDb.selectFrom('runner_jobs').select('type').where('workflow_run_id', '=', run.id).execute();
            expect(jobs.map((j) => j.type)).toContain('git.op');
            expect(a.proc.count(/\[job\] local\.rpc /)).toBe(rpcBefore);
            expect(a.proc.count(/openPr/)).toBe(0);
            execFileSync('git', ['-C', repo.git_path, 'rev-parse', '--verify', `atlas/wf/${itemId}`]);

            const tick = async () => {
                await testDb.updateTable('item_external_links').set({ pr_state_checked_at: null }).where('item_id', '=', itemId).execute();
                await externalLinks.syncReviewedTaskPrs();
            };
            await tick();
            expect((await link()).pr_state).toBe('open');
            state = 'MERGED';
            await tick();
            expect((await link()).pr_state).toBe('merged');
            expect(await statusOf()).toBe('done');
        } finally {
            execFileSync('git', ['config', '--file', gitconfig, '--remove-section', `url.${repo.git_path}`]);
            await testDb.updateTable('project_repos').set({ git_url: '', credential_id: null }).where('id', '=', repo.id).execute();
            await testDb.updateTable('workflows').set({ raises_pr: false }).where('id', '=', workflowId).execute();
            await app.inject({ method: 'DELETE', url: `/api/credentials/${credId}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN } });
            if (savedBase === undefined) delete process.env['ATLAS_BITBUCKET_API_BASE'];
            else process.env['ATLAS_BITBUCKET_API_BASE'] = savedBase;
            await new Promise<void>((r) => fake.close(() => r()));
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

    it('a) runs a Gemini Task end to end on the runner and opens the PR', async () => {
        const agentIds = [...new Set(workflowsService.templateAgentIds('delivery'))];
        const saved = await testDb.selectFrom('agents').select(['id', 'cli', 'model', 'prompt_md']).where('id', 'in', agentIds).execute();
        await testDb.updateTable('agents').set({ cli: 'gemini', model: 'gemini-2.5-pro', prompt_md: 'Do the e2e step.' }).where('id', 'in', agentIds).execute();
        await testDb.updateTable('workflows').set({ raises_pr: true }).where('id', '=', workflowId).execute();
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E Gemini happy path');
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
                // input = 10 − 4 cached; the price comes from the gemini-2.5-pro row.
                expect(step).toMatchObject({ status: 'completed', outcome_kind: 'done', input_tokens: 6, cache_read_tokens: 4, output_tokens: 20 });
                expect(Number(step.total_cost_usd)).toBeGreaterThan(0);
                expect(step.output_text).toContain('fake-gemini working on ');
                expect(step.trace_summary).toMatchObject({ source: 'gemini' });
            }

            const repo = await testDb.selectFrom('project_repos').select('git_path').where('project_id', '=', projectId).executeTakeFirstOrThrow();
            const agentFile = execFileSync('git', ['-C', repo.git_path, 'show', `atlas/wf/${itemId}:e2e-agent.txt`], { encoding: 'utf8' });
            // The `atlas` entry in ~/.gemini/settings.json, expanded from the CLI's env, reached the API through the proxy.
            expect(agentFile).toContain('proxy_authorized=200');
            expect(agentFile).toContain('proxy_bogus=401');
            // The file holds the literal `${ATLAS_RUN_TOKEN}`, never the token; argv never holds it either.
            expect(agentFile).toContain('settings_path_set=true');
            expect(agentFile).not.toMatch(/atr_/);
            expect(readFileSync(join(a.m.home, '.gemini', 'settings.json'), 'utf8')).not.toMatch(/atr_/);
            const link = await testDb.selectFrom('item_external_links').select('url').where('item_id', '=', itemId).executeTakeFirstOrThrow();
            expect(link.url).toMatch(/\/pull\/\d+$/);
        } finally {
            await testDb.updateTable('workflows').set({ raises_pr: false }).where('id', '=', workflowId).execute();
            for (const s of saved) await testDb.updateTable('agents').set({ cli: s.cli, model: s.model, prompt_md: s.prompt_md }).where('id', '=', s.id).execute();
        }
    });

    it('b) relays a Gemini terminal and stops it (Gemini terminals keep no transcript)', async () => {
        const created = await app.inject({ method: 'POST', url: '/api/cli/sessions', headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { project_id: projectId, branch_name: 'e2e-gemini-term', cli: 'gemini' } });
        expect(created.statusCode).toBe(201);
        const session = created.json() as { id: string; runner_id: string };
        expect(session.runner_id).toBe(a.runnerId);

        const viewer = await openStream(session.id, admin.cookie);
        await until('the PTY greeting', () => viewer.text().includes('[fake-gemini] new session'));
        viewer.send('hello gemini\r');
        await until('the typed line echoed back', () => viewer.text().includes('echo: hello gemini'));

        const stopped = await app.inject({ method: 'POST', url: `/api/cli/sessions/${session.id}/stop`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: {} });
        expect(stopped.statusCode).toBe(200);
        await viewer.closed;
        const row = await testDb.selectFrom('cli_sessions').select(['status', 'transcript_jsonl']).where('id', '=', session.id).executeTakeFirstOrThrow();
        expect(row.status).not.toBe('active');
        expect(row.transcript_jsonl ?? '').toBe('');
    });

    it('c) a Gemini step that is not logged in errors with the CLI message instead of hanging', async () => {
        const agentIds = [...new Set(workflowsService.templateAgentIds('delivery'))];
        const saved = await testDb.selectFrom('agents').select(['id', 'cli', 'model']).where('id', 'in', agentIds).execute();
        await testDb.updateTable('agents').set({ cli: 'gemini', model: 'gemini-2.5-pro' }).where('id', 'in', agentIds).execute();
        writeFileSync(join(a.m.home, 'fake-gemini.json'), JSON.stringify({ mode: 'auth' }));
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E Gemini not logged in');
            await kickWorkflowDispatch('test');
            const run = await until('the run to park', async () => {
                const r = await runOf(itemId);
                return r && r.status !== 'running' ? r : null;
            });
            expect(run.status).toBe('waiting_for_owner');
            const step = await testDb.selectFrom('agent_runs').select(['status', 'output_text']).where('workflow_run_id', '=', run.id).executeTakeFirstOrThrow();
            expect(step.status).toBe('error');
            expect(step.output_text).toContain('Please set an Auth method');
            const stop = await app.inject({ method: 'POST', url: `/api/workflow-runs/${run.id}/stop`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN } });
            expect(stop.statusCode).toBe(200);
        } finally {
            rmSync(join(a.m.home, 'fake-gemini.json'), { force: true });
            for (const s of saved) await testDb.updateTable('agents').set({ cli: s.cli, model: s.model }).where('id', '=', s.id).execute();
        }
    });

    it('a) runs an OpenCode Task end to end on the runner and opens the PR (ADR 0048)', async () => {
        const agentIds = [...new Set(workflowsService.templateAgentIds('delivery'))];
        const saved = await testDb.selectFrom('agents').select(['id', 'cli', 'model', 'prompt_md']).where('id', 'in', agentIds).execute();
        await testDb.updateTable('agents').set({ cli: 'opencode', model: 'ollama/qwen2.5:7b', prompt_md: 'Do the e2e step.' }).where('id', 'in', agentIds).execute();
        await testDb.updateTable('workflows').set({ raises_pr: true }).where('id', '=', workflowId).execute();
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E OpenCode happy path');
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
                // Tokens summed over both steps (reasoning billed as output); cost stays null (Decision 25).
                expect(step).toMatchObject({ status: 'completed', outcome_kind: 'done', input_tokens: 20, cache_read_tokens: 4, output_tokens: 16, total_cost_usd: null });
                expect(step.output_text).toContain('fake-opencode working on ');
                expect(step.trace_summary).toMatchObject({ source: 'opencode', tool_calls: 3, tools: { mcp__atlas__getItem: 1, bash: 1, write: 1 } });
            }

            const repo = await testDb.selectFrom('project_repos').select('git_path').where('project_id', '=', projectId).executeTakeFirstOrThrow();
            const agentFile = execFileSync('git', ['-C', repo.git_path, 'show', `atlas/wf/${itemId}:e2e-agent.txt`], { encoding: 'utf8' });
            // OPENCODE_CONFIG_CONTENT's `atlas` entry, expanded from the CLI's env, reached the API through the proxy.
            expect(agentFile).toContain('proxy_authorized=200');
            expect(agentFile).toContain('proxy_bogus=401');
            // The env var holds `{env:ATLAS_RUN_TOKEN}`, never the token; argv never holds it either.
            expect(agentFile).toContain('config_by_reference=true');
            expect(agentFile).not.toMatch(/atr_/);
            const link = await testDb.selectFrom('item_external_links').select('url').where('item_id', '=', itemId).executeTakeFirstOrThrow();
            expect(link.url).toMatch(/\/pull\/\d+$/);
        } finally {
            await testDb.updateTable('workflows').set({ raises_pr: false }).where('id', '=', workflowId).execute();
            for (const s of saved) await testDb.updateTable('agents').set({ cli: s.cli, model: s.model, prompt_md: s.prompt_md }).where('id', '=', s.id).execute();
        }
    });

    it('b) relays an OpenCode terminal and stops it (OpenCode terminals keep no transcript)', async () => {
        const created = await app.inject({ method: 'POST', url: '/api/cli/sessions', headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { project_id: projectId, branch_name: 'e2e-opencode-term', cli: 'opencode' } });
        expect(created.statusCode).toBe(201);
        const session = created.json() as { id: string; runner_id: string };
        expect(session.runner_id).toBe(a.runnerId);

        const viewer = await openStream(session.id, admin.cookie);
        await until('the PTY greeting', () => viewer.text().includes('[fake-opencode] new session'));
        viewer.send('hello opencode\r');
        await until('the typed line echoed back', () => viewer.text().includes('echo: hello opencode'));

        const stopped = await app.inject({ method: 'POST', url: `/api/cli/sessions/${session.id}/stop`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: {} });
        expect(stopped.statusCode).toBe(200);
        await viewer.closed;
        const row = await testDb.selectFrom('cli_sessions').select(['status', 'transcript_jsonl']).where('id', '=', session.id).executeTakeFirstOrThrow();
        expect(row.status).not.toBe('active');
        expect(row.transcript_jsonl ?? '').toBe('');
    });

    it('c) an OpenCode step with no provider logged in errors with the cause instead of hanging', async () => {
        const agentIds = [...new Set(workflowsService.templateAgentIds('delivery'))];
        const saved = await testDb.selectFrom('agents').select(['id', 'cli', 'model']).where('id', 'in', agentIds).execute();
        await testDb.updateTable('agents').set({ cli: 'opencode', model: 'ollama/qwen2.5:7b' }).where('id', 'in', agentIds).execute();
        writeFileSync(join(a.m.home, 'fake-opencode.json'), JSON.stringify({ mode: 'auth' }));
        try {
            const itemId = await queueTask(projectId, workflowId, admin.id, 'E2E OpenCode not logged in');
            await kickWorkflowDispatch('test');
            const run = await until('the run to park', async () => {
                const r = await runOf(itemId);
                return r && r.status !== 'running' ? r : null;
            });
            expect(run.status).toBe('waiting_for_owner');
            const step = await testDb.selectFrom('agent_runs').select(['status', 'output_text']).where('workflow_run_id', '=', run.id).executeTakeFirstOrThrow();
            expect(step.status).toBe('error');
            expect(step.output_text).toContain('Model not found: ollama/qwen2.5:7b');
            const stop = await app.inject({ method: 'POST', url: `/api/workflow-runs/${run.id}/stop`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN } });
            expect(stop.statusCode).toBe(200);
        } finally {
            rmSync(join(a.m.home, 'fake-opencode.json'), { force: true });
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

    // ── ADR 0059: protocol 7, step.exec, For-each children on the runner ──────

    it('speaks runner protocol 7: the registered runner is online, and a protocol 6 runner is told to update', async () => {
        expect(RUNNER_PROTOCOL_VERSION).toBe(7);
        expect(isRunnerOnline(a.runnerId)).toBe(true);
        const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/api/runners/connect`, { headers: { Authorization: `Bearer ${a.token}` } } as unknown as string[]);
        const got: string[] = [];
        const closed = new Promise<number>((resolve) => (ws.onclose = (ev) => resolve(ev.code)));
        ws.onmessage = (ev) => got.push(String(ev.data));
        ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', version: '0.6.0', protocol: 6, instance: 'old', os: 'linux', hostname: 'h', workspace_path: '/w', capabilities: {}, live_jobs: [], live_sessions: [] }));
        expect(await closed).toBe(RUNNER_CLOSE.refused);
        expect(JSON.parse(got[0] ?? '{}')).toMatchObject({ type: 'refused', reason: 'version' });
        expect(got[0]).toContain('this server speaks runner protocol 7, yours speaks 6');
        expect(isRunnerOnline(a.runnerId)).toBe(true);
    });

    it('runs HTTP and Extract on the runner (step.exec), directly and as workflow steps, and job.cancel aborts a slow request', async () => {
        const hits: string[] = [];
        let slowClosed = false;
        const web = createHttpServer((req, res) => {
            hits.push(req.url ?? '');
            if (req.url?.startsWith('/slow')) {
                req.on('close', () => (slowClosed = !res.writableEnded));
                return;
            }
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ data: { id: 'run-77', tag: String(req.headers['x-tag'] ?? '') } }));
        });
        await new Promise<void>((r) => web.listen(0, '127.0.0.1', () => r()));
        const base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
        try {
            const repo = await testDb.selectFrom('project_repos').selectAll().where('project_id', '=', projectId).executeTakeFirstOrThrow();
            const ref = { run_id: 'e2e-step-exec', repos: [{ id: repo.id, name: repo.name, url: repo.git_path, default_branch: repo.default_branch ?? 'main' }], branch: 'e2e/step-exec' };
            const prepared = await callRunner<ICheckoutPrepareResult>(a.runnerId, 'checkout.prepare', { ...ref, push_upstream: false, commit_message: null });
            writeFileSync(join(prepared.paths[repo.id] ?? prepared.cwd, 'version.txt'), 'version: 3.1.4\n');

            const http = await callRunner<ActionResult>(a.runnerId, 'step.exec', {
                ...ref,
                repo_id: '',
                action: { kind: 'http', spec: { method: 'GET', url: `${base}/ok/{{v}}`, headers: { 'X-Tag': '{{secret:TAG}}' }, pick: { id: 'data.id', tag: 'data.tag' } }, vars: { v: 'a b/c' }, secrets: { TAG: 'runner-tag-s3cr3t' } },
            });
            // The answer's status and body come back as vars beside the picked ones, the secret masked in each.
            expect(http).toEqual({
                kind: 'pass',
                vars: { status: '200', body: '{"data":{"id":"run-77","tag":"***"}}', id: 'run-77', tag: '***' },
                summary: `GET ${base}/ok/{{v}} returned 200`,
            });
            expect(hits).toContain('/ok/a%20b%2Fc');
            const extract = await callRunner<ActionResult>(a.runnerId, 'step.exec', { ...ref, repo_id: repo.id, action: { kind: 'extract', spec: { file: '*.txt', mode: 'regex', pattern: 'version: (\\S+)', var: 'ver' } } });
            expect(extract).toEqual({ kind: 'pass', vars: { ver: '3.1.4' }, summary: 'ver = 3.1.4 (from version.txt)' });
            expect(await callRunner<ActionResult>(a.runnerId, 'step.exec', { ...ref, repo_id: repo.id, action: { kind: 'extract', spec: { file: '../*', mode: 'regex', pattern: 'x', var: 'x' } } })).toEqual({ kind: 'unavailable', reason: 'path leaves the repo' });
            // A slow request the server stops waiting for: job.cancel aborts it on the runner.
            await expect(
                callRunner(a.runnerId, 'step.exec', { ...ref, repo_id: '', action: { kind: 'http', spec: { method: 'GET', url: `${base}/slow`, timeout_s: 60 }, vars: {}, secrets: {} } }, { timeoutMs: 800 }),
            ).rejects.toThrow(/did not answer within 800 ms/);
            await until('the runner to abort the slow request', () => slowClosed, 10_000);
            // None of the action reaches the stored payload (secrets ride in it).
            const stored = await testDb.selectFrom('runner_jobs').select('payload_redacted').where('type', '=', 'step.exec').execute();
            expect(stored.length).toBeGreaterThanOrEqual(4);
            expect(JSON.stringify(stored)).not.toContain('runner-tag-s3cr3t');

            // The same two steps in a Task run pinned to the runner.
            execFileSync('git', ['-C', repo.git_path, 'checkout', '-q', repo.default_branch ?? 'main']);
            writeFileSync(join(repo.git_path, 'version.txt'), 'version: 2.7.1\n');
            execFileSync('git', ['-C', repo.git_path, 'add', 'version.txt']);
            execFileSync('git', ['-C', repo.git_path, '-c', 'user.name=e2e', '-c', 'user.email=e2e@runner.test', 'commit', '-qm', 'version file']);
            const created = await app.inject({
                method: 'POST',
                url: '/api/workflows',
                headers: { cookie: admin.cookie, origin: TEST_ORIGIN },
                payload: {
                    name: 'ADR 0059 steps',
                    project_id: projectId,
                    status: 'active',
                    input_kind: 'item',
                    trigger: 'item_ready',
                    use_worktree: true,
                    push_code: false,
                    raises_pr: false,
                    graph: {
                        nodes: [
                            { id: 'start', type: 'start', position: { x: 0, y: 0 } },
                            { id: 'call', type: 'http', label: 'api', http: { method: 'GET', url: `${base}/ok/x`, pick: { id: 'data.id' } }, position: { x: 0, y: 1 } },
                            { id: 'read', type: 'extract', label: 'read', extract: { file: 'version.txt', mode: 'regex', pattern: 'version: (\\S+)', var: 'ver' }, position: { x: 0, y: 2 } },
                            { id: 'use', type: 'script', label: 'use', command: 'node -e "process.exit(process.env.ATLAS_VAR_READ_VER === \'2.7.1\' && process.env.ATLAS_VAR_ID === \'run-77\' ? 0 : 1)"', position: { x: 0, y: 3 } },
                            { id: 'end', type: 'end', position: { x: 0, y: 4 } },
                        ],
                        edges: [
                            { id: 'e1', source: 'start', target: 'call', kind: 'pass' },
                            { id: 'e2', source: 'call', target: 'read', kind: 'pass' },
                            { id: 'e3', source: 'read', target: 'use', kind: 'pass' },
                            { id: 'e4', source: 'use', target: 'end', kind: 'pass' },
                        ],
                    },
                },
            });
            expect(created.statusCode, created.body).toBe(201);
            const wfId = (created.json() as { id: string }).id;
            try {
                const itemId = await queueTask(projectId, wfId, admin.id, 'ADR 0059 steps on the runner');
                await kickWorkflowDispatch('test');
                const run = await finished(itemId);
                expect({ status: run.status, park_reason: run.park_reason, runner_id: run.runner_id }).toEqual({ status: 'completed', park_reason: null, runner_id: a.runnerId });
                expect(run.vars).toMatchObject({ 'api.id': 'run-77', id: 'run-77', 'read.ver': '2.7.1', ver: '2.7.1' });
                const jobs = await testDb.selectFrom('runner_jobs').select('type').where('workflow_run_id', '=', run.id).execute();
                expect(jobs.filter((j) => j.type === 'step.exec')).toHaveLength(2);
            } finally {
                await testDb.updateTable('workflows').set({ status: 'inactive' }).where('id', '=', wfId).execute();
            }
        } finally {
            await new Promise<void>((r) => web.close(() => r()));
            web.closeAllConnections();
        }
    });

    describe('a For-each batch on the runner', () => {
        const repo2 = join(scratch, 'foreach-repo-2');
        const repo2Id = 'e2e-foreach-repo-2';
        const loopGraph = (work: string) => ({
            nodes: [
                { id: 'start', type: 'start', position: { x: 0, y: 0 } },
                { id: 's1', type: 'script', label: 's1', command: 'node -e "require(\'fs\').appendFileSync(process.env.ATLAS_OUTPUT, \'sum=\' + process.env.ATLAS_VAR_REPO_NAME + \'-ok\\n\')"', position: { x: 0, y: 1 } },
                { id: 'work', type: 'script', label: 'work', command: work, position: { x: 0, y: 2 } },
                { id: 'end', type: 'end', position: { x: 0, y: 3 } },
            ],
            edges: [
                { id: 'e1', source: 'start', target: 's1', kind: 'pass' },
                { id: 'e2', source: 's1', target: 'work', kind: 'pass' },
                { id: 'e3', source: 'work', target: 'end', kind: 'pass' },
            ],
        });
        const make = async (name: string, input_kind: 'repo' | 'none', graph: unknown, delivery: { push_code: boolean; raises_pr: boolean }): Promise<string> => {
            const res = await app.inject({
                method: 'POST',
                url: '/api/workflows',
                headers: { cookie: admin.cookie, origin: TEST_ORIGIN },
                payload: { name, project_id: projectId, status: 'active', input_kind, trigger: 'manual', use_worktree: input_kind === 'repo', ...delivery, graph },
            });
            expect(res.statusCode, res.body).toBe(201);
            return (res.json() as { id: string }).id;
        };
        const parentGraph = (loopId: string) => ({
            nodes: [
                { id: 'start', type: 'start', position: { x: 0, y: 0 } },
                { id: 'each', type: 'foreach', sub_workflow_id: loopId, max_parallel: 2, position: { x: 0, y: 1 } },
                { id: 'end', type: 'end', position: { x: 0, y: 2 } },
            ],
            edges: [
                { id: 'e1', source: 'start', target: 'each', kind: 'pass' },
                { id: 'e2', source: 'each', target: 'end', kind: 'pass' },
            ],
        });
        const start = async (wfId: string): Promise<string> => {
            const res = await app.inject({ method: 'POST', url: `/api/workflows/${wfId}/runs`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: {} });
            expect(res.statusCode, res.body).toBeLessThan(300);
            return (res.json() as { run_id: string }).run_id;
        };
        const kids = (parentId: string) => testDb.selectFrom('workflow_runs').selectAll().where('parent_workflow_run_id', '=', parentId).orderBy('started_at').execute();

        beforeAll(async () => {
            rmSync(repo2, { recursive: true, force: true });
            const git = (...args: string[]) => execFileSync('git', args, { cwd: repo2, stdio: 'pipe' });
            execFileSync('git', ['init', '-q', '-b', 'main', repo2]);
            writeFileSync(join(repo2, 'README.md'), '# second\n');
            git('add', 'README.md');
            git('-c', 'user.name=e2e', '-c', 'user.email=e2e@runner.test', 'commit', '-qm', 'init');
            await testDb.insertInto('project_repos').values({ id: repo2Id, project_id: projectId, name: 'second', git_url: '', git_path: repo2, position: 5 }).execute();
        });

        afterAll(async () => {
            await testDb.deleteFrom('project_repos').where('id', '=', repo2Id).execute();
        });

        it("runs one child per repo on the runner; each child's $ATLAS_OUTPUT comes back over command.run as its vars", async () => {
            const loopId = await make('ADR 0059 loop', 'repo', loopGraph('node -e "process.exit(process.env.ATLAS_VAR_S1_SUM === process.env.ATLAS_VAR_REPO_NAME + \'-ok\' ? 0 : 1)"'), { push_code: false, raises_pr: false });
            const parentWf = await make('ADR 0059 batch', 'none', parentGraph(loopId), { push_code: false, raises_pr: false });
            const parentId = await start(parentWf);
            const parent = await until('the batch to finish', async () => {
                const r = await testDb.selectFrom('workflow_runs').selectAll().where('id', '=', parentId).executeTakeFirst();
                return r && r.status !== 'running' ? r : null;
            }, 150_000);
            expect({ status: parent.status, park_reason: parent.park_reason }).toEqual({ status: 'completed', park_reason: null });
            expect(parent.vars).toMatchObject({ 'foreach.each.completed': '2', 'foreach.each.failed': '0' });
            const children = await kids(parentId);
            expect(children).toHaveLength(2);
            for (const c of children) {
                expect(c).toMatchObject({ status: 'completed', runner_id: a.runnerId, foreach_child: true });
                const name = (c.vars as Record<string, string>)['repo_name'];
                expect(c.vars).toMatchObject({ 's1.sum': `${name}-ok`, sum: `${name}-ok` });
            }
            const scripts = await testDb.selectFrom('runner_jobs').select(['type', 'status']).where('workflow_run_id', 'in', children.map((c) => c.id)).where('type', '=', 'command.run').execute();
            expect(scripts).toHaveLength(4);
            expect(scripts.every((j) => j.status === 'done')).toBe(true);
        });

        it("stopping the batch cancels its children and pushes each one's committed work from the runner, with no PR", async () => {
            const commitThenWait =
                'node -e "const x=require(\'child_process\').execSync;require(\'fs\').writeFileSync(\'WIP.md\',\'wip\');x(\'git add WIP.md\');x(\'git -c user.name=e2e -c user.email=e2e@runner.test commit -qm wip\');setTimeout(()=>{},120000)"';
            const loopId = await make('ADR 0059 stopped loop', 'repo', loopGraph(commitThenWait), { push_code: true, raises_pr: true });
            const parentWf = await make('ADR 0059 stopped batch', 'none', parentGraph(loopId), { push_code: false, raises_pr: false });
            const parentId = await start(parentWf);
            const children = await until('both children committed', async () => {
                const rows = await kids(parentId);
                if (rows.length !== 2 || rows.some((r) => r.current_node_id !== 'work' || !r.worktree_path)) return null;
                const committed = rows.every((r) => {
                    try {
                        return execFileSync('git', ['-C', r.worktree_path as string, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).trim() === 'wip';
                    } catch {
                        return false;
                    }
                });
                return committed ? rows : null;
            }, 120_000);
            const stop = await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/stop`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN } });
            expect(stop.statusCode).toBe(200);
            await until('each child pushed', async () => {
                const rows = await kids(parentId);
                return rows.every((r) => r.status === 'cancelled' && r.stopped_push === 'pushed') ? rows : null;
            }, 90_000);
            const paths = await testDb.selectFrom('project_repos').select(['id', 'git_path']).where('project_id', '=', projectId).execute();
            for (const c of children) {
                const path = paths.find((p) => p.id === c.repo_id)?.git_path ?? '';
                expect(execFileSync('git', ['-C', path, 'show', `${c.branch}:WIP.md`], { encoding: 'utf8' })).toBe('wip');
            }
            const ops = await testDb.selectFrom('runner_jobs').select('payload_redacted').where('workflow_run_id', 'in', children.map((c) => c.id)).where('type', '=', 'git.op').execute();
            expect(JSON.stringify(ops)).toContain('"push"');
            expect(JSON.stringify(ops)).not.toContain('openPr');
        });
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

    it('sends a runner only the secrets its setup script references (ADR 0036)', async () => {
        const used = 'e2e-used-secret-7f3a9c41d2';
        const unused = 'e2e-unused-secret-b8e05d6a17';
        const repo = await testDb.selectFrom('project_repos').select('id').where('project_id', '=', projectId).executeTakeFirstOrThrow();
        await projectEnvFileService.dbUpsert(projectId, [
            { key: 'USED', value: used },
            { key: 'UNUSED', value: unused },
        ]);
        await setupScript(repo.id, 'echo ${variable.USED} > .atlas-probe\necho ${variable.USED}\n');
        try {
            hop.takeSent();
            const itemId = await queueTask(projectId, workflowId, member.id, 'Bob’s task with secrets');
            await kickWorkflowDispatch('test');
            const run = await finished(itemId);
            expect(run).toMatchObject({ status: 'completed', runner_id: b.runnerId });
            // Every byte the API sent Bob's runner: the referenced secret went (in the setup script), the other never did.
            const sent = hop.takeSent();
            expect(sent).toContain('"job_type":"agent.run"');
            expect(sent).toContain(used);
            expect(sent).not.toContain(unused);
            // What the runner sent back is stored masked.
            const steps = await testDb.selectFrom('agent_runs').select('output_text').where('workflow_run_id', '=', run.id).execute();
            for (const s of steps) {
                expect(s.output_text ?? '').not.toContain(used);
                expect(s.output_text ?? '').not.toContain(unused);
            }
        } finally {
            await setupScript(repo.id, '');
            await projectEnvFileService.dbUpsert(projectId, []);
        }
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
        const own = await app.inject({
            method: 'POST',
            url: '/api/auth/password',
            headers: { cookie: cookieOf(login), origin: TEST_ORIGIN },
            payload: { current_password: 'a third long password', new_password: 'cara’s own long password' },
        });
        expect(own.statusCode).toBe(204);
        const cara = { id: (login.json() as { id: string }).id, cookie: cookieOf(own) };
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
        expect(second.out).toContain(`Port ${a.m.proxyPort} (this runner's local MCP proxy) is in use: runner "laptop" may already be running`);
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
        expect(got[0]).toMatch(new RegExp(`Update your runner: this server speaks runner protocol ${RUNNER_PROTOCOL_VERSION}, yours speaks 999\\. Reinstall it: curl -fsSLo atlas-runner\\.tgz .*/runner/atlas-runner\\.tgz && npm i -g --allow-scripts=node-pty,esbuild \\./atlas-runner\\.tgz`));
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
