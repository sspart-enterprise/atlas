// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The route table's resolvers and checks, called directly with stand-in
// requests: the edges a real route cannot reach (a missing param, a target
// that vanished) and the subject variants (run tokens, org admins, owners).
// `routes/auth-matrix.test.ts` covers the table end to end over HTTP.
import type { Req } from '../http/app.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { ROUTE_RULES, type IProjectRule } from './authz-routes.js';
import type { ISubject } from './authz.js';
import type { IRunClaims } from './principal.js';

type Custom = { custom: (req: Req, s: ISubject) => Promise<void> };

const project = (key: string) => ROUTE_RULES[key] as IProjectRule;
const custom = (key: string) => ROUTE_RULES[key] as Custom;
const rq = (r: { params?: unknown; body?: unknown; query?: unknown }) => r as unknown as Req;
const user = (userId: string, orgAdmin = false): ISubject => ({ userId, orgAdmin, run: null });
const run = (over: Partial<IRunClaims> = {}, userId: string | null = null, orgAdmin = false): ISubject => ({
    userId,
    orgAdmin,
    run: { run_id: 'r', agent_id: 'agent-coder', user_id: userId, project_id: 'p1', exp: 0, ...over },
});
const check = (key: string) => project(key).check!;

let alice: string;
let bob: string;

beforeEach(async () => {
    await truncateAll();
    alice = (await createTestUser()).user.id;
    bob = (await createTestUser()).user.id;
    await insertProject('p1');
});
afterAll(async () => {
    await closeTestDb();
});

describe('resolvers', () => {
    it('tolerate a request with no params, query or object body', async () => {
        await expect(project('GET /api/workflows/:id/runs').project(rq({}))).resolves.toBeUndefined();
        await expect(project('GET /api/workflow-runs/:id').project(rq({}))).resolves.toBeUndefined();
        await expect(project('GET /api/run/:id').project(rq({}))).resolves.toBeUndefined();
        await expect(project('GET /api/jira-attachments/:id').project(rq({}))).resolves.toBeUndefined();
        await expect(project('GET /api/counts/project/:id').project(rq({}))).resolves.toBeUndefined();
        await expect(project('GET /api/analytics/task/:taskId').project(rq({ params: {} }))).resolves.toBeUndefined();
        // A string body is not an object: no project named, an org-level ad-hoc run.
        await expect(project('POST /api/run').project(rq({ body: 'x' }))).resolves.toBeNull();
        await expect(project('PATCH /api/comments/:id').project(rq({ params: { id: 'abc' } }))).resolves.toBeUndefined();
        await expect(project('DELETE /api/issues/links/:linkId').project(rq({ params: { linkId: 'x' } }))).resolves.toBeUndefined();
        await expect(project('DELETE /api/issues/external-links/:linkId').project(rq({ params: { linkId: 'x' } }))).resolves.toBeUndefined();
    });

    it('a workflow run resolves to its own project, else its workflow’s', async () => {
        await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'W', graph: '{}' } as never).execute();
        await testDb.insertInto('workflow_runs').values({ id: 'wr', workflow_id: 'wf', project_id: null, status: 'completed', graph_snapshot: '{}' } as never).execute();
        await expect(project('GET /api/workflow-runs/:id').project(rq({ params: { id: 'wr' } }))).resolves.toBe('p1');
        await expect(project('GET /api/workflow-runs/:id').project(rq({ params: { id: 'nope' } }))).resolves.toBeUndefined();
    });

    it('a Jira attachment resolves through its item; one with no item is org-level', async () => {
        const item = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.insertInto('jira_attachments').values({ id: 'ja1', jira_key: 'Z-1', item_id: item, filename: 'a' } as never).execute();
        await testDb.insertInto('jira_attachments').values({ id: 'ja2', jira_key: 'Z-2', item_id: null, filename: 'b' } as never).execute();
        const r = project('GET /api/jira-attachments/:id');
        await expect(r.project(rq({ params: { id: 'ja1' } }))).resolves.toBe('p1');
        await expect(r.project(rq({ params: { id: 'ja2' } }))).resolves.toBeNull();
        await expect(r.project(rq({ params: { id: 'ja3' } }))).resolves.toBeUndefined();
    });

    it('POST /api/run resolves the named project, then the item’s', async () => {
        const item = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        const r = project('POST /api/run');
        await expect(r.project(rq({ body: { project_id: 'p1' } }))).resolves.toBe('p1');
        await expect(r.project(rq({ body: { issue_id: item } }))).resolves.toBe('p1');
        await expect(r.project(rq({ body: { issue_id: 'missing' } }))).resolves.toBeUndefined();
    });
});

describe('own-Task checks', () => {
    it('let project admins and the Task owner through and stop other members', async () => {
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: alice }).where('id', '=', task).execute();
        const sub = await insertItem({ type: 'sub_task' as never, project_id: 'p1', title: 'S', parent_id: task } as never);
        const c = check('POST /api/run');
        const asReq = (issue_id?: string) => rq({ body: issue_id ? { issue_id } : {} });
        await expect(c(asReq(task), 'admin', user(bob))).resolves.toBeUndefined();
        await expect(c(asReq(), 'member', user(bob))).resolves.toBeUndefined();
        await expect(c(asReq(task), 'member', user(alice))).resolves.toBeUndefined();
        // A sub-task inherits its Task's owner.
        await expect(c(asReq(sub), 'member', user(bob))).rejects.toMatchObject({ status: 403 });
        await expect(c(asReq(task), 'member', user(bob))).rejects.toMatchObject({ status: 403 });
        // A run nobody started acts inside its project.
        await expect(c(asReq(task), 'member', run())).resolves.toBeUndefined();
        // A vanished item, or an unowned one, has no owner to protect.
        await expect(c(asReq('missing'), 'member', user(bob))).resolves.toBeUndefined();
        const unowned = await insertItem({ type: 'task', project_id: 'p1', title: 'U' });
        await expect(c(asReq(unowned), 'member', user(bob))).resolves.toBeUndefined();
    });

    it('the workflow-run stop check finds the run’s item; a missing id or run passes to the handler', async () => {
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: alice }).where('id', '=', task).execute();
        await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'W', graph: '{}' } as never).execute();
        await testDb.insertInto('workflow_runs').values({ id: 'wr', workflow_id: 'wf', project_id: 'p1', item_id: task, status: 'running', graph_snapshot: '{}' } as never).execute();
        const c = check('POST /api/workflow-runs/:id/stop');
        await expect(c(rq({ params: { id: 'wr' } }), 'member', user(bob))).rejects.toMatchObject({ status: 403 });
        await expect(c(rq({ params: {} }), 'member', user(bob))).resolves.toBeUndefined();
        await expect(c(rq({ params: { id: 'gone' } }), 'member', user(bob))).resolves.toBeUndefined();
        await expect(check('POST /api/workflows/:id/runs')(rq({ body: { item_id: task } }), 'member', user(bob))).rejects.toMatchObject({ status: 403 });
    });

    it('status override applies the own-Task rule only with ?override', async () => {
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: alice }).where('id', '=', task).execute();
        const c = check('PATCH /api/tasks/:id/status');
        await expect(c(rq({ params: { id: task }, query: {} }), 'member', user(bob))).resolves.toBeUndefined();
        await expect(c(rq({ params: { id: task } }), 'member', user(bob))).resolves.toBeUndefined();
        await expect(c(rq({ params: { id: task }, query: { override: 'true' } }), 'member', user(bob))).rejects.toMatchObject({ status: 403 });
        await expect(c(rq({ params: { id: task }, query: { override: '1' } }), 'member', user(alice))).resolves.toBeUndefined();
    });
});

describe('comment authorship', () => {
    async function comment(over: Record<string, unknown>): Promise<string> {
        const item = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        const r = await testDb.insertInto('comments').values({ item_id: item, body: 'b', author: 'owner', ...over } as never).returning('id').executeTakeFirstOrThrow();
        return String(r.id);
    }
    const c = () => check('PATCH /api/comments/:id');

    it('the author edits their own; another member cannot; an admin can; a missing comment is the handler’s 404', async () => {
        const id = await comment({ author_user_id: alice });
        await expect(c()(rq({ params: { id } }), 'member', user(alice))).resolves.toBeUndefined();
        await expect(c()(rq({ params: { id } }), 'member', user(bob))).rejects.toMatchObject({ status: 403 });
        await expect(c()(rq({ params: { id } }), 'admin', user(bob))).resolves.toBeUndefined();
        await expect(c()(rq({ params: { id: '999999' } }), 'member', user(bob))).resolves.toBeUndefined();
        // The author's run token is not the author.
        await expect(c()(rq({ params: { id } }), 'member', run({}, alice))).rejects.toMatchObject({ status: 403 });
    });

    it('an agent edits its own comment through its run, not another agent’s', async () => {
        await insertAgent();
        await insertAgent({ id: 'agent-other', name: 'Other' });
        const id = await comment({ author: 'agent', agent_id: 'agent-coder' });
        await expect(c()(rq({ params: { id } }), 'member', run())).resolves.toBeUndefined();
        await expect(c()(rq({ params: { id } }), 'member', run({ agent_id: 'agent-other' }))).rejects.toMatchObject({ status: 403 });
        await expect(c()(rq({ params: { id } }), 'member', user(alice))).rejects.toMatchObject({ status: 403 });
    });
});

describe('personal targets', () => {
    it('a terminal session is its owner’s alone, never a run’s', async () => {
        await testDb.insertInto('cli_sessions').values({ id: 'cs', project_id: 'p1', title: 't', status: 'paused', model: 'm', cli: 'claude', user_id: alice }).execute();
        const c = custom('GET /api/cli/sessions/:id').custom;
        await expect(c(rq({ params: { id: 'cs' } }), user(alice))).resolves.toBeUndefined();
        await expect(c(rq({ params: { id: 'cs' } }), user(bob, true))).rejects.toMatchObject({ status: 404 });
        await expect(c(rq({ params: { id: 'cs' } }), run({}, alice))).rejects.toMatchObject({ status: 404 });
        await expect(c(rq({ params: { id: 'gone' } }), user(bob))).resolves.toBeUndefined();
        await expect(c(rq({ params: {} }), user(bob))).resolves.toBeUndefined();
    });

    it('a runner is revoked by its user or an org admin; its folders are its user’s only', async () => {
        await testDb.insertInto('runners').values({ id: 'rn', user_id: alice, name: 'laptop', token_hash: 'h' }).execute();
        const revoke = custom('DELETE /api/runners/:id').custom;
        const fs = custom('GET /api/runners/:id/fs').custom;
        const p = rq({ params: { id: 'rn' } });
        await expect(revoke(p, user(alice))).resolves.toBeUndefined();
        await expect(revoke(p, user(bob, true))).resolves.toBeUndefined();
        await expect(revoke(p, user(bob))).rejects.toMatchObject({ status: 404 });
        await expect(revoke(p, run({}, alice))).rejects.toMatchObject({ status: 403 });
        await expect(revoke(rq({ params: { id: 'nope' } }), user(alice))).rejects.toMatchObject({ status: 404 });
        await expect(revoke(rq({ params: {} }), user(alice))).resolves.toBeUndefined();

        await expect(fs(p, user(alice))).resolves.toBeUndefined();
        await expect(fs(p, user(bob, true))).rejects.toMatchObject({ status: 404 });
        await expect(fs(p, run({}, alice))).rejects.toMatchObject({ status: 404 });
        await expect(fs(rq({ params: {} }), user(alice))).rejects.toMatchObject({ status: 404 });
    });

    it('agent memory: org admins write it, and an agent its own from its run', async () => {
        const c = custom('PUT /api/agents/:id/memory').custom;
        const p = rq({ params: { id: 'agent-coder' } });
        await expect(c(p, user(alice, true))).resolves.toBeUndefined();
        await expect(c(p, run())).resolves.toBeUndefined();
        // An org admin's agent run must not plant lessons in another agent's prompt; their Assistant turn may.
        await expect(c(p, run({ agent_id: 'agent-x' }, alice, true))).rejects.toMatchObject({ status: 403 });
        await expect(c(p, run({ agent_id: '', via: 'assistant' }, alice, true))).resolves.toBeUndefined();
        await expect(c(p, run({ agent_id: 'agent-x' }))).rejects.toMatchObject({ status: 403 });
        await expect(c(p, user(bob))).rejects.toMatchObject({ status: 403 });
    });
});

describe('agent run writes', () => {
    beforeEach(async () => {
        await insertAgent();
    });

    it('a project-less run: its starter or an org admin', async () => {
        await testDb.insertInto('agent_runs').values({ id: 'ar', agent_id: 'agent-coder', project_id: null, status: 'completed', triggered_by_user_id: alice } as never).execute();
        const c = custom('DELETE /api/run/:id').custom;
        const p = rq({ params: { id: 'ar' } });
        await expect(c(p, user(alice))).resolves.toBeUndefined();
        await expect(c(p, user(bob, true))).resolves.toBeUndefined();
        await expect(c(p, user(bob))).rejects.toMatchObject({ status: 403 });
        await expect(c(p, run())).rejects.toMatchObject({ status: 403 });
        await expect(c(p, run({}, bob, true))).rejects.toMatchObject({ status: 403 });
        await expect(c(rq({ params: { id: 'gone' } }), user(bob))).resolves.toBeUndefined();
        await expect(c(rq({ params: {} }), user(bob))).resolves.toBeUndefined();
    });

    it('a project run needs the project role; stop also applies the own-Task rule', async () => {
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: alice }).where('id', '=', task).execute();
        await testDb.insertInto('project_members').values([
            { project_id: 'p1', user_id: alice, role: 'member' },
            { project_id: 'p1', user_id: bob, role: 'member' },
        ]).execute();
        await testDb.insertInto('agent_runs').values({ id: 'ar', agent_id: 'agent-coder', project_id: 'p1', item_id: task, status: 'in_progress' } as never).execute();
        const asUser = (id: string) => rq({ params: { id: 'ar' }, principal: { kind: 'user', user: { id, org_role: 'member' } } } as never);
        const stop = custom('POST /api/run/:id/stop').custom;
        await expect(stop(asUser(alice), user(alice))).resolves.toBeUndefined();
        // Alice's run is outside bob's work scope: 404 before the own-Task rule (ADR 0058).
        await expect(stop(asUser(bob), user(bob))).rejects.toMatchObject({ status: 404 });
        await expect(custom('DELETE /api/run/:id').custom(asUser(alice), user(alice))).rejects.toMatchObject({ status: 403 });
    });

    it("a workflow step on a Task is governed by the Task's project, not its own null project", async () => {
        await insertProject('p2', 'PRB');
        const t2 = await insertItem({ type: 'task', project_id: 'p2', title: 'T2' });
        await testDb.insertInto('project_members').values([
            { project_id: 'p1', user_id: alice, role: 'admin' },
            { project_id: 'p2', user_id: bob, role: 'admin' },
        ]).execute();
        // Workflow steps on an item store no project of their own; carol started it.
        const carol = (await createTestUser()).user.id;
        await testDb.insertInto('agent_runs').values({ id: 'step', agent_id: 'agent-coder', project_id: null, item_id: t2, status: 'in_progress', triggered_by_user_id: carol } as never).execute();
        await testDb.insertInto('agent_runs').values({ id: 'mixed', agent_id: 'agent-coder', project_id: 'p1', item_id: t2, status: 'completed' } as never).execute();
        const as = (id: string, runId: string) => rq({ params: { id: runId }, principal: { kind: 'user', user: { id, org_role: 'member' } } } as never);
        await expect(custom('POST /api/run/:id/stop').custom(as(bob, 'step'), user(bob))).resolves.toBeUndefined();
        await expect(custom('DELETE /api/run/:id').custom(as(alice, 'mixed'), user(alice))).rejects.toMatchObject({ status: 404 });
        await expect(custom('DELETE /api/run/:id').custom(as(carol, 'step'), user(carol))).rejects.toMatchObject({ status: 404 });
    });

    it('the run stop check tolerates a run with no item', async () => {
        await testDb.insertInto('agent_runs').values({ id: 'ar2', agent_id: 'agent-coder', project_id: 'p1', status: 'in_progress', triggered_by_user_id: bob } as never).execute();
        await testDb.insertInto('project_members').values({ project_id: 'p1', user_id: bob, role: 'member' }).execute();
        const req = rq({ params: { id: 'ar2' }, principal: { kind: 'user', user: { id: bob, org_role: 'member' } } } as never);
        await expect(custom('POST /api/run/:id/stop').custom(req, user(bob))).resolves.toBeUndefined();
    });
});

// Wave 11: project settings and the setup test are a person's, never an agent's (review M10, F8).
describe('Wave 11 run-token refusals', () => {
    it.each([
        ['PATCH /api/projects/:id', 'A run token cannot change project settings'],
        ['POST /api/projects/:id/repos/:repoId/setup-test', 'A run token cannot reveal a secret'],
    ])('%s refuses a run token and lets a person through', async (key, message) => {
        await expect(check(key)(rq({}), 'admin', run())).rejects.toMatchObject({ status: 403, message });
        await expect(check(key)(rq({}), 'admin', user(alice))).resolves.toBeUndefined();
    });
});

describe('run-token rules on org-admin and personal writes', () => {
    const assistant = (userId: string, orgAdmin = false) => run({ agent_id: '', project_id: null, via: 'assistant' }, userId, orgAdmin);

    it.each(['POST /api/agents', 'PATCH /api/agents/:id', 'DELETE /api/agents/:id', 'PUT /api/agents/:id/checklists', 'POST /api/marketplace/agents/:id/install'])(
        '%s: an org admin or their Assistant turn, never an agent or terminal of theirs',
        async (key) => {
            const c = custom(key).custom;
            await expect(c(rq({}), user(alice, true))).resolves.toBeUndefined();
            await expect(c(rq({}), assistant(alice, true))).resolves.toBeUndefined();
            await expect(c(rq({}), run({}, alice, true))).rejects.toMatchObject({ status: 403, message: 'A run token cannot do org-admin work' });
            await expect(c(rq({}), assistant(bob))).rejects.toMatchObject({ status: 403, message: 'Org admins only' });
        },
    );

    it.each(['POST /api/reminders', 'PATCH /api/reminders/:id', 'DELETE /api/reminders/:id', 'POST /api/reminders/:id/snooze', 'POST /api/notifications/send-external'])(
        '%s: the person, or a run or chat token that names its user; never a run nobody started',
        async (key) => {
            const c = custom(key).custom;
            await expect(c(rq({}), user(alice))).resolves.toBeUndefined();
            await expect(c(rq({}), assistant(alice))).resolves.toBeUndefined();
            await expect(c(rq({}), run({}, alice))).resolves.toBeUndefined();
            await expect(c(rq({}), run({ agent_id: '' }, alice))).resolves.toBeUndefined();
            await expect(c(rq({}), run())).rejects.toMatchObject({ status: 403 });
        },
    );

    it('the scratch pad, folder probe and host terminal are signed-in only', () => {
        for (const key of ['GET /api/scratch-pad', 'POST /api/scratch-pad', 'PATCH /api/scratch-pad/:id', 'DELETE /api/scratch-pad/:id']) expect(ROUTE_RULES[key]).toBe('user');
        expect(ROUTE_RULES['GET /api/projects/folder-origin']).toBe('org_admin');
        // The handler requires an org admin only in local mode (a shell on the API host); on a runner it is the caller's own machine.
        expect(ROUTE_RULES['POST /api/cli/sessions/standalone']).toBe('user');
    });
});

describe('compile-prompt reads the named item under its project', () => {
    it('resolves the body issue_id to its project and work-scope target; no item is the agent alone', async () => {
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: alice }).where('id', '=', task).execute();
        const r = project('POST /api/agents/:id/compile-prompt');
        expect(r.min).toBe('viewer');
        await expect(r.project(rq({ body: { issue_type: 'task', issue_id: task } }))).resolves.toBe('p1');
        await expect(r.scope!(rq({ body: { issue_id: task } }))).resolves.toEqual({ ownerUserId: alice, projectId: 'p1' });
        await expect(r.project(rq({ body: {} }))).resolves.toBeUndefined();
        await expect(r.project(rq({ body: { issue_id: 'missing' } }))).resolves.toBeUndefined();
    });
});

describe('work-scope targets (ADR 0058)', () => {
    const scope = (key: string) => project(key).scope!;

    it('a missing, malformed or unknown id names no target, so the handler reports it', async () => {
        await expect(scope('PATCH /api/tasks/:id')(rq({ params: {} }))).resolves.toBeUndefined();
        await expect(scope('PATCH /api/tasks/:id')(rq({ params: { id: 'ATL-404' } }))).resolves.toBeUndefined();
        await expect(scope('PATCH /api/comments/:id')(rq({ params: { id: 'abc' } }))).resolves.toBeUndefined();
        await expect(scope('PATCH /api/comments/:id')(rq({ params: { id: '999999' } }))).resolves.toBeUndefined();
        await expect(scope('DELETE /api/issues/links/:linkId')(rq({ params: { linkId: 'x' } }))).resolves.toBeUndefined();
        await expect(scope('DELETE /api/issues/external-links/:linkId')(rq({ params: { linkId: 'x' } }))).resolves.toBeUndefined();
        await expect(scope('GET /api/jira-attachments/:id')(rq({ params: {} }))).resolves.toBeUndefined();
        await expect(scope('GET /api/workflow-runs/:id')(rq({ params: {} }))).resolves.toBeUndefined();
        await expect(scope('GET /api/workflow-runs/:id')(rq({ params: { id: 'nope' } }))).resolves.toBeUndefined();
        await expect(scope('GET /api/run/:id')(rq({ params: {} }))).resolves.toBeUndefined();
        await expect(scope('GET /api/run/:id')(rq({ params: { id: 'nope' } }))).resolves.toBeUndefined();
    });

    it('a comment, link or external link belongs to its item’s owner; a sub-task with no owner to its Task’s', async () => {
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: alice }).where('id', '=', task).execute();
        const sub = await insertItem({ type: 'sub_task', project_id: 'p1', parent_id: task, parent_type: 'task', title: 'S' });
        const other = await insertItem({ type: 'task', project_id: 'p1', title: 'U' });
        const want = { ownerUserId: alice, projectId: 'p1' };
        const comment = await testDb.insertInto('comments').values({ item_id: sub, author: 'owner', body: 'b' } as never).returning('id').executeTakeFirstOrThrow();
        await expect(scope('PATCH /api/comments/:id')(rq({ params: { id: String(comment.id) } }))).resolves.toEqual(want);
        const link = await testDb.insertInto('item_links').values({ from_id: sub, to_id: other, relation_type: 'relates_to' } as never).returning('id').executeTakeFirstOrThrow();
        await expect(scope('DELETE /api/issues/links/:linkId')(rq({ params: { linkId: String(link.id) } }))).resolves.toEqual(want);
        const ext = await testDb.insertInto('item_external_links').values({ item_id: task, link_kind: 'branch', url: 'https://x/b' } as never).returning('id').executeTakeFirstOrThrow();
        await expect(scope('DELETE /api/issues/external-links/:linkId')(rq({ params: { linkId: String(ext.id) } }))).resolves.toEqual(want);
        // A Task nobody owns belongs to no one.
        await expect(scope('PATCH /api/tasks/:id')(rq({ params: { id: other } }))).resolves.toEqual({ ownerUserId: null, projectId: 'p1' });
    });

    it('a workflow run is its Task owner’s, else its starter’s, under its own project or else its workflow’s', async () => {
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: alice }).where('id', '=', task).execute();
        await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'W', graph: '{}' } as never).execute();
        await testDb
            .insertInto('workflow_runs')
            .values([
                { id: 'wr-task', workflow_id: 'wf', project_id: 'p1', item_id: task, started_by_user_id: bob, status: 'running', graph_snapshot: '{}' },
                { id: 'wr-proj', workflow_id: 'wf', project_id: null, item_id: null, started_by_user_id: bob, status: 'running', graph_snapshot: '{}' },
            ] as never)
            .execute();
        await expect(scope('GET /api/workflow-runs/:id')(rq({ params: { id: 'wr-task' } }))).resolves.toEqual({ ownerUserId: alice, projectId: 'p1' });
        await expect(scope('GET /api/workflow-runs/:id')(rq({ params: { id: 'wr-proj' } }))).resolves.toEqual({ ownerUserId: bob, projectId: 'p1' });
    });

    it('an agent run is who triggered it, else its item’s owner, else nobody’s', async () => {
        await insertAgent({ id: 'agent-coder' });
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: alice }).where('id', '=', task).execute();
        await testDb
            .insertInto('agent_runs')
            .values([
                { id: 'ar-mine', agent_id: 'agent-coder', item_id: task, triggered_by_user_id: bob, status: 'completed' },
                { id: 'ar-item', agent_id: 'agent-coder', item_id: task, triggered_by_user_id: null, status: 'completed' },
                { id: 'ar-none', agent_id: 'agent-coder', item_id: null, triggered_by_user_id: null, status: 'completed' },
            ] as never)
            .execute();
        const s = scope('GET /api/run/:id');
        await expect(s(rq({ params: { id: 'ar-mine' } }))).resolves.toMatchObject({ ownerUserId: bob });
        await expect(s(rq({ params: { id: 'ar-item' } }))).resolves.toMatchObject({ ownerUserId: alice });
        await expect(s(rq({ params: { id: 'ar-none' } }))).resolves.toMatchObject({ ownerUserId: null });
    });

    it('the bulk queue rule ignores a body with no item list, or none that are strings', async () => {
        const bulk = custom('POST /api/workflows/:id/queue');
        await expect(bulk.custom(rq({ body: {} }), user(bob))).resolves.toBeUndefined();
        await expect(bulk.custom(rq({ body: { item_ids: [1, null] } }), user(bob))).resolves.toBeUndefined();
    });
});
