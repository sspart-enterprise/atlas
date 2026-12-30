// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Runner dispatch and the engine's git/script wrappers, against
// fake runner sockets.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ICommandRunPayload, IProjectRepo, IWorkflowGraph } from '@atlas/shared';
import { createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { SIMULATED_CAPS, connectFake, makeRunner, makeSharedRunner, type FakeSocket } from '../../tests/_fake-runner.js';
import { RunnerGoneError, resetRunnerGateway } from './runner-rpc.js';
import { environmentSecretsService } from './environment-secrets.js';
import { projectEnvFileService, repoEnvFileService } from './project-env-file.js';
import { credentialsService } from './credentials.js';
import {
    executionMode,
    isRunnerGone,
    jobSecretValues,
    pickRunner,
    RUNNER_WAIT,
    runnerCommand,
    runnerFit,
    runnerGitOp,
    runnerOfflineError,
    runnerPrepare,
    secretValues,
    toRunnerRepo,
    userRunner,
} from './runner-exec.js';

const REAL = { ...SIMULATED_CAPS, simulated: false };
const EMPTY: IWorkflowGraph = { nodes: [], edges: [] };
const wf = (graph: IWorkflowGraph = EMPTY, raises_pr = false, push_code = false, runner_labels: string[] = []) => ({ graph, raises_pr, push_code, runner_labels });

let userId: string;

async function wfRun(id: string, runnerId: string | null, status = 'running'): Promise<void> {
    await testDb
        .insertInto('workflows')
        .values({ id: 'wf-1', project_id: 'p1', name: 'W', graph: JSON.stringify(EMPTY) } as never)
        .onConflict((oc) => oc.column('id').doNothing())
        .execute();
    await testDb
        .insertInto('workflow_runs')
        .values({ id, workflow_id: 'wf-1', project_id: 'p1', status, runner_id: runnerId, graph_snapshot: '{}' } as never)
        .execute();
}

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    userId = (await createTestUser()).user.id;
    await insertProject('p1');
});
afterEach(() => {
    resetRunnerGateway();
    vi.restoreAllMocks();
});
afterAll(async () => {
    await closeTestDb();
});

describe('small helpers', () => {
    it('executionMode reads ATLAS_EXECUTION', () => {
        const saved = process.env['ATLAS_EXECUTION'];
        try {
            process.env['ATLAS_EXECUTION'] = ' LOCAL ';
            expect(executionMode()).toBe('local');
            process.env['ATLAS_EXECUTION'] = 'runner';
            expect(executionMode()).toBe('runner');
            delete process.env['ATLAS_EXECUTION'];
            expect(executionMode()).toBe('runner');
        } finally {
            process.env['ATLAS_EXECUTION'] = saved;
        }
    });

    it('isRunnerGone tells a RunnerGoneError apart', () => {
        expect(isRunnerGone(new RunnerGoneError('r', 'x'))).toBe(true);
        expect(isRunnerGone(new Error('x'))).toBe(false);
    });

    it('toRunnerRepo falls back to the server path and main', async () => {
        const repo = { id: 'r', name: 'n', git_url: '', git_path: '/srv/r', default_branch: ' ' } as IProjectRepo;
        expect(await toRunnerRepo(repo, 'r-1')).toEqual({ id: 'r', name: 'n', url: '/srv/r', default_branch: 'main', identity: null });
        expect(await toRunnerRepo({ ...repo, git_url: 'https://x/r.git', default_branch: 'dev' }, 'r-1')).toMatchObject({ url: 'https://x/r.git', default_branch: 'dev' });
        expect(await toRunnerRepo({ ...repo, default_branch: null as unknown as string }, 'r-1')).toMatchObject({ default_branch: 'main' });
    });

    it('runnerOfflineError names the runner, or its id when unknown', async () => {
        const r = await makeRunner('desk', userId);
        expect((await runnerOfflineError(r.id)).message).toContain('desk');
        expect((await runnerOfflineError('ghost')).message).toContain('ghost');
    });
});

describe('pickRunner', () => {
    it('is null with no user or nothing online', async () => {
        expect(await pickRunner(null, wf(), 'p1')).toBeNull();
        await makeRunner('a', userId);
        expect(await pickRunner(userId, wf(), 'p1')).toBeNull();
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
    });

    it('picks a simulated runner regardless of CLIs', async () => {
        const r = await makeRunner('a', userId);
        await connectFake(r);
        expect(await pickRunner(userId, wf(), 'p1')).toBe(r.id);
    });

    it("skips a runner without the agents' CLIs, or without gh when the workflow pushes a PR", async () => {
        await insertAgent({ id: 'ag-claude' });
        await insertAgent({ id: 'ag-ollama', cli: 'ollama' as never, model: 'llama3' });
        const graph: IWorkflowGraph = {
            nodes: [
                { id: 'n1', type: 'agent', agent_id: 'ag-claude', position: { x: 0, y: 0 } },
                { id: 'n2', type: 'agent', agent_id: 'ag-ollama', position: { x: 0, y: 0 } },
                { id: 'n3', type: 'agent', position: { x: 0, y: 0 } },
            ],
            edges: [],
        } as IWorkflowGraph;
        const noCli = await makeRunner('nocli', userId);
        await connectFake(noCli, { capabilities: REAL });
        expect(await pickRunner(userId, wf(graph), 'p1')).toBeNull();
        expect(await runnerFit(userId, wf(graph), 'p1')).toEqual({ reason: 'missing CLI claude' });

        const withCli = await makeRunner('cli', userId);
        await connectFake(withCli, { capabilities: { ...REAL, claude: true, ollama: true } });
        expect(await pickRunner(userId, wf(graph), 'p1')).toBe(withCli.id);
        expect(await pickRunner(userId, wf(graph, true, true), 'p1')).toBeNull();
        expect(await runnerFit(userId, wf(graph, true, true), 'p1')).toEqual({ reason: RUNNER_WAIT.gh });
        // raises_pr without push_code needs no gh.
        expect(await pickRunner(userId, wf(graph, true, false), 'p1')).toBe(withCli.id);

        // gh installed but logged out is not enough to open the PR.
        const loggedOut = await makeRunner('gh-out', userId);
        await connectFake(loggedOut, { capabilities: { ...REAL, claude: true, ollama: true, gh: true, logged_in: { gh: false } } });
        expect(await runnerFit(userId, wf(graph, true, true), 'p1')).toEqual({ reason: RUNNER_WAIT.gh });

        const withGh = await makeRunner('gh', userId);
        await connectFake(withGh, { capabilities: { ...REAL, claude: true, ollama: true, gh: true, logged_in: { gh: true } } });
        expect(await pickRunner(userId, wf(graph, true, true), 'p1')).toBe(withGh.id);
    });

    it('a Codex agent needs a runner that reported codex; otherwise the Queue says "missing CLI codex"', async () => {
        await insertAgent({ id: 'ag-codex', cli: 'codex', model: 'gpt-5.3-codex' });
        const graph = { nodes: [{ id: 'n1', type: 'agent', agent_id: 'ag-codex', position: { x: 0, y: 0 } }], edges: [] } as IWorkflowGraph;
        const noCodex = await makeRunner('no-codex', userId);
        await connectFake(noCodex, { capabilities: { ...REAL, claude: true, codex: false } });
        expect(await pickRunner(userId, wf(graph), 'p1')).toBeNull();
        expect(await runnerFit(userId, wf(graph), 'p1')).toEqual({ reason: 'missing CLI codex' });

        const withCodex = await makeRunner('codex', userId);
        await connectFake(withCodex, { capabilities: { ...REAL, codex: true } });
        expect(await pickRunner(userId, wf(graph), 'p1')).toBe(withCodex.id);
    });

    it('skips a runner with no free slot', async () => {
        const r = await makeRunner('a', userId);
        await testDb.updateTable('runners').set({ max_parallel_jobs: 1 }).where('id', '=', r.id).execute();
        await connectFake(r);
        await wfRun('wr-busy', r.id);
        expect(await pickRunner(userId, wf(), 'p1')).toBeNull();
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.busy });
    });

    it('prefers the runner with fewer live runs', async () => {
        const a = await makeRunner('a', userId);
        const b = await makeRunner('b', userId);
        await testDb.updateTable('runners').set({ max_parallel_jobs: 5 }).execute();
        await connectFake(a);
        await connectFake(b);
        await wfRun('wr-1', a.id);
        await wfRun('wr-done', b.id, 'completed');
        expect(await pickRunner(userId, wf(), 'p1')).toBe(b.id);
    });
});

describe('runnerFit asks for the CLI of the Task\'s git host', () => {
    const raisesPr = wf(EMPTY, true, true);
    const caps = (gh: boolean | null, glab: boolean | null) => ({ capabilities: { ...REAL, gh: gh !== null, glab: glab !== null, logged_in: { gh, glab } } });

    it('g) a GitLab repo with no credential needs a logged-in glab; with a credential it needs none', async () => {
        await insertProject('p-gl', 'GLB', { no_repo: true });
        await insertProjectRepo('p-gl', { id: 'repo-gl', git_url: 'https://gitlab.com/acme/api.git' });
        const runner = await makeRunner('gh-only', userId);
        await connectFake(runner, caps(true, false));
        expect(await runnerFit(userId, raisesPr, 'p-gl', ['repo-gl'])).toEqual({ reason: 'GitLab CLI not logged in' });
        expect(RUNNER_WAIT.glab).toBe('GitLab CLI not logged in');
        expect(await pickRunner(userId, raisesPr, 'p-gl', ['repo-gl'])).toBeNull();

        const cred = await credentialsService.create({ label: 'GL', host: 'gitlab', kind: 'pat', username: 'oauth2', token: 'glpat-test', scope: 'api', expires_at: null });
        await testDb.updateTable('project_repos').set({ credential_id: cred.id }).where('id', '=', 'repo-gl').execute();
        // The server opens the MR with the credential: the runner needs neither CLI logged in.
        expect(await runnerFit(userId, raisesPr, 'p-gl', ['repo-gl'])).toEqual({ runner_id: runner.id });
    });

    it('h) a GitHub repo still needs gh, and so does a project with no repos; a Task over both hosts needs both', async () => {
        await insertProject('p-mix', 'MIX', { no_repo: true });
        expect(await runnerFit(userId, raisesPr, 'p-mix', null)).toEqual({ reason: RUNNER_WAIT.none });
        const runner = await makeRunner('glab-only', userId);
        await connectFake(runner, caps(false, true));
        // No repos, and no project: gh, as before.
        expect(await runnerFit(userId, raisesPr, 'p-mix')).toEqual({ reason: RUNNER_WAIT.gh });
        expect(await runnerFit(userId, raisesPr, null)).toEqual({ reason: RUNNER_WAIT.gh });

        await insertProjectRepo('p-mix', { id: 'repo-gh', git_url: 'https://github.com/acme/web.git' });
        await insertProjectRepo('p-mix', { id: 'repo-gl2', git_url: 'https://gitlab.com/acme/api.git' });
        // No repo ids: the first repo, GitHub.
        expect(await runnerFit(userId, raisesPr, 'p-mix', null)).toEqual({ reason: RUNNER_WAIT.gh });
        expect(await runnerFit(userId, raisesPr, 'p-mix', ['repo-gl2'])).toEqual({ runner_id: runner.id });
        expect(await runnerFit(userId, raisesPr, 'p-mix', ['repo-gl2', 'repo-gh'])).toEqual({ reason: RUNNER_WAIT.gh });

        // gh is checked first (above); with gh logged in, glab missing entirely counts as not logged in.
        resetRunnerGateway();
        const both = await makeRunner('both', userId);
        await connectFake(both, caps(true, null));
        expect(await runnerFit(userId, raisesPr, 'p-mix', ['repo-gl2', 'repo-gh'])).toEqual({ reason: RUNNER_WAIT.glab });
        // A workflow that opens no PR needs no login at all.
        expect(await runnerFit(userId, wf(), 'p-mix', ['repo-gl2', 'repo-gh'])).toEqual({ runner_id: both.id });
    });

    it('e) a generic repo needs no host CLI login', async () => {
        await insertProject('p-gen', 'GEN', { no_repo: true });
        await insertProjectRepo('p-gen', { id: 'repo-gen', git_url: 'https://git.example.com/acme/api.git' });
        const runner = await makeRunner('no-cli', userId);
        await connectFake(runner, caps(null, null));
        expect(await runnerFit(userId, raisesPr, 'p-gen', ['repo-gen'])).toEqual({ runner_id: runner.id });
    });
});

describe('shared runners', () => {
    const allow = () => testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute();
    const slots = (id: string, n: number) => testDb.updateTable('runners').set({ max_parallel_jobs: n }).where('id', '=', id).execute();

    it('a) owner has no runner: a shared runner takes it only when the project allows', async () => {
        const s = await makeSharedRunner();
        await connectFake(s);
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
        await allow();
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ runner_id: s.id });
    });

    it('b) owner runner full, shared free: shared takes it', async () => {
        const own = await makeRunner('own', userId);
        await slots(own.id, 1);
        await connectFake(own);
        await wfRun('wr-own', own.id);
        const s = await makeSharedRunner();
        await connectFake(s);
        expect(await pickRunner(userId, wf(), 'p1')).toBeNull();
        await allow();
        expect(await pickRunner(userId, wf(), 'p1')).toBe(s.id);
    });

    it('c) both free: the owner’s runner wins even with more live runs', async () => {
        const own = await makeRunner('own', userId);
        await slots(own.id, 5);
        await connectFake(own);
        await wfRun('wr-1', own.id);
        await wfRun('wr-2', own.id);
        const s = await makeSharedRunner();
        await connectFake(s);
        await allow();
        expect(await pickRunner(userId, wf(), 'p1')).toBe(own.id);
    });

    it('d) both full: busy', async () => {
        const own = await makeRunner('own', userId);
        await slots(own.id, 1);
        await connectFake(own);
        await wfRun('wr-own', own.id);
        const s = await makeSharedRunner();
        await slots(s.id, 1);
        await connectFake(s);
        await wfRun('wr-shared', s.id);
        await allow();
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.busy });
    });

    it('e) a Task with no owner uses a shared runner in an allowed project and waits elsewhere', async () => {
        const s = await makeSharedRunner();
        await connectFake(s);
        expect(await runnerFit(null, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
        await allow();
        expect(await runnerFit(null, wf(), 'p1')).toEqual({ runner_id: s.id });
        expect(await runnerFit(null, wf(), null)).toEqual({ reason: RUNNER_WAIT.none });
    });

    it('f) a revoked or offline shared runner is not a candidate', async () => {
        await allow();
        await makeSharedRunner('offline');
        const revoked = await makeSharedRunner('revoked');
        await connectFake(revoked);
        await testDb.updateTable('runners').set({ revoked_at: new Date().toISOString() } as never).where('id', '=', revoked.id).execute();
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
        expect(await runnerFit(null, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
    });

    it('g) required labels: every one must be on the runner', async () => {
        const own = await makeRunner('own', userId);
        await connectFake(own);
        const s = await makeSharedRunner('build-01', ['linux']);
        await connectFake(s);
        await allow();
        expect(await runnerFit(userId, wf(EMPTY, false, false, ['linux']), 'p1')).toEqual({ runner_id: s.id });
        expect(await runnerFit(userId, wf(EMPTY, false, false, ['linux', 'gpu']), 'p1')).toEqual({ reason: RUNNER_WAIT.labels(['gpu']) });
        expect(RUNNER_WAIT.labels(['gpu'])).toBe('no runner labelled gpu');
        // Both runners are simulated: the label check still applies to them.
        expect(await runnerFit(userId, wf(EMPTY, false, false, ['gpu']), 'p1')).toEqual({ reason: 'no runner labelled gpu' });
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ runner_id: own.id });
    });

    it('g2) a runner carrying the labels reports what else it lacks', async () => {
        await insertAgent({ id: 'ag-claude' });
        const graph = { nodes: [{ id: 'n1', type: 'agent', agent_id: 'ag-claude', position: { x: 0, y: 0 } }], edges: [] } as IWorkflowGraph;
        await connectFake(await makeRunner('own', userId));
        await connectFake(await makeSharedRunner('gpu-01', ['gpu']), { capabilities: REAL });
        await allow();
        expect(await runnerFit(userId, wf(graph, false, false, ['gpu']), 'p1')).toEqual({ reason: RUNNER_WAIT.cli('claude') });
    });

    it('h) another person’s runner is never a candidate', async () => {
        const other = await makeRunner('theirs');
        await connectFake(other);
        await allow();
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
        expect(await runnerFit(null, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
    });
});

// Wave 11 (ADR 0049): a project's required tools, checked on every runner including a simulated one.
describe('required tools', () => {
    const require = (tools: string[]) => testDb.updateTable('projects').set({ required_tools: tools }).where('id', '=', 'p1').execute();
    const withTools = (tools: Record<string, string>) => ({ capabilities: { ...SIMULATED_CAPS, tools } });

    it('a project requiring java waits on a runner without it, simulated or not; a runner with it is picked', async () => {
        await require(['java']);
        const own = await makeRunner('own', userId);
        const sock = await connectFake(own);
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: 'missing tool java' });
        expect(await pickRunner(userId, wf(), 'p1')).toBeNull();
        sock.close();
        await connectFake(own, { capabilities: { ...REAL, tools: {} } });
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.tool('java') });
        resetRunnerGateway();
        await connectFake(own, withTools({ java: '21.0.1' }));
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ runner_id: own.id });
    });

    it('labels are reported before tools, tools before CLIs', async () => {
        await insertAgent({ id: 'ag-claude' });
        const graph = { nodes: [{ id: 'n1', type: 'agent', agent_id: 'ag-claude', position: { x: 0, y: 0 } }], edges: [] } as IWorkflowGraph;
        await require(['java']);
        await connectFake(await makeRunner('own', userId), { capabilities: REAL });
        expect(await runnerFit(userId, wf(graph, false, false, ['gpu']), 'p1')).toEqual({ reason: RUNNER_WAIT.labels(['gpu']) });
        expect(await runnerFit(userId, wf(graph), 'p1')).toEqual({ reason: RUNNER_WAIT.tool('java') });
        await require([]);
        expect(await runnerFit(userId, wf(graph), 'p1')).toEqual({ reason: RUNNER_WAIT.cli('claude') });
    });

    it("M4: a tool reported with version '' is present; 'constructor' is a tool name, not an inherited key", async () => {
        await require(['make', 'constructor']);
        const own = await makeRunner('own', userId);
        await connectFake(own, withTools({ make: '' }));
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: 'missing tool constructor' });
        resetRunnerGateway();
        await connectFake(own, withTools({ make: '', constructor: '1.0' }));
        expect(await runnerFit(userId, wf(), 'p1')).toEqual({ runner_id: own.id });
    });

    it('a project-less run has no required tools', async () => {
        await require(['java']);
        const own = await makeRunner('own', userId);
        await connectFake(own);
        expect(await runnerFit(userId, wf(), null)).toEqual({ runner_id: own.id });
    });
});

describe('userRunner hints (ADR 0049)', () => {
    it('no_runner carries runner_none with no runners, runner_offline naming the most recently seen one', async () => {
        await expect(userRunner(userId)).rejects.toMatchObject({ details: { code: 'no_runner', hint: { kind: 'runner_none' } } });
        const old = await makeRunner('old', userId);
        const recent = await makeRunner('recent', userId);
        await testDb.updateTable('runners').set({ last_seen_at: '2026-01-01T00:00:00Z' }).where('id', '=', old.id).execute();
        await testDb.updateTable('runners').set({ last_seen_at: '2026-06-01T00:00:00Z' }).where('id', '=', recent.id).execute();
        await expect(userRunner(userId)).rejects.toMatchObject({
            details: { code: 'no_runner', hint: { kind: 'runner_offline', command: 'atlas-runner run --name recent', link: { href: '/runners' } } },
        });
    });

    it('runner_offline for a named runner carries its own hint', async () => {
        const mine = await makeRunner('desk', userId);
        await expect(userRunner(userId, mine.id)).rejects.toMatchObject({
            details: { code: 'runner_offline', hint: { kind: 'runner_offline', message: expect.stringMatching(/^Runner desk is offline/), command: 'atlas-runner run --name desk' } },
        });
    });
});

describe('userRunner', () => {
    it('requires an online runner of the user', async () => {
        await expect(userRunner(null)).rejects.toMatchObject({ status: 409, details: { code: 'no_runner' } });
        const r = await makeRunner('a', userId);
        await expect(userRunner(userId)).rejects.toMatchObject({ details: { code: 'no_runner' } });
        await connectFake(r);
        expect(await userRunner(userId)).toBe(r.id);
    });

    it('checks a named runner is theirs and online', async () => {
        const mine = await makeRunner('mine', userId);
        const theirs = await makeRunner('theirs');
        await expect(userRunner(userId, theirs.id)).rejects.toMatchObject({ status: 404 });
        await expect(userRunner(userId, mine.id)).rejects.toMatchObject({ status: 409, details: { code: 'runner_offline' } });
        await connectFake(mine);
        expect(await userRunner(userId, mine.id)).toBe(mine.id);
    });

    it('ranks a person’s runners by running Tasks, the number max_parallel_jobs limits', async () => {
        const a = await makeRunner('a', userId);
        const b = await makeRunner('b', userId);
        await connectFake(a);
        await connectFake(b);
        await wfRun('wr-a', a.id);
        for (const j of ['j1', 'j2', 'j3']) {
            await testDb.insertInto('runner_jobs').values({ id: j, runner_id: b.id, type: 'command.run', status: 'running', payload_redacted: '{}' } as never).execute();
        }
        expect(await userRunner(userId)).toBe(b.id);
    });
});

describe('userRunner is personal', () => {
    it('never returns a shared runner, named or not', async () => {
        const s = await makeSharedRunner();
        await connectFake(s);
        await testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute();
        await expect(userRunner(userId)).rejects.toMatchObject({ status: 409, details: { code: 'no_runner' } });
        await expect(userRunner(userId, s.id)).rejects.toMatchObject({ status: 404 });
    });
});

describe('engine wrappers', () => {
    let runnerId: string;
    let sock: FakeSocket;
    const run = () => ({ id: 'wr-x', runner_id: runnerId, project_id: 'p1', item_id: null, branch: 'atlas/wf/x' });

    beforeEach(async () => {
        const r = await makeRunner('a', userId);
        runnerId = r.id;
        sock = await connectFake(r);
        await wfRun('wr-x', r.id);
    });

    it('runnerPrepare sends checkout.prepare and records each clone (insert, then update)', async () => {
        sock.reply = () => ({ paths: { p1: '/w/p1' } });
        await runnerPrepare(run(), true, 'msg');
        const start = sock.of('job.start')[0]!;
        expect(start.payload).toMatchObject({ run_id: 'wr-x', branch: 'atlas/wf/x', push_upstream: true, commit_message: 'msg' });
        sock.reply = () => ({ paths: {} });
        await runnerPrepare(run(), false, null);
        const row = await testDb.selectFrom('runner_checkouts').selectAll().where('runner_id', '=', runnerId).executeTakeFirstOrThrow();
        expect(row).toMatchObject({ repo_id: 'p1', path: '', clone_status: 'ready' });
    });

    it('runnerPrepare refuses a run with no repository', async () => {
        await expect(runnerPrepare({ ...run(), branch: null }, false, null)).rejects.toThrow('no repository');
    });

    it('runnerGitOp sends git.op with the repo', async () => {
        sock.reply = () => ({ ok: true });
        await expect(runnerGitOp(run(), 'p1', { op: 'status' } as never)).resolves.toEqual({ ok: true });
        expect(sock.of('job.start')[0]!.payload).toMatchObject({ repo_id: 'p1', op: 'status' });
    });

    it('runnerCommand sends the command with the secrets to mask and the gate timeout', async () => {
        sock.reply = () => ({ kind: 'ran', exit_code: 0 });
        const saved = process.env['ATLAS_GATE_TIMEOUT_MS'];
        process.env['ATLAS_GATE_TIMEOUT_MS'] = '1234';
        try {
            const repo = { id: 'p1', project_id: 'p1' } as IProjectRepo;
            await runnerCommand(run(), repo, 'npm test', { step_id: 's', step_label: 'Test' });
            expect(sock.of('job.start')[0]!.payload).toMatchObject({ command: 'npm test', timeout_ms: 1234, redact: [] });
            delete process.env['ATLAS_GATE_TIMEOUT_MS'];
            await runnerCommand(run(), { ...repo, project_id: null as unknown as string }, 'x', { step_id: 's', step_label: 'T' });
            expect(sock.of('job.start')[1]!.payload).toMatchObject({ timeout_ms: 600_000 });
        } finally {
            if (saved === undefined) delete process.env['ATLAS_GATE_TIMEOUT_MS'];
            else process.env['ATLAS_GATE_TIMEOUT_MS'] = saved;
        }
    });

    it('runnerCommand reports the step unavailable when the secrets cannot be loaded', async () => {
        vi.spyOn(environmentSecretsService, 'decryptAll').mockRejectedValue(new Error('bad key'));
        const out = await runnerCommand(run(), { id: 'p1', project_id: 'p1' } as IProjectRepo, 'x', { step_id: 's', step_label: 'T' });
        expect(out).toMatchObject({ kind: 'unavailable' });
        expect(sock.of('job.start')).toHaveLength(0);
    });

    describe('only the secrets the checkout uses', () => {
        const repo = { id: 'p1', project_id: 'p1' } as IProjectRepo;
        beforeEach(async () => {
            await environmentSecretsService.replaceAll([
                { key: 'USED', value: 'used-value-1' },
                { key: 'UNUSED', value: 'unused-value-2' },
            ]);
            await projectEnvFileService.dbUpsert('p1', [{ key: 'PROJ', value: 'proj-value-3' }]);
            await testDb.updateTable('project_repos').set({ setup_sh_body: 'echo ${variable.USED}', setup_by_org_admin: true }).where('id', '=', 'p1').execute();
            await insertProjectRepo('p1', { id: 'repo-without-script' });
        });

        it('a) jobSecretValues returns only what the repos’ scripts reference, for the runner’s OS', async () => {
            expect(await jobSecretValues('p1', ['p1'], false)).toEqual(['used-value-1']);
            expect(await jobSecretValues('p1', ['p1'], true)).toEqual([]); // setup_ps1_body is empty
            expect(await jobSecretValues('p1', [], false)).toEqual([]);
            expect(await jobSecretValues('p1', ['p1', 'repo-without-script'], false)).toEqual(['used-value-1']);
        });

        it('a2) secretValues masks every repo secret, even two repos holding one key', async () => {
            await repoEnvFileService.dbUpsert('p1', [{ key: 'DB', value: 'repo-one-value' }]);
            await repoEnvFileService.dbUpsert('repo-without-script', [{ key: 'DB', value: 'repo-two-value' }]);
            const values = await secretValues('p1');
            expect(values).toEqual(expect.arrayContaining(['used-value-1', 'proj-value-3', 'repo-one-value', 'repo-two-value']));
        });

        it('b) jobSecretValues decrypts nothing when no script has a placeholder', async () => {
            const spy = vi.spyOn(environmentSecretsService, 'decryptAll');
            await jobSecretValues('p1', ['repo-without-script'], false);
            expect(spy).not.toHaveBeenCalled();
        });

        it('c) runnerCommand after setup sends the referenced values only, and the server masks the rest', async () => {
            sock.reply = () => ({ kind: 'fail', output: 'leak unused-value-2 and proj-value-3', exit_code: 1, log_path: null });
            const out = await runnerCommand({ ...run(), setup_done: true }, repo, 'cat .env', { step_id: 's', step_label: 'T' });
            const payload = sock.of('job.start')[0]!.payload as ICommandRunPayload;
            expect(payload.redact).toEqual(['used-value-1']);
            expect(JSON.stringify(payload)).not.toContain('unused-value-2');
            expect(out).toMatchObject({ kind: 'fail', output: 'leak *** and ***' });
            const job = await testDb.selectFrom('runner_jobs').select('result').where('type', '=', 'command.run').executeTakeFirstOrThrow();
            expect(job.result).toEqual({ kind: 'fail', exit_code: 1, log_path: null });
        });

        it('c2) what the runner reports as unavailable, or as a failed job, is masked with every secret', async () => {
            sock.reply = () => ({ kind: 'unavailable', reason: 'could not read unused-value-2' });
            const out = await runnerCommand({ ...run(), setup_done: true }, repo, 'x', { step_id: 's', step_label: 'T' });
            expect(out).toEqual({ kind: 'unavailable', reason: 'could not read ***' });
            sock.reply = () => {
                throw new Error('spawn failed proj-value-3');
            };
            await expect(runnerCommand(run(), repo, 'x', { step_id: 's', step_label: 'T' })).rejects.toThrow(/^spawn failed \*\*\*$/);
            await expect(runnerGitOp(run(), 'p1', { op: 'push', target: 'x' } as never)).rejects.toThrow(/^spawn failed \*\*\*$/);
            vi.spyOn(environmentSecretsService, 'decryptAll').mockRejectedValue(new Error('bad key'));
            await expect(runnerGitOp(run(), 'p1', { op: 'push', target: 'x' } as never)).rejects.toThrow('withheld');
        });

        it('c3) a runner that is gone stays a RunnerGoneError through the mask', async () => {
            resetRunnerGateway();
            await expect(runnerGitOp(run(), 'p1', { op: 'push', target: 'x' } as never)).rejects.toBeInstanceOf(RunnerGoneError);
        });

        it('d) runnerCommand before any setup sends no secret', async () => {
            sock.reply = () => ({ kind: 'pass', output: '', exit_code: 0, log_path: null });
            await runnerCommand({ ...run(), setup_done: false }, repo, 'npm test', { step_id: 's', step_label: 'T' });
            expect((sock.of('job.start')[0]!.payload as ICommandRunPayload).redact).toEqual([]);
        });
    });
});
