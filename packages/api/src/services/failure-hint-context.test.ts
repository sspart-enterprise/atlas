// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// loadHintContext (what a hint is worked out from) and runsForViewer (F16/F17 at response time).
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IFailureHint } from '@atlas/shared';
import { createTestUser } from '../../tests/_auth.js';
import { SIMULATED_CAPS, connectFake, makeRunner } from '../../tests/_fake-runner.js';
import { insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { loadHintContext, runsForViewer } from './failure-hint-context.js';
import { resetRunnerGateway } from './runner-rpc.js';

const GRAPH = JSON.stringify({ nodes: [], edges: [] });

async function credential(id: string, label: string) {
    await testDb
        .insertInto('credentials')
        .values({ id, label, host: 'github', kind: 'pat', username: 'u', token_encrypted: 'enc', token_fingerprint: 'fp', scope: 'repo', expires_at: null })
        .execute();
}

async function wfRun(id: string, over: Record<string, unknown> = {}) {
    await testDb
        .insertInto('workflow_runs')
        .values({ id, workflow_id: 'wf', item_id: null, project_id: 'p1', status: 'waiting_for_owner', graph_snapshot: GRAPH, ...over } as never)
        .execute();
}

const seen = (runnerId: string, at: string | null, set: Record<string, unknown> = {}) =>
    testDb.updateTable('runners').set({ last_seen_at: at, ...set } as never).where('id', '=', runnerId).execute();

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    await insertProject('p1', 'ATL', { git_url: 'https://github.com/acme/app.git' });
    await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'Dev', input_kind: 'item' }).execute();
});
afterEach(() => resetRunnerGateway());
afterAll(async () => {
    await closeTestDb();
});

describe('loadHintContext', () => {
    it("no run and no owner: no runners, ownerless, and the project's first repo by position", async () => {
        await testDb.updateTable('project_repos').set({ position: 5 }).where('id', '=', 'p1').execute();
        await insertProjectRepo('p1', { id: 'r-first', git_url: 'git@gitlab.example.com:acme/app.git', position: 0 });
        const ctx = await loadHintContext({ viewerOrgAdmin: true, ownerUserId: null, projectId: 'p1' });
        expect(ctx).toMatchObject({ viewerOrgAdmin: true, runners: [], ownerless: true, projectId: 'p1', workflowId: null, credential: null, host: 'gitlab.example.com' });
        expect(ctx.now).toBeInstanceOf(Date);
    });

    it("the run's runner first, then the owner's by last_seen desc; revoked left out; online and capabilities read", async () => {
        const { user } = await createTestUser();
        const old = await makeRunner('old', user.id);
        const recent = await makeRunner('recent', user.id);
        const gone = await makeRunner('gone', user.id);
        const runs = await makeRunner('runs-it');
        await seen(old.id, '2026-11-01T00:00:00Z');
        await seen(recent.id, '2026-11-10T00:00:00Z');
        await seen(gone.id, '2026-11-11T00:00:00Z', { revoked_at: '2026-11-11T00:00:00Z' });
        await seen(runs.id, '2026-10-01T00:00:00Z', { capabilities: JSON.stringify({ claude: true }) });
        await connectFake(recent);
        await wfRun('run1', { runner_id: runs.id });
        const ctx = await loadHintContext({ viewerOrgAdmin: false, ownerUserId: user.id, runId: 'run1' });
        expect(ctx.runners.map((r) => r.name)).toEqual(['runs-it', 'recent', 'old']);
        expect(ctx.runners[0]).toMatchObject({ online: false, last_seen_at: '2026-10-01T00:00:00.000Z', capabilities: { claude: true, tools: {}, env_keys: [] } });
        expect(ctx.runners[1]).toMatchObject({ online: true, capabilities: SIMULATED_CAPS });
        expect(ctx).toMatchObject({ workflowId: 'wf', projectId: 'p1', ownerless: false });
    });

    it("an ownerless run reads only its own runner; an owner with no run, only theirs", async () => {
        const runs = await makeRunner('runs-it');
        const { user } = await createTestUser();
        await makeRunner('mine', user.id);
        await wfRun('run1', { runner_id: runs.id });
        expect((await loadHintContext({ viewerOrgAdmin: false, ownerUserId: null, runId: 'run1' })).runners.map((r) => r.name)).toEqual(['runs-it']);
        expect((await loadHintContext({ viewerOrgAdmin: false, ownerUserId: user.id })).runners.map((r) => r.name)).toEqual(['mine']);
    });

    it("the run's first repo when no repo is named; the named repo otherwise, with its credential and host", async () => {
        await credential('c1', 'Deploy bot');
        await insertProjectRepo('p1', { id: 'r2', git_url: 'ssh://git@ghe.acme.com:2222/acme/svc.git', credential_id: 'c1' });
        await wfRun('run1', { repo_ids: JSON.stringify(['p1', 'r2']) });
        const first = await loadHintContext({ viewerOrgAdmin: false, ownerUserId: null, runId: 'run1' });
        expect(first).toMatchObject({ credential: null, provider: 'github', host: 'github.com' });
        const named = await loadHintContext({ viewerOrgAdmin: false, ownerUserId: null, runId: 'run1', repoId: 'r2' });
        expect(named).toMatchObject({ credential: { id: 'c1', name: 'Deploy bot' }, host: 'ghe.acme.com' });
        await insertProjectRepo('p1', { id: 'r3', git_url: 'https://gitlab.acme.com:8443/a/b.git' });
        expect((await loadHintContext({ viewerOrgAdmin: false, ownerUserId: null, repoId: 'r3' })).host).toBe('gitlab.acme.com');
    });

    it('a repo URL with no host reads as no host; no repo at all as no provider', async () => {
        await insertProjectRepo('p1', { id: 'r-local', git_url: '/srv/git/app' });
        expect((await loadHintContext({ viewerOrgAdmin: false, ownerUserId: null, repoId: 'r-local' })).host).toBeNull();
        expect(await loadHintContext({ viewerOrgAdmin: false, ownerUserId: null })).toMatchObject({ provider: null, host: null, credential: null, projectId: null });
    });

    it('up to three active org admins, alphabetical', async () => {
        for (const n of ['Zed', 'Bob', 'Ann', 'Cat']) await createTestUser({ org_role: 'admin', display_name: n });
        const { user: off } = await createTestUser({ org_role: 'admin', display_name: 'Aaron' });
        await testDb.updateTable('users').set({ status: 'deactivated' }).where('id', '=', off.id).execute();
        await createTestUser({ display_name: 'Abe' });
        expect((await loadHintContext({ viewerOrgAdmin: false, ownerUserId: null })).admins).toEqual(['Ann', 'Bob', 'Cat']);
    });
});

describe('runsForViewer', () => {
    const runnerHint: IFailureHint = { kind: 'runner_offline', message: 'Runner laptop is offline (last seen 1 h ago)', fix: 'Start it on its machine.', command: 'atlas-runner run --name laptop', link: { label: 'My runners', href: '/runners' } };
    const adminHint: IFailureHint = { kind: 'budget_blocked', message: 'Over budget: x', fix: 'Raise it.', command: null, link: { label: 'Budgets', href: '/admin/budgets' } };
    let owner: string;
    let other: string;

    beforeEach(async () => {
        owner = (await createTestUser({ display_name: 'Ann' })).user.id;
        other = (await createTestUser({ display_name: 'Bob' })).user.id;
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1' });
        await insertItem({ id: 'ATL-2', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task' });
        await testDb.updateTable('items').set({ owner_user_id: owner }).where('id', 'in', ['ATL-1', 'ATL-2']).execute();
        await wfRun('task-run', { item_id: 'ATL-1' });
        await wfRun('child', { item_id: 'ATL-2', parent_workflow_run_id: 'task-run' });
        await wfRun('project-run', { started_by_user_id: owner });
        await wfRun('nobody');
    });

    it('an org admin, and runs with no hint, come back as they are', async () => {
        const runs = [{ id: 'task-run', park_hint: runnerHint }];
        expect(await runsForViewer(runs, { id: other, orgAdmin: true })).toBe(runs);
        const quiet = [{ id: 'task-run', park_hint: null, children: [{ id: 'child', park_hint: null }] }];
        expect(await runsForViewer(quiet, { id: other, orgAdmin: false })).toBe(quiet);
    });

    it('the Task owner keeps the runner hint but loses /admin links', async () => {
        const [r] = await runsForViewer([{ id: 'task-run', park_hint: runnerHint, children: [{ id: 'child', park_hint: adminHint }] }], { id: owner, orgAdmin: false });
        expect(r?.park_hint).toEqual(runnerHint);
        expect(r?.children?.[0]?.park_hint).toEqual({ ...adminHint, link: null });
    });

    it("another member reads the generic copy with the owner's name, children too", async () => {
        const [r] = await runsForViewer([{ id: 'task-run', park_hint: runnerHint, children: [{ id: 'child', park_hint: runnerHint }] }], { id: other, orgAdmin: false });
        const generic = { kind: 'runner_offline', message: "Waiting for Ann's runner", fix: 'They need to start it.', command: null, link: null };
        expect(r?.park_hint).toEqual(generic);
        expect(r?.children?.[0]?.park_hint).toEqual(generic);
    });

    it('a project run is owned by whoever started it; a run nobody owns reads as a shared runner', async () => {
        const out = await runsForViewer(
            [
                { id: 'project-run', park_hint: runnerHint },
                { id: 'nobody', park_hint: runnerHint },
            ],
            { id: owner, orgAdmin: false },
        );
        expect(out[0]?.park_hint).toEqual(runnerHint);
        expect(out[1]?.park_hint?.message).toBe('Waiting for a shared runner');
        const [mine] = await runsForViewer([{ id: 'project-run', park_hint: runnerHint }], { id: other, orgAdmin: false });
        expect(mine?.park_hint?.message).toBe("Waiting for Ann's runner");
    });
});
