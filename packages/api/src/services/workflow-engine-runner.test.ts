// Spec §7.5: a workflow run pinned to a runner — checkout, End's git
// (commit leftovers, push, PR) and teardown all go to the runner as jobs;
// here a fake socket answers them.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { connectFake, makeRunner, until, type FakeSocket, type JobReply } from '../../tests/_fake-runner.js';
import { resetRunnerGateway } from './runner-rpc.js';
import { workflowsService } from './workflows.js';
import { resumeWorkflowRun, startWorkflowRun } from './workflow-engine.js';

let userId: string;
let runnerId: string;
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
    runnerId = r.id;
    sock = await connectFake(r);
});
afterEach(() => resetRunnerGateway());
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
