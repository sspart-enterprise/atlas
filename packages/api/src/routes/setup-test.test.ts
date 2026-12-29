// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// POST /api/projects/:id/repos/:repoId/setup-test (Wave 11, ADR 0049): a repo's setup script on the
// caller's own runner, streamed back over `dry_run_*` SSE to the caller only. Driven with a fake runner.
import type { App } from '../http/app.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sse = vi.hoisted(() => ({ events: [] as Array<{ event: Record<string, unknown>; scope: unknown }> }));
vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => undefined,
    broadcastSSE: vi.fn((event: Record<string, unknown>, scope: unknown) => sse.events.push({ event, scope })),
}));

import { addMember, buildTestApp, createTestUser, runAs, TEST_ORIGIN } from '../../tests/_auth.js';
import { connectFake, makeRunner, until, type FakeSocket } from '../../tests/_fake-runner.js';
import { insertAgent, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { projectEnvFileService } from '../services/project-env-file.js';
import { resetRunnerGateway, runnerTimings } from '../services/runner-rpc.js';

const SECRET = 'SECRET_VALUE_123';
const PEM = '-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nAB==\n-----END KEY-----';
let app: App;
let user: { id: string; cookie: string };
const savedGrace = runnerTimings.graceMs;

const post = (cookie: string, repoId = 'p1', projectId = 'p1', payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: `/api/projects/${projectId}/repos/${repoId}/setup-test`, headers: { cookie, origin: TEST_ORIGIN }, payload });
const of = (type: string) => sse.events.filter((e) => e.event['type'] === type);
const script = (sh: string, ps1 = '') => testDb.updateTable('project_repos').set({ setup_sh_body: sh, setup_ps1_body: ps1 } as never).where('id', '=', 'p1').execute();

async function online(over: Record<string, unknown> = {}, name = 'laptop'): Promise<FakeSocket> {
    return connectFake(await makeRunner(name, user.id), over);
}
async function started(sock: FakeSocket) {
    await until(() => sock.of('job.start').length > 0, 'job.start');
    return sock.of('job.start')[0]!;
}

beforeAll(async () => {
    app = await buildTestApp({ as: 'anonymous' });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    sse.events.length = 0;
    const u = await createTestUser();
    user = { id: u.user.id, cookie: u.cookie };
    await insertProject('p1', 'ATL');
    await addMember('p1', user.id, 'member');
    await projectEnvFileService.dbUpsert('p1', [
        { key: 'SECRET', value: SECRET },
        { key: 'PEM', value: PEM },
    ]);
    await script('echo "${variable.SECRET}"\necho "${variable.PEM}"', 'Write-Output "${variable.SECRET}"');
});
afterEach(() => {
    resetRunnerGateway();
    runnerTimings.graceMs = savedGrace;
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

describe('the stream', () => {
    it('202, then started, masked output lines and done, to the caller only; nothing stored, no Task or run created', async () => {
        const sock = await online();
        const res = await post(user.cookie);
        expect(res.statusCode).toBe(202);
        const testId = res.json().test_id as string;
        const start = await started(sock);
        expect(start.payload).toMatchObject({ op: 'setupTest', test_id: testId, setup: `echo "${SECRET}"\necho "${PEM}"`, redact: [SECRET, PEM] });
        const base = { dryRunId: testId, projectId: 'p1', repoId: 'p1' };
        expect(of('dry_run_started')).toEqual([{ event: { type: 'dry_run_started', ...base }, scope: { userId: user.id } }]);

        sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'progress', lines: [`token ${SECRET}`, 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'AB=='] });
        sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stderr', lines: ['warn'] });
        sock.receive({ type: 'job.result', job_id: start.job_id, ok: true, result: { kind: 'setup', ok: false, output: '', exit_code: 2, timed_out: false } });
        await until(() => of('dry_run_done').length > 0, 'done');

        expect(of('dry_run_output').map((e) => [e.event['output'], e.event['stream'], e.scope])).toEqual([
            ['token ***', 'stdout', { userId: user.id }],
            // M6: a PEM's body lines are masked whatever their length, its short last line too.
            ['***', 'stdout', { userId: user.id }],
            ['***', 'stdout', { userId: user.id }],
            ['warn', 'stderr', { userId: user.id }],
        ]);
        expect(of('dry_run_done')).toEqual([{ event: { type: 'dry_run_done', ...base, exitCode: 2, output: 'token ***\n***\n***\nwarn\n', status: 'error' }, scope: { userId: user.id } }]);

        const job = await testDb.selectFrom('runner_jobs').select(['payload_redacted', 'result']).where('id', '=', start.job_id).executeTakeFirstOrThrow();
        const stored = JSON.stringify(job);
        expect(stored).not.toContain('echo');
        expect(stored).not.toContain(SECRET);
        expect(stored).not.toContain('token');
        for (const table of ['items', 'workflow_runs', 'agent_runs'] as const) {
            expect(await testDb.selectFrom(table).select('id').execute()).toEqual([]);
        }
    });

    it('a pass reads completed with its exit code; a timeout says so (errorDetail timeout)', async () => {
        const sock = await online();
        await post(user.cookie);
        const start = await started(sock);
        sock.receive({ type: 'job.result', job_id: start.job_id, ok: true, result: { kind: 'setup', ok: true, output: '', exit_code: 0, timed_out: false } });
        await until(() => of('dry_run_done').length > 0, 'done');
        expect(of('dry_run_done')[0]!.event).toMatchObject({ exitCode: 0, status: 'completed', output: '' });
        expect(of('dry_run_done')[0]!.event).not.toHaveProperty('errorDetail');

        sse.events.length = 0;
        await post(user.cookie);
        await until(() => sock.of('job.start').length > 1, 'second start');
        const second = sock.of('job.start')[1]!;
        sock.receive({ type: 'job.result', job_id: second.job_id, ok: true, result: { kind: 'setup', ok: false, output: '', exit_code: null, timed_out: true } });
        await until(() => of('dry_run_done').length > 0, 'done');
        expect(of('dry_run_done')[0]!.event).toMatchObject({ exitCode: -1, status: 'error', errorDetail: 'timeout' });
    });

    it('dry_run_done.output is the last 64 KB of the streamed lines', async () => {
        const sock = await online();
        await post(user.cookie);
        const start = await started(sock);
        const line = 'x'.repeat(1000);
        sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: [...Array.from({ length: 80 }, () => line), 'the end'] });
        sock.receive({ type: 'job.result', job_id: start.job_id, ok: true, result: { kind: 'setup', ok: true, output: '', exit_code: 0, timed_out: false } });
        await until(() => of('dry_run_done').length > 0, 'done');
        const output = of('dry_run_done')[0]!.event['output'] as string;
        expect(output).toHaveLength(64 * 1024);
        expect(output.endsWith('the end\n')).toBe(true);
    });

    it('a failed job ends with the output so far and the masked error', async () => {
        const sock = await online();
        await post(user.cookie);
        const start = await started(sock);
        sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: ['before'] });
        sock.receive({ type: 'job.result', job_id: start.job_id, ok: false, error: `spawn failed near ${SECRET}` });
        await until(() => of('dry_run_done').length > 0, 'done');
        expect(of('dry_run_done')[0]!.event).toMatchObject({ exitCode: -1, status: 'error', output: 'before\nspawn failed near ***' });
        // Streamed as a line too: the dialog shows the streamed lines, so it would drop a reason only in done.
        expect(of('dry_run_output').map((e) => [e.event['output'], e.event['stream']])).toEqual([
            ['before', 'stdout'],
            ['spawn failed near ***', 'stderr'],
        ]);
    });

    it('the runner dropping mid-test ends it with the offline line', async () => {
        runnerTimings.graceMs = 20;
        const sock = await online();
        await post(user.cookie);
        await started(sock);
        sock.close();
        await until(() => of('dry_run_done').length > 0, 'done');
        expect(of('dry_run_done')[0]!.event).toMatchObject({ exitCode: -1, status: 'error', output: 'The runner went offline during the test.' });
        expect(of('dry_run_output').map((e) => e.event['output'])).toEqual(['The runner went offline during the test.']);
    });

    it('F11: each 8+ line of a multi-line value is masked on its own; a short line is not', async () => {
        await projectEnvFileService.dbUpsert('p1', [{ key: 'MULTI', value: 'first-line-secret\nsecond-line-secret\nshort' }]);
        await script('echo "${variable.MULTI}"');
        const sock = await online();
        await post(user.cookie);
        const start = await started(sock);
        sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: ['first-line-secret', 'x second-line-secret y', 'short'] });
        await until(() => of('dry_run_output').length === 3, 'lines');
        expect(of('dry_run_output').map((e) => e.event['output'])).toEqual(['***', 'x *** y', 'short']);
    });

    it('a Windows runner gets the PowerShell body', async () => {
        const sock = await online({ os: 'win32' });
        expect((await post(user.cookie)).statusCode).toBe(202);
        expect((await started(sock)).payload).toMatchObject({ setup: `Write-Output "${SECRET}"`, redact: [SECRET] });
    });
});

describe('refusals', () => {
    it('no script for the runner OS → 409 with the copy; an unknown secret → 409 unknown_secret', async () => {
        await online({ os: 'win32' });
        await script('echo hi', '');
        const none = await post(user.cookie);
        expect(none.statusCode).toBe(409);
        expect(none.json()).toMatchObject({ error: 'This repo has no PowerShell setup script to test.', details: { code: 'no_setup_script' } });
        resetRunnerGateway();
        await online({}, 'desk');
        await script('   ');
        expect((await post(user.cookie)).json()).toMatchObject({ error: 'This repo has no shell setup script to test.' });
        await script('echo ${variable.NOPE}');
        const unknown = await post(user.cookie);
        expect(unknown.statusCode).toBe(409);
        expect(unknown.json()).toMatchObject({ details: { code: 'unknown_secret' } });
        expect(of('dry_run_started')).toEqual([]);
    });

    it("F7: another project's repo is 404, before any runner is asked", async () => {
        const sock = await online();
        await insertProject('p2', 'OTH');
        await insertProjectRepo('p2', { id: 'r-other' });
        await testDb.updateTable('project_repos').set({ setup_sh_body: 'echo "${variable.SECRET}"' } as never).where('id', '=', 'r-other').execute();
        const res = await post(user.cookie, 'r-other');
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ error: 'Repo not found' });
        expect(sock.of('job.start')).toEqual([]);
    });

    it('a repo list that cannot be read reads as no such repo', async () => {
        const { projectReposService } = await import('../services/project-repos.js');
        const spy = vi.spyOn(projectReposService, 'list').mockRejectedValueOnce(new Error('db down'));
        try {
            expect((await post(user.cookie)).statusCode).toBe(404);
        } finally {
            spy.mockRestore();
        }
    });

    it('F8: a viewer 403 and a run token 403; no runner online 409', async () => {
        const viewer = await createTestUser();
        await addMember('p1', viewer.user.id, 'viewer');
        expect((await post(viewer.cookie)).statusCode).toBe(403);
        await insertAgent();
        const run = await app.inject({ method: 'POST', url: '/api/projects/p1/repos/p1/setup-test', headers: await runAs('agent-coder', 'p1'), payload: {} });
        expect(run.statusCode).toBe(403);
        const offline = await post(user.cookie);
        expect(offline.statusCode).toBe(409);
        expect(offline.json()).toMatchObject({ details: { code: 'no_runner' } });
    });

    it('an unknown body key is refused (SetupTestSchema is strict); runner_id picks the runner', async () => {
        expect((await post(user.cookie, 'p1', 'p1', { extra: 1 })).statusCode).toBe(400);
        const other = await makeRunner('desk', user.id);
        const res = await post(user.cookie, 'p1', 'p1', { runner_id: other.id });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ details: { code: 'runner_offline' } });
    });
});
