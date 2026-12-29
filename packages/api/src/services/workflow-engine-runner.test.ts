// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A workflow run pinned to a runner — checkout, End's git
// (commit leftovers, push, PR) and teardown all go to the runner as jobs;
// here a fake socket answers them.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { connectFake, FakeSocket, makeRunner, makeSharedRunner, SIMULATED_CAPS, until, type JobReply } from '../../tests/_fake-runner.js';
import { sql } from 'kysely';
import { resetRunnerGateway } from './runner-rpc.js';
import { workflowsService } from './workflows.js';
import { projectEnvFileService } from './project-env-file.js';
import { RUNNER_REMOVED_REASON, beginsSettled, cancelWorkflowRun, continueResumedRun, dispatchSettled, resumeWorkflowRun, startWorkflowRun, tickWorkflowDispatch } from './workflow-engine.js';

let userId: string;
let runnerId: string;
let runnerRow: Awaited<ReturnType<typeof makeRunner>>;
let sock: FakeSocket;
let workflowId: string;
let itemId: string;

const op = (s: { job_type: string; payload: unknown }) => `${s.job_type}:${String((s.payload as Record<string, unknown>)['op'] ?? '')}`;
const answers = (over: Record<string, unknown> = {}): JobReply => (start) => {
    const key = op(start);
    if (key in over) {
        const v = over[key];
        if (v instanceof Error) throw v;
        return v;
    }
    if (start.job_type === 'checkout.prepare') return { cwd: '/w/run', paths: { p1: '/w/run' }, freshly_created: true };
    if (key === 'git.op:commitPending') return { message: null };
    if (key === 'git.op:hasChanges') return { changed: true };
    if (key === 'git.op:push') return { pushed: true };
    if (key === 'git.op:openPr') return { url: 'https://github.com/o/r/pull/9' };
    return {};
};

async function run(id: string) {
    return testDb.selectFrom('workflow_runs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    userId = (await createTestUser()).user.id;
    await insertProject('p1', 'ATL', { git_path: '/srv/p1', git_url: 'https://github.com/o/r.git' });
    itemId = await insertItem({ type: 'task', project_id: 'p1', title: 'Runner run', status: 'ready', repo_ids: ['p1'] });
    await testDb.updateTable('items').set({ owner_user_id: userId }).where('id', '=', itemId).execute();
    const wf = await workflowsService.create({ project_id: 'p1', name: 'Ship', push_code: true, raises_pr: true } as never);
    workflowId = wf.id;
    await testDb.updateTable('workflows').set({ status: 'active' }).where('id', '=', workflowId).execute();
    const r = await makeRunner('laptop', userId);
    runnerRow = r;
    runnerId = r.id;
    sock = await connectFake(r);
});
// A runner-pinned run begins in the background, and its park or finish keeps
// writing (issue events, notes, the dispatch kick) after the status a test
// waits for. Left running, those writes land after the next test's truncate has
// restarted the id sequences and collide with its own rows
// (`issue_events_pkey`), parking the next test's run. So every job a test left
// unanswered is failed now and the runs waiting on it are drained before the
// truncate. A begin waiting on a job the test dropped itself (it reset the
// gateway or closed the socket mid-test) never wakes and never writes, so the
// drain stops waiting for it after a few seconds.
afterEach(async () => {
    sock.reply = () => {
        throw new Error('test over');
    };
    for (const j of sock.of('job.start')) sock.receive({ type: 'job.result', job_id: j.job_id, ok: false, error: 'test over' });
    await Promise.race([Promise.all([beginsSettled(), dispatchSettled()]), new Promise((r) => setTimeout(r, 5_000))]);
    resetRunnerGateway();
});
afterAll(async () => {
    await closeTestDb();
});

describe('a runner-pinned workflow run', { timeout: 60_000 }, () => {
    it('checks out on the runner, then End commits, pushes and opens the PR there and links it to the Task', async () => {
        sock.reply = answers();
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to finish', 50_000);
        const done = await run(id);
        expect(done.status).toBe('completed');
        expect(done.runner_id).toBe(runnerId);
        const ops = sock.of('job.start').map(op);
        expect(ops).toEqual(expect.arrayContaining(['checkout.prepare:', 'git.op:commitPending', 'git.op:push', 'git.op:openPr', 'git.op:cleanup']));
        const links = await testDb.selectFrom('item_external_links').select('url').where('item_id', '=', itemId).execute();
        expect(links.map((l) => l.url)).toContain('https://github.com/o/r/pull/9');
    });

    it('on a multi-repo Task, delivers only the repos the run changed', async () => {
        await insertProjectRepo('p1', { id: 'p1-r2', name: 'repo2', git_path: '/srv/r2', git_url: 'https://github.com/o/r2.git' });
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1', 'p1-r2']) } as never).where('id', '=', itemId).execute();
        sock.reply = (start) => {
            const p = start.payload as Record<string, unknown>;
            if (op(start) === 'git.op:hasChanges') return { changed: p['repo_id'] === 'p1' };
            return answers()(start);
        };
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to finish', 50_000);
        const pushes = sock.of('job.start').filter((s) => op(s) === 'git.op:push').map((s) => (s.payload as Record<string, unknown>)['repo_id']);
        expect(pushes).toEqual(['p1']);
    });

    it('a runner-pinned run merges the default branch through git.op exec before it pushes (repo limit above 1)', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', '=', 'p1').execute();
        let head = 'aaa';
        sock.reply = (start) => {
            const p = start.payload as Record<string, unknown>;
            if (op(start) !== 'git.op:exec') return answers()(start);
            const args = p['args'] as string[];
            if (args.includes('MERGE_HEAD')) return { code: 1, stdout_b64: '', stderr: '' };
            if (args[0] === 'diff') return { code: 0, stdout_b64: '', stderr: '' };
            if (args.includes('merge')) head = 'bbb';
            return { code: 0, stdout_b64: Buffer.from(`${head}\n`).toString('base64'), stderr: '' };
        };
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to finish', 50_000);
        expect((await run(id)).status).toBe('completed');
        const git = sock.of('job.start').filter((s) => s.job_type === 'git.op');
        const exec = git.filter((s) => op(s) === 'git.op:exec').map((s) => (s.payload as Record<string, unknown>)['args']);
        expect(exec).toEqual([
            ['diff', '--name-only', '--diff-filter=U'],
            ['rev-parse', '-q', '--verify', 'MERGE_HEAD'],
            ['diff', '--check', 'origin/main'],
            ['rev-parse', 'HEAD'],
            ['fetch', 'origin', 'main'],
            ['var', 'GIT_COMMITTER_IDENT'],
            ['merge', '--no-edit', 'origin/main'],
            ['rev-parse', 'HEAD'],
        ]);
        expect(git.map(op).indexOf('git.op:commitPending')).toBeGreaterThan(git.map(op).indexOf('git.op:exec'));
        expect(git.map(op).indexOf('git.op:push')).toBeGreaterThan(git.map(op).lastIndexOf('git.op:exec'));
        // The finish note is written after the status this test waited for, in the same background begin.
        await beginsSettled();
        const notes = await testDb.selectFrom('notifications').select('message').execute();
        expect(notes.map((n) => n.message).join('\n')).toContain('merged main');
    });

    it('a runner with no git identity gets one for the merge commit only', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', '=', 'p1').execute();
        sock.reply = (start) => {
            if (op(start) !== 'git.op:exec') return answers()(start);
            const args = (start.payload as Record<string, unknown>)['args'] as string[];
            if (args[0] === 'var') return { code: 128, stdout_b64: '', stderr: 'Author identity unknown' };
            if (args.includes('MERGE_HEAD')) return { code: 1, stdout_b64: '', stderr: '' };
            if (args[0] === 'diff') return { code: 0, stdout_b64: '', stderr: '' };
            return { code: 0, stdout_b64: Buffer.from('aaa\n').toString('base64'), stderr: '' };
        };
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to finish', 50_000);
        const merge = sock.of('job.start').map((s) => (s.payload as Record<string, unknown>)['args'] as string[] | undefined).find((a) => a?.includes('merge'));
        expect(merge).toEqual(['-c', 'user.name=Atlas', '-c', 'user.email=atlas@localhost', 'merge', '--no-edit', 'origin/main']);
    });

    it('a runner merge failure parks naming the runner and checkout, with project secrets masked', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', '=', 'p1').execute();
        // Built in parts so the secret scanner does not flag a fake credential.
        const secret = 'hook-' + 'printed-s3cr3t-value';
        await projectEnvFileService.dbUpsert('p1', [{ key: 'DEPLOY_TOKEN', value: secret }]);
        sock.reply = (start) => {
            if (op(start) !== 'git.op:exec') return answers()(start);
            const args = (start.payload as Record<string, unknown>)['args'] as string[];
            if (args.includes('MERGE_HEAD')) return { code: 1, stdout_b64: '', stderr: '' };
            if (args[0] === 'diff') return { code: 0, stdout_b64: '', stderr: '' };
            if (args[0] === 'fetch') return { code: 1, stdout_b64: '', stderr: `hook said ${secret}` };
            return { code: 0, stdout_b64: Buffer.from('aaa\n').toString('base64'), stderr: '' };
        };
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to park', 50_000);
        expect((await run(id)).park_reason).toBe('Could not merge main into ' + (await run(id)).branch + ': hook said ***. Resume the run to retry delivery.');
    });

    it('a half-finished merge on a runner parks before commitPending, naming the runner', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', '=', 'p1').execute();
        sock.reply = (start) => {
            if (op(start) !== 'git.op:exec') return answers()(start);
            return { code: 0, stdout_b64: '', stderr: '' };
        };
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to park', 50_000);
        expect((await run(id)).park_reason).toBe(
            "The merge in the run's checkout (on runner laptop, /w/run) is not finished: a merge is in progress. Resolve and commit it, or run `git merge --abort`. Resume the run to retry delivery.",
        );
        expect(sock.of('job.start').map(op)).not.toContain('git.op:commitPending');
        expect(sock.of('job.start').map(op)).not.toContain('git.op:push');
    });

    it('a git command the runner answers with no exit code or output counts as failed, so the merge parks', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', '=', 'p1').execute();
        sock.reply = answers({ 'git.op:exec': {} });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to park', 50_000);
        const parked = await run(id);
        expect(parked).toMatchObject({ status: 'waiting_for_owner', park_reason: `Could not merge main into ${parked.branch}: unknown error. Resume the run to retry delivery.` });
        expect(sock.of('job.start').map(op)).not.toContain('git.op:push');
    });

    it('a multi-repo runner run reads a bare hasChanges answer as changed and a bare push answer as not pushed', async () => {
        await insertProjectRepo('p1', { id: 'p1-r2', name: 'repo2', git_path: '/srv/r2', git_url: 'https://github.com/o/r2.git' });
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1', 'p1-r2']) } as never).where('id', '=', itemId).execute();
        sock.reply = answers({ 'git.op:hasChanges': {}, 'git.op:push': {} });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to park', 50_000);
        // Neither repo was skipped as unchanged: both were pushed, and the first push that did not land parks the run.
        const pushes = sock.of('job.start').filter((s) => op(s) === 'git.op:push').map((s) => (s.payload as Record<string, unknown>)['repo_id']);
        expect(pushes).toEqual(['p1', 'p1-r2']);
        expect(await run(id)).toMatchObject({ status: 'waiting_for_owner', park_reason: 'repo: Push failed: unknown error. Resume the run to retry delivery.' });
        expect(sock.of('job.start').map(op)).not.toContain('git.op:openPr');
    });

    it('at a repo limit of 1 a runner-pinned run does not merge', async () => {
        sock.reply = answers();
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to finish', 50_000);
        expect(sock.of('job.start').map(op)).not.toContain('git.op:exec');
    });

    it('records a PR the runner could not open', async () => {
        sock.reply = answers({ 'git.op:openPr': { url: null, message: 'gh: not logged in' } });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to settle', 50_000);
        const r = await run(id);
        expect(JSON.stringify(r)).toContain('gh: not logged in');
    });

    it('parks the run when the checkout fails on the runner', async () => {
        sock.reply = answers({ 'checkout.prepare:': new Error('clone failed: auth') });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to park', 50_000);
        const r = await run(id);
        expect(r.status).toBe('waiting_for_owner');
        expect(JSON.stringify(r)).toContain('clone failed: auth');
    });

    it('a parked run whose runner is offline cannot resume', async () => {
        sock.reply = answers({ 'checkout.prepare:': new Error('boom') });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to park', 50_000);
        sock.close();
        await expect(resumeWorkflowRun(id)).rejects.toThrow('Waiting for runner laptop');
    });
});

describe('a Script step on a runner (command.run)', { timeout: 60_000 }, () => {
    const pos = { x: 0, y: 0 };
    beforeEach(async () => {
        await testDb
            .updateTable('workflows')
            .set({
                graph: JSON.stringify({
                    nodes: [
                        { id: 'start', type: 'start', position: pos },
                        { id: 'check', type: 'script', command: 'pnpm test', label: 'Tests', position: pos },
                        { id: 'end', type: 'end', position: pos },
                    ],
                    edges: [
                        { id: 'e1', source: 'start', target: 'check', kind: 'pass' },
                        { id: 'e2', source: 'check', target: 'end', kind: 'pass' },
                    ],
                }),
            })
            .where('id', '=', workflowId)
            .execute();
    });
    const settle = async (reply: unknown) => {
        sock.reply = answers({ 'command.run:': reply });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to settle', 50_000);
        // The run's status is set before its End's notes and the dispatch kick: left
        // running, they land in the next test, against its truncate and its own run.
        await beginsSettled();
        await dispatchSettled();
        const gates = await testDb.selectFrom('run_gate_results').select(['verdict', 'exit_code', 'output_tail', 'log_path']).where('workflow_run_id', '=', id).execute();
        return { run: await run(id), gates };
    };

    it('records a pass with what it said and where the runner kept the log, and finishes', async () => {
        const { run: r, gates } = await settle({ kind: 'pass', output: 'ok', log_path: '/w/run/.atlas/checks/tests.log' });
        expect({ status: r.status, park: r.park_reason }).toEqual({ status: 'completed', park: null });
        expect(gates).toEqual([{ verdict: 'pass', exit_code: null, output_tail: 'ok', log_path: '/w/run/.atlas/checks/tests.log' }]);
    });

    it('records a silent pass with no output', async () => {
        const { gates } = await settle({ kind: 'pass', output: '', log_path: null });
        expect(gates).toEqual([{ verdict: 'pass', exit_code: null, output_tail: null, log_path: null }]);
    });

    it('records a skip as a skip', async () => {
        const { run: r, gates } = await settle({ kind: 'skipped', output: 'tests: skipped - none', log_path: null });
        expect(r.status).toBe('completed');
        expect(gates[0]).toMatchObject({ verdict: 'skipped', output_tail: 'tests: skipped - none' });
    });

    it('parks a red check with nowhere to route, pointing at the runner’s log', async () => {
        const { run: r, gates } = await settle({ kind: 'fail', output: 'red', exit_code: 1, log_path: '/w/run/.atlas/checks/tests.log' });
        expect(r.status).toBe('waiting_for_owner');
        expect(r.park_reason).toBe('red\n\nFull output: /w/run/.atlas/checks/tests.log');
        expect(gates[0]).toMatchObject({ verdict: 'fail', exit_code: 1 });
    });

    it('needs_review with no exit code is recorded without one', async () => {
        const { gates } = await settle({ kind: 'needs_review', output: 'no baseline', log_path: null });
        expect(gates[0]).toMatchObject({ verdict: 'needs_review', exit_code: null });
    });

    it('parks — not fails — when the runner says the check could not run', async () => {
        const { run: r, gates } = await settle({ kind: 'unavailable', reason: 'no shell' });
        expect(r.status).toBe('waiting_for_owner');
        expect(r.park_reason).toContain('could not run (no shell)');
        expect(gates[0]).toMatchObject({ verdict: 'unavailable', output_tail: 'no shell' });
    });

    it('parks when the runner job itself fails', async () => {
        const { run: r, gates } = await settle(new Error('job crashed'));
        expect(r.status).toBe('waiting_for_owner');
        expect(r.park_reason).toBe('The check `pnpm test` could not run: job crashed');
        expect(gates).toEqual([]);
    });

    it('sends the run variables as env and merges the outputs the runner returns, masked', async () => {
        const secret = 'out-' + 'printed-s3cr3t-value';
        await projectEnvFileService.dbUpsert('p1', [{ key: 'DEPLOY_TOKEN', value: secret }]);
        const { run: r } = await settle({ kind: 'pass', output: '', log_path: null, outputs: { x: 'y', leak: `t=${secret}` } });
        expect(r.status).toBe('completed');
        expect(r.vars).toMatchObject({ x: 'y', 'Tests.x': 'y', leak: 't=***', 'Tests.leak': 't=***' });
        const payload = sock.of('job.start').find((s) => s.job_type === 'command.run')?.payload as Record<string, unknown>;
        expect(payload['env']).toEqual({});
    });

    it('a second Script step sees the first one’s outputs as ATLAS_VAR_* env', async () => {
        await testDb
            .updateTable('workflows')
            .set({
                graph: JSON.stringify({
                    nodes: [
                        { id: 'start', type: 'start', position: pos },
                        { id: 'one', type: 'script', command: 'make a', label: 'Build', position: pos },
                        { id: 'two', type: 'script', command: 'make b', label: 'Ship', position: pos },
                        { id: 'end', type: 'end', position: pos },
                    ],
                    edges: [
                        { id: 'e1', source: 'start', target: 'one', kind: 'pass' },
                        { id: 'e2', source: 'one', target: 'two', kind: 'pass' },
                        { id: 'e3', source: 'two', target: 'end', kind: 'pass' },
                    ],
                }),
            })
            .where('id', '=', workflowId)
            .execute();
        sock.reply = answers({ 'command.run:': { kind: 'pass', output: '', log_path: null, outputs: { status: 'green' } } });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to settle', 50_000);
        const envs = sock.of('job.start').filter((s) => s.job_type === 'command.run').map((s) => (s.payload as Record<string, unknown>)['env']);
        expect(envs).toEqual([{}, { ATLAS_VAR_BUILD_STATUS: 'green', ATLAS_VAR_STATUS: 'green' }]);
    });
});

describe('runner steps a stopped run left behind', { timeout: 60_000 }, () => {
    const pos = { x: 0, y: 0 };
    const oneStep = (step: Record<string, unknown>) =>
        JSON.stringify({
            nodes: [{ id: 'start', type: 'start', position: pos }, { id: 'act', label: 'Act', position: pos, ...step }, { id: 'end', type: 'end', position: pos }],
            edges: [
                { id: 'e1', source: 'start', target: 'act', kind: 'pass' },
                { id: 'e2', source: 'act', target: 'end', kind: 'pass' },
            ],
        });
    /** Starts the run, holds `jobType` unanswered, stops the run, then fails that job: nothing must park. */
    const stopThenFail = async (step: Record<string, unknown>, jobType: string) => {
        await testDb.updateTable('workflows').set({ graph: oneStep(step) }).where('id', '=', workflowId).execute();
        sock.reply = (start) => (start.job_type === jobType ? undefined : answers()(start));
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(() => sock.of('job.start').some((j) => j.job_type === jobType), `the ${jobType} job`, 20_000);
        await cancelWorkflowRun(id);
        const job = sock.of('job.start').find((j) => j.job_type === jobType)!;
        sock.receive({ type: 'job.result', job_id: job.job_id, ok: false, error: 'socket closed under it' });
        await beginsSettled();
        const r = await run(id);
        expect({ status: r.status, park_reason: r.park_reason }).toEqual({ status: 'cancelled', park_reason: null });
        expect(await testDb.selectFrom('workflow_run_events').select('kind').where('workflow_run_id', '=', id).where('kind', '=', 'parked').execute()).toEqual([]);
    };

    it('a Script step whose runner job fails after the run was stopped parks nothing', async () => {
        await stopThenFail({ type: 'script', command: 'pnpm test' }, 'command.run');
    });

    it('an HTTP step whose runner job fails after the run was stopped parks nothing', async () => {
        await stopThenFail({ type: 'http', http: { method: 'GET', url: 'https://ci.example/slow' } }, 'step.exec');
    });

    it('a Script step on a multi-repo Task tells the runner which repo each log belongs to', async () => {
        await insertProjectRepo('p1', { id: 'p1-r2', name: 'repo2', git_path: '/srv/r2', git_url: 'https://github.com/o/r2.git' });
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1', 'p1-r2']) } as never).where('id', '=', itemId).execute();
        await testDb.updateTable('workflows').set({ graph: oneStep({ type: 'script', command: 'pnpm test' }) }).where('id', '=', workflowId).execute();
        sock.reply = answers({ 'command.run:': { kind: 'pass', output: 'ok', log_path: null } });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to settle', 50_000);
        const logs = sock.of('job.start').filter((s) => s.job_type === 'command.run').map((s) => (s.payload as Record<string, unknown>)['log']);
        expect(logs).toEqual([
            { step_id: 'act', step_label: 'Act', repo_name: expect.any(String) },
            { step_id: 'act', step_label: 'Act', repo_name: 'repo2' },
        ]);
    });
});

describe('HTTP and Extract steps on a runner (step.exec)', { timeout: 60_000 }, () => {
    const pos = { x: 0, y: 0 };
    const graph = (node: Record<string, unknown>) =>
        JSON.stringify({
            nodes: [{ id: 'start', type: 'start', position: pos }, { id: 'act', label: 'Act', position: pos, ...node }, { id: 'end', type: 'end', position: pos }],
            edges: [
                { id: 'e1', source: 'start', target: 'act', kind: 'pass' },
                { id: 'e2', source: 'act', target: 'end', kind: 'pass' },
            ],
        });
    const go = async (node: Record<string, unknown>, reply: unknown) => {
        await testDb.updateTable('workflows').set({ graph: graph(node) }).where('id', '=', workflowId).execute();
        sock.reply = (start) => {
            if (start.job_type !== 'step.exec') return answers()(start);
            if (reply instanceof Error) throw reply;
            return reply;
        };
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to settle', 50_000);
        const gates = await testDb.selectFrom('run_gate_results').select(['verdict', 'command', 'output_tail']).where('workflow_run_id', '=', id).execute();
        const jobs = sock.of('job.start').filter((s) => s.job_type === 'step.exec');
        return { id, run: await run(id), gates, jobs };
    };

    it('an HTTP step sends its spec, vars and resolved secrets to the runner and merges the answer, secrets masked', async () => {
        const secret = 'api-' + 'k3y-s3cr3t-value';
        await projectEnvFileService.dbUpsert('p1', [{ key: 'API_KEY', value: secret }]);
        const http = { method: 'GET', url: 'https://ci.example/status', headers: { authorization: 'Bearer {{secret:API_KEY}}' } };
        const { id, run: r, gates, jobs } = await go({ type: 'http', http }, { kind: 'pass', vars: { status: '200', body: `echo ${secret}` }, summary: `GET https://ci.example/status returned 200` });
        expect(r.status).toBe('completed');
        expect(r.vars).toMatchObject({ status: '200', 'Act.status': '200', body: 'echo ***' });
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.payload).toMatchObject({ repo_id: '', action: { kind: 'http', spec: http, vars: {}, secrets: { API_KEY: secret } } });
        expect(gates).toEqual([{ verdict: 'pass', command: 'GET https://ci.example/status', output_tail: 'GET https://ci.example/status returned 200' }]);
        const stored = await testDb.selectFrom('runner_jobs').select('payload_redacted').where('workflow_run_id', '=', id).where('type', '=', 'step.exec').execute();
        expect(stored).toHaveLength(1);
        expect(JSON.stringify(stored)).not.toContain(secret);
    });

    it('an HTTP step parks check_unavailable when the runner could not make the request, masked', async () => {
        const secret = 'api-' + 'k3y-s3cr3t-other';
        await projectEnvFileService.dbUpsert('p1', [{ key: 'API_KEY', value: secret }]);
        const { run: r } = await go({ type: 'http', http: { method: 'GET', url: 'https://x/', headers: { 'x-key': '{{secret:API_KEY}}' } } }, { kind: 'unavailable', reason: `refused ${secret}` });
        expect(r.status).toBe('waiting_for_owner');
        expect(r.park_reason).toContain('could not run (refused ***)');
        expect(r.park_reason).not.toContain(secret);
    });

    it('an Extract step reads on the runner, once per repo', async () => {
        const extract = { file: 'package.json', mode: 'json', pattern: 'version', var: 'version' };
        const { run: r, jobs } = await go({ type: 'extract', extract }, { kind: 'pass', vars: { version: '1.2.3' }, summary: 'version = 1.2.3 (from package.json)' });
        expect(r.status).toBe('completed');
        expect(r.vars).toMatchObject({ version: '1.2.3', 'Act.version': '1.2.3' });
        expect(jobs.map((j) => j.payload)).toEqual([expect.objectContaining({ repo_id: 'p1', action: { kind: 'extract', spec: extract } })]);
    });

    it('a failed runner job parks the step, naming the error', async () => {
        const { run: r } = await go({ type: 'extract', extract: { file: 'a.json', mode: 'json', pattern: 'v', var: 'v' } }, new Error('job crashed'));
        expect(r.status).toBe('waiting_for_owner');
        expect(r.park_reason).toContain('job crashed');
    });
});

describe('runner mode: who a run goes to', { timeout: 60_000 }, () => {
    const prev = process.env['ATLAS_EXECUTION'];
    beforeEach(() => {
        process.env['ATLAS_EXECUTION'] = 'runner';
    });
    afterEach(() => {
        process.env['ATLAS_EXECUTION'] = prev;
    });

    it('a Task run goes to its owner’s online runner', async () => {
        sock.reply = answers();
        const id = await startWorkflowRun(workflowId, itemId);
        expect((await run(id)).runner_id).toBe(runnerId);
        await until(async () => (await run(id)).status !== 'running', 'run to finish', 50_000);
    });

    it('refuses, naming the owner, when their runner is offline; and says so plainly with nobody to name', async () => {
        sock.close();
        await testDb.updateTable('users').set({ display_name: 'Pat' }).where('id', '=', userId).execute();
        await expect(startWorkflowRun(workflowId, itemId)).rejects.toMatchObject({
            code: 'conflict',
            message: 'No runner online for Pat. Start `atlas-runner run` on their machine.',
        });
        await testDb.updateTable('items').set({ owner_user_id: null }).where('id', '=', itemId).execute();
        await expect(startWorkflowRun(workflowId, itemId)).rejects.toMatchObject({
            code: 'conflict',
            message: 'No runner online. Start `atlas-runner run` on your machine.',
        });
    });

    it('dispatch starts a queued Task on its owner’s runner and leaves one with no owner (so no runner) queued', async () => {
        sock.reply = answers();
        const waiting = await insertItem({ type: 'task', project_id: 'p1', title: 'No runner', status: 'ready', repo_ids: ['p1'] });
        await insertProjectRepo('p1', { id: 'p1-r2', name: 'repo2', git_path: '/srv/r2', git_url: 'https://github.com/o/r2.git' });
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1-r2']), owner_user_id: null } as never).where('id', '=', waiting).execute();
        await testDb.updateTable('items').set({ workflow_id: workflowId }).where('id', 'in', [itemId, waiting]).execute();
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', max_parallel_runs: 2 }).where('id', '=', workflowId).execute();

        expect(await tickWorkflowDispatch()).toBe(1);
        const runs = await testDb.selectFrom('workflow_runs').select(['item_id', 'runner_id']).execute();
        expect(runs).toEqual([{ item_id: itemId, runner_id: runnerId }]);
    });

    it('queued Task of an owner with no runner starts on a shared runner once the project allows it', async () => {
        sock.close();
        const shared = await makeSharedRunner();
        const sharedSock = new FakeSocket();
        sharedSock.reply = answers();
        await connectFake(shared, {}, sharedSock);
        await testDb.updateTable('items').set({ workflow_id: workflowId }).where('id', '=', itemId).execute();
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', workflowId).execute();
        expect(await tickWorkflowDispatch()).toBe(0);

        await testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute();
        expect(await tickWorkflowDispatch()).toBe(1);
        const [started] = await testDb.selectFrom('workflow_runs').select(['id', 'runner_id', 'started_by_user_id']).where('item_id', '=', itemId).execute();
        expect(started).toMatchObject({ runner_id: shared.id, started_by_user_id: userId });
        await until(async () => (await run(started!.id)).status !== 'running', 'run to finish', 50_000); // reason: one run found above
    });

    it('manual start names the real reason', async () => {
        sock.close();
        const shared = await makeSharedRunner('build-01', ['linux']);
        await connectFake(shared);
        await testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute();
        await testDb.updateTable('workflows').set({ runner_labels: ['gpu'] }).where('id', '=', workflowId).execute();
        await expect(startWorkflowRun(workflowId, itemId)).rejects.toMatchObject({
            code: 'conflict',
            message: 'No runner can take this now: no runner labelled gpu.',
        });
    });

    it('a manual project-level run never lands on a shared runner', async () => {
        sock.close();
        await connectFake(await makeSharedRunner());
        await testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute();
        await testDb.updateTable('users').set({ display_name: 'Pat' }).where('id', '=', userId).execute();
        await testDb.updateTable('workflows').set({ input_kind: 'none', use_worktree: false } as never).where('id', '=', workflowId).execute();
        await expect(startWorkflowRun(workflowId, null, undefined, { startedByUserId: userId })).rejects.toMatchObject({
            code: 'conflict',
            message: 'No runner online for Pat. Start `atlas-runner run` on their machine.',
        });
        expect(await testDb.selectFrom('workflow_runs').select('id').execute()).toEqual([]);
    });

    it('a runner saying hello starts the Task that queued while it was away, without waiting for the tick', async () => {
        sock.close();
        await testDb.updateTable('items').set({ workflow_id: workflowId }).where('id', '=', itemId).execute();
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', workflowId).execute();
        expect(await tickWorkflowDispatch()).toBe(0);

        const back = new FakeSocket();
        back.reply = answers();
        sock = await connectFake(runnerRow, {}, back);
        await until(async () => (await testDb.selectFrom('workflow_runs').select('id').where('item_id', '=', itemId).execute()).length > 0, 'the kick to start the Task', 20_000);
        const [started] = await testDb.selectFrom('workflow_runs').select(['id', 'runner_id']).where('item_id', '=', itemId).execute();
        expect(started?.runner_id).toBe(runnerId);
        await until(async () => (await run(started!.id)).status !== 'running', 'run to finish', 50_000); // reason: one run found above
    });

    it('a run whose runner was deleted parks instead of running its steps on the server', async () => {
        sock.reply = answers({ 'checkout.prepare:': new Error('boom') });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to park', 50_000);
        sock.close();
        await testDb.deleteFrom('runners').where('id', '=', runnerId).execute();
        expect((await run(id)).runner_id).toBeNull();

        await expect(resumeWorkflowRun(id)).rejects.toMatchObject({ code: 'conflict', message: RUNNER_REMOVED_REASON });
        // A reply on the item flips it to running before anything checks the runner.
        await testDb.updateTable('workflow_runs').set({ status: 'running' }).where('id', '=', id).execute();
        await continueResumedRun(id);
        const r = await run(id);
        expect(r.status).toBe('waiting_for_owner');
        expect(r.park_reason).toBe(RUNNER_REMOVED_REASON);
        // Stop still works: there is nothing on the server to deliver.
        await cancelWorkflowRun(id);
        expect((await run(id)).status).toBe('cancelled');
    });

    it('a due project-level schedule starts on its user’s runner, and waits while that runner is offline', async () => {
        sock.reply = answers();
        const due = new Date(Date.now() - 60_000).toISOString();
        await testDb
            .updateTable('workflows')
            .set({ trigger: 'schedule', input_kind: 'none', use_worktree: false, cron_expr: '0 9 * * *', next_run_at: due, run_as_user_id: userId } as never)
            .where('id', '=', workflowId)
            .execute();
        expect(await tickWorkflowDispatch()).toBe(1);
        const [started] = await testDb.selectFrom('workflow_runs').select(['id', 'runner_id']).execute();
        expect(started?.runner_id).toBe(runnerId);
        await until(async () => (await run(started!.id)).status !== 'running', 'run to finish', 50_000); // reason: one run started above

        sock.close();
        await testDb.updateTable('workflows').set({ next_run_at: due }).where('id', '=', workflowId).execute();
        expect(await tickWorkflowDispatch()).toBe(0);
    });

    it('a resumed run whose runner went away parks again, waiting for it', async () => {
        sock.reply = answers({ 'checkout.prepare:': new Error('boom') });
        const id = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(id)).status !== 'running', 'run to park', 50_000);
        sock.close();
        // A reply on the item flips it to running before anything checks the runner.
        await testDb.updateTable('workflow_runs').set({ status: 'running' }).where('id', '=', id).execute();
        await continueResumedRun(id);
        const r = await run(id);
        expect(r.status).toBe('waiting_for_owner');
        expect(r.park_reason).toBe('Waiting for runner laptop: the run continues when it is back.');
    });

    it('a run its runner left behind continues when the runner reconnects; a run parked for anything else stays', async () => {
        sock.reply = answers({ 'checkout.prepare:': new Error('boom') });
        // Another repo: one Task per repo (ADR 0029) would refuse a second start in p1.
        await insertProjectRepo('p1', { id: 'p1-r2', name: 'repo2', git_path: '/srv/r2', git_url: 'https://github.com/o/r2.git' });
        const otherItem = await insertItem({ type: 'task', project_id: 'p1', title: 'Other', status: 'ready', repo_ids: ['p1-r2'] });
        const away = await startWorkflowRun(workflowId, itemId, undefined, { runnerId, startedByUserId: userId });
        const stays = await startWorkflowRun(workflowId, otherItem, undefined, { runnerId, startedByUserId: userId });
        await until(async () => (await run(away)).status !== 'running' && (await run(stays)).status !== 'running', 'runs to park', 50_000);
        sock.close();
        await testDb.updateTable('workflow_runs').set({ status: 'running' }).where('id', '=', away).execute();
        await continueResumedRun(away);
        expect((await run(away)).status).toBe('waiting_for_owner');

        const back = new FakeSocket();
        back.reply = answers();
        sock = await connectFake(runnerRow, {}, back);
        await until(async () => (await run(away)).status !== 'waiting_for_owner', 'the run to continue', 50_000);
        const events = await testDb.selectFrom('workflow_run_events').select('kind').where('workflow_run_id', '=', away).orderBy('created_at').execute();
        expect(events.map((e) => e.kind)).toContain('resumed');
        const comments = await testDb.selectFrom('comments').select('body').where('item_id', '=', itemId).execute();
        expect(comments.map((c) => c.body)).toContain('Runner **laptop** is back: continuing the workflow.');
        expect((await run(stays)).status).toBe('waiting_for_owner');
    });
});

describe('runner mode: For-each children and runner slots (fix I3)', { timeout: 60_000 }, () => {
    const prev = process.env['ATLAS_EXECUTION'];
    const pos = { x: 0, y: 0 };
    afterEach(() => {
        process.env['ATLAS_EXECUTION'] = prev;
    });
    beforeEach(async () => {
        process.env['ATLAS_EXECUTION'] = 'runner';
        await insertProjectRepo('p1', { id: 'p1-r2', name: 'repo2', git_path: '/srv/r2', git_url: 'https://github.com/o/r2.git' });
        // Each child: Start → Script (a runner job left unanswered, so it keeps running) → End.
        await testDb
            .insertInto('workflows')
            .values({
                id: 'wf-child',
                project_id: 'p1',
                name: 'Per repo',
                input_kind: 'repo',
                push_code: false,
                raises_pr: false,
                graph: JSON.stringify({
                    nodes: [
                        { id: 'start', type: 'start', position: pos },
                        { id: 'check', type: 'script', command: 'pnpm test', label: 'Tests', position: pos },
                        { id: 'end', type: 'end', position: pos },
                    ],
                    edges: [
                        { id: 'a', source: 'start', target: 'check', kind: 'pass' },
                        { id: 'b', source: 'check', target: 'end', kind: 'pass' },
                    ],
                }),
            } as never)
            .execute();
        await testDb
            .insertInto('workflows')
            .values({
                id: 'wf-loop',
                project_id: 'p1',
                name: 'All repos',
                input_kind: 'none',
                use_worktree: false,
                graph: JSON.stringify({
                    nodes: [
                        { id: 'start', type: 'start', position: pos },
                        { id: 'loop', type: 'foreach', sub_workflow_id: 'wf-child', max_parallel: 5, position: pos },
                        { id: 'end', type: 'end', position: pos },
                    ],
                    edges: [
                        { id: 'a', source: 'start', target: 'loop', kind: 'pass' },
                        { id: 'b', source: 'loop', target: 'end', kind: 'pass' },
                    ],
                }),
            } as never)
            .execute();
    });
    const kids = (parentId: string) =>
        testDb.selectFrom('workflow_runs').select(['id', 'repo_id', 'runner_id', 'status']).where('parent_workflow_run_id', '=', parentId).orderBy('started_at').execute();
    const scriptJobs = (s: FakeSocket) => s.of('job.start').filter((j) => j.job_type === 'command.run');

    it('a one-slot runner takes one child; the other repo waits until it finishes', async () => {
        await testDb.updateTable('runners').set({ max_parallel_jobs: 1 }).where('id', '=', runnerId).execute();
        sock.reply = answers({ 'command.run:': undefined });
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: userId });
        await until(async () => scriptJobs(sock).length === 1, 'the first child to reach its Script step');
        expect((await kids(parentId)).map((k) => [k.repo_id, k.runner_id])).toEqual([['p1', runnerId]]);
        expect((await run(parentId)).status).toBe('running');

        // The first child's Script passes: it finishes, and r2 starts in the freed slot.
        const [job] = scriptJobs(sock);
        sock.receive({ type: 'job.result', job_id: job!.job_id, ok: true, result: { kind: 'pass', output: '', log_path: null } });
        await until(async () => (await kids(parentId)).length === 2, 'the second child to start');
        expect((await kids(parentId)).map((k) => [k.repo_id, k.status])).toEqual([['p1', 'completed'], ['p1-r2', 'running']]);
    });

    it('a repo waiting for a busy runner shows why on the step, and the reason clears once it starts', async () => {
        await testDb.updateTable('runners').set({ max_parallel_jobs: 1 }).where('id', '=', runnerId).execute();
        sock.reply = answers({ 'command.run:': undefined });
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: userId });
        await until(async () => scriptJobs(sock).length === 1, 'the first child to reach its Script step');
        const detail = await workflowsService.getRun(parentId);
        expect(detail?.foreach[0]).toMatchObject({ pending: 1, waiting_reason: 'No runner can take this now: all runners busy (max_parallel_jobs).' });
        expect((await run(parentId)).status).toBe('running');

        const [job] = scriptJobs(sock);
        sock.receive({ type: 'job.result', job_id: job!.job_id, ok: true, result: { kind: 'pass', output: '', log_path: null } });
        await until(async () => (await kids(parentId)).length === 2, 'the second child to start');
        expect((await workflowsService.getRun(parentId))?.foreach[0]?.waiting_reason).toBeUndefined();
    });

    it('parks the parent foreach_failed, naming the reason, when every pending repo is blocked by setup; a resume retries', async () => {
        await testDb.updateTable('workflows').set({ runner_labels: ['gpu'] }).where('id', '=', 'wf-child').execute();
        sock.reply = answers({ 'command.run:': undefined });
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: userId });
        await until(async () => (await run(parentId)).status !== 'running', 'the parent to park');
        const parked = await run(parentId);
        expect(parked).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'loop' });
        expect(parked.park_reason).toBe('2 repos cannot start: no runner labelled gpu');
        // The park's event is written after the status flips.
        const parkedEvent = () => testDb.selectFrom('workflow_run_events').select('park_kind').where('workflow_run_id', '=', parentId).where('kind', '=', 'parked').executeTakeFirst();
        await until(async () => (await parkedEvent()) !== undefined, 'the parked event');
        expect((await parkedEvent())?.park_kind).toBe('foreach_failed');
        expect((await workflowsService.getRun(parentId))?.foreach[0]).toMatchObject({ pending: 2, waiting_reason: 'No runner can take this now: no runner labelled gpu.' });
        expect(await kids(parentId)).toEqual([]);

        // The Owner fixes the setup and resumes: the repos start.
        await testDb.updateTable('workflows').set({ runner_labels: [] }).where('id', '=', 'wf-child').execute();
        await resumeWorkflowRun(parentId);
        await until(async () => (await kids(parentId)).length === 2, 'both children to start');
        expect((await kids(parentId)).map((k) => k.repo_id)).toEqual(['p1', 'p1-r2']);
        expect((await run(parentId)).status).toBe('running');
    });

    describe('per-repo setup reasons (I1)', () => {
        const realCaps = { capabilities: { ...SIMULATED_CAPS, simulated: false, gh: true, glab: true } };
        beforeEach(async () => {
            // A PR-raising child needs the repo host's CLI logged in on the runner.
            await testDb.updateTable('workflows').set({ push_code: true, raises_pr: true }).where('id', '=', 'wf-child').execute();
            // The parent itself delivers nothing, so it needs no login.
            await testDb.updateTable('workflows').set({ push_code: false, raises_pr: false }).where('id', '=', 'wf-loop').execute();
            await testDb.updateTable('runners').set({ max_parallel_jobs: 5 }).where('id', '=', runnerId).execute();
        });

        it('a repo blocked by a login does not hold up the repos after it', async () => {
            // p1 is on GitHub (gh not logged in); r2 is on a push-only host that needs no CLI.
            await testDb.updateTable('project_repos').set({ git_url: 'https://git.example.com/o/r2.git' }).where('id', '=', 'p1-r2').execute();
            await testDb.updateTable('workflows').set({ graph: sql`jsonb_set(graph, '{nodes,1,max_parallel}', '1')` } as never).where('id', '=', 'wf-loop').execute();
            resetRunnerGateway();
            sock = await connectFake(runnerRow, realCaps);
            sock.reply = answers({ 'command.run:': undefined });
            const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: userId });
            await until(async () => (await kids(parentId)).length === 1, 'the unblocked repo to start');
            expect((await kids(parentId)).map((k) => k.repo_id)).toEqual(['p1-r2']);
            expect((await run(parentId)).status).toBe('running');
            // The pass writes its wait after it inserts the child it started.
            await until(async () => Boolean((await workflowsService.getRun(parentId))?.foreach[0]?.waiting_reason), 'the wait to be recorded');
            expect((await workflowsService.getRun(parentId))?.foreach[0]).toMatchObject({ pending: 1, running: 1, waiting_reason: 'No runner can take this now: GitHub CLI not logged in.' });
        });

        it('parks with the repos actually blocked, grouped by reason, when none can start', async () => {
            await insertProjectRepo('p1', { id: 'p1-r3', name: 'repo3', git_path: '/srv/r3', git_url: 'https://github.com/o/r3.git' });
            await insertProjectRepo('p1', { id: 'p1-r4', name: 'repo4', git_path: '/srv/r4', git_url: 'https://gitlab.com/o/r4.git' });
            resetRunnerGateway();
            sock = await connectFake(runnerRow, realCaps);
            sock.reply = answers({ 'command.run:': undefined });
            const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: userId });
            await until(async () => (await run(parentId)).status !== 'running', 'the parent to park');
            expect(await run(parentId)).toMatchObject({
                status: 'waiting_for_owner',
                park_reason: '3 repos cannot start: GitHub CLI not logged in; 1: GitLab CLI not logged in',
            });
            expect(await kids(parentId)).toEqual([]);
        });

        it('runs the runner-fit queries once per kind of repo in a pass, not once per repo', async () => {
            for (let i = 3; i <= 8; i++) {
                await insertProjectRepo('p1', { id: `p1-r${i}`, name: `repo${i}`, git_path: `/srv/r${i}`, git_url: `https://github.com/o/r${i}.git` });
            }
            await insertProjectRepo('p1', { id: 'p1-gl', name: 'gl', git_path: '/srv/gl', git_url: 'https://gitlab.com/o/gl.git' });
            resetRunnerGateway();
            sock = await connectFake(runnerRow, realCaps);
            sock.reply = answers({ 'command.run:': undefined });
            // `runnerFit` is the one query that reads a runner's max_parallel_jobs.
            const fits: string[] = [];
            const query = pg.Client.prototype.query;
            const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
                const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
                if (text?.includes('"r"."max_parallel_jobs"')) fits.push(text);
                return (query as (...a: unknown[]) => unknown).apply(this, args);
            } as never);
            try {
                const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: userId });
                await until(async () => (await run(parentId)).status !== 'running', 'the parent to park');
                expect(await run(parentId)).toMatchObject({ park_reason: '8 repos cannot start: GitHub CLI not logged in; 1: GitLab CLI not logged in' });
            } finally {
                spy.mockRestore();
            }
            // One for the parent's own start, then one per login the 9 repos need (gh, glab).
            expect(fits).toHaveLength(3);
        });
    });

    it('children spread across the runners by live runs', async () => {
        await testDb.updateTable('runners').set({ max_parallel_jobs: 5 }).where('id', '=', runnerId).execute();
        const second = await makeRunner('desktop', userId);
        await testDb.updateTable('runners').set({ max_parallel_jobs: 5 }).where('id', '=', second.id).execute();
        const sock2 = new FakeSocket();
        sock.reply = answers({ 'command.run:': undefined });
        sock2.reply = answers({ 'command.run:': undefined });
        await connectFake(second, {}, sock2);
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: userId });
        // A runner-pinned run begins in the background.
        await until(async () => scriptJobs(sock).length + scriptJobs(sock2).length === 2, 'both children to reach their Script step');
        const children = await kids(parentId);
        expect(children.map((k) => k.repo_id)).toEqual(['p1', 'p1-r2']);
        expect(new Set(children.map((k) => k.runner_id))).toEqual(new Set([runnerId, second.id]));
    });
});
