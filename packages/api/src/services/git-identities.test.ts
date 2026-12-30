// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A person's git identity per project (ADR 0066): the choice, dispatch, and what a job is told.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IProjectRepo } from '@atlas/shared';
import { createTestUser } from '../../tests/_auth.js';
import { SIMULATED_CAPS, connectFake, makeRunner, makeSharedRunner } from '../../tests/_fake-runner.js';
import { insertProject } from '../../tests/_items.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { clearGitIdentity, getGitIdentities, gitIdentityFor, setGitIdentity } from './git-identities.js';
import { projectReposService } from './project-repos.js';
import { RUNNER_WAIT, checkoutRef, runnerFit, toRunnerRepo } from './runner-exec.js';
import { resetRunnerGateway } from './runner-rpc.js';
import { startWorkflowRun } from './workflow-engine.js';

const WF = { graph: { nodes: [], edges: [] }, raises_pr: false, push_code: false, runner_labels: [] };
const caps = (...names: string[]) => ({ ...SIMULATED_CAPS, git_identities: names.map((name) => ({ name, type: 'app' as const })) });
let me: string;

async function repoOf(projectId: string): Promise<IProjectRepo> {
    const [repo] = await projectReposService.list(projectId);
    if (!repo) throw new Error('no repo');
    return repo;
}

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    me = (await createTestUser()).user.id;
    await insertProject('p1', 'PAA', { git_url: 'https://github.com/acme/p1.git' });
    await insertProject('p2', 'PBB', { git_url: 'https://github.com/acme/p2.git' });
});
afterEach(() => resetRunnerGateway());
afterAll(async () => closeTestDb());

describe('the choice', () => {
    it('is the project\'s own, else the default; the machine\'s login can be chosen over a default', async () => {
        expect(await gitIdentityFor(me, 'p1')).toBeNull();
        await setGitIdentity(me, null, 'bot');
        await setGitIdentity(me, null, 'acme-bot');
        await setGitIdentity(me, 'p1', null);
        expect(await getGitIdentities(me)).toEqual({ default: 'acme-bot', projects: { p1: null } });
        expect(await gitIdentityFor(me, 'p1')).toBeNull();
        expect(await gitIdentityFor(me, 'p2')).toBe('acme-bot');
        await clearGitIdentity(me, 'p1');
        expect(await gitIdentityFor(me, 'p1')).toBe('acme-bot');
    });

    it('belongs to one person', async () => {
        const other = (await createTestUser()).user.id;
        await setGitIdentity(me, 'p1', 'acme-bot');
        expect(await gitIdentityFor(other, 'p1')).toBeNull();
        expect(await gitIdentityFor(null, 'p1')).toBeNull();
    });
});

describe('dispatch', () => {
    it('waits for a runner that has the identity, and takes the one that does', async () => {
        await connectFake(await makeRunner('plain', me), { capabilities: caps() });
        expect(await runnerFit(me, WF, 'p1')).toHaveProperty('runner_id');
        await setGitIdentity(me, 'p1', 'acme-bot');
        expect(await runnerFit(me, WF, 'p1')).toEqual({ reason: RUNNER_WAIT.identity('acme-bot') });
        expect(await runnerFit(me, WF, 'p2')).toHaveProperty('runner_id');
        const has = await makeRunner('has', me);
        await connectFake(has, { capabilities: caps('acme-bot') });
        expect(await runnerFit(me, WF, 'p1')).toEqual({ runner_id: has.id });
    });

    it('does not ask for a gh login the identity replaces, but still for gh itself', async () => {
        await setGitIdentity(me, 'p1', 'acme-bot');
        const pr = { ...WF, raises_pr: true, push_code: true };
        const runner = await makeRunner('laptop', me);
        const loggedOut = { ...caps('acme-bot'), simulated: false, logged_in: { ...SIMULATED_CAPS.logged_in, gh: false } };
        await connectFake(runner, { capabilities: { ...loggedOut, gh: false } });
        expect(await runnerFit(me, pr, 'p1')).toEqual({ reason: RUNNER_WAIT.gh });
        resetRunnerGateway();
        await connectFake(runner, { capabilities: { ...loggedOut, gh: true } });
        expect(await runnerFit(me, pr, 'p1')).toEqual({ runner_id: runner.id });
    });
});

describe('a manual project run', () => {
    afterEach(() => vi.unstubAllEnvs());
    it('is refused at the start when no runner has the identity', async () => {
        vi.stubEnv('ATLAS_EXECUTION', 'runner');
        const graph = {
            nodes: [{ id: 's', type: 'start', position: { x: 0, y: 0 } }, { id: 'c', type: 'script', command: 'true', position: { x: 1, y: 0 } }, { id: 'e', type: 'end', position: { x: 2, y: 0 } }],
            edges: [{ id: '1', source: 's', target: 'c', kind: 'pass' }, { id: '2', source: 'c', target: 'e', kind: 'pass' }],
        };
        await testDb
            .insertInto('workflows')
            .values({ id: 'wf-m', project_id: 'p1', name: 'M', graph: JSON.stringify(graph), input_kind: 'none', trigger: 'manual', status: 'active' } as never)
            .execute();
        await connectFake(await makeRunner('plain', me), { capabilities: caps() });
        await setGitIdentity(me, 'p1', 'acme-bot');
        await expect(startWorkflowRun('wf-m', null, undefined, { startedByUserId: me })).rejects.toThrow(RUNNER_WAIT.identity('acme-bot'));
    });
});

describe('what a job is told', () => {
    it('names the runner owner\'s identity on a GitHub repo, and none on another host', async () => {
        const runner = await makeRunner('laptop', me);
        await setGitIdentity(me, null, 'acme-bot');
        const repo = await repoOf('p1');
        expect(await toRunnerRepo(repo, runner.id)).toMatchObject({ url: 'https://github.com/acme/p1.git', identity: 'acme-bot' });
        expect((await toRunnerRepo({ ...repo, git_url: 'https://gitlab.com/acme/p1.git' }, runner.id)).identity).toBeNull();
        expect((await toRunnerRepo({ ...repo, git_url: null as never, git_path: '/srv/sample' }, runner.id)).identity).toBeNull();
    });

    it('on a shared runner uses the choice of the person whose run it is', async () => {
        const shared = await makeSharedRunner('pool');
        await setGitIdentity(me, 'p1', 'acme-bot');
        await testDb.insertInto('workflows').values({ id: 'wf-1', project_id: 'p1', name: 'W', graph: JSON.stringify(WF.graph) } as never).execute();
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'run-1', workflow_id: 'wf-1', project_id: 'p1', status: 'running', runner_id: shared.id, graph_snapshot: '{}', started_by_user_id: me } as never)
            .execute();
        const { ref } = await checkoutRef({ id: 'run-1', runner_id: shared.id, project_id: 'p1', item_id: null, branch: 'b' });
        expect(ref.repos.map((r) => r.identity)).toEqual(['acme-bot']);
        const repo = await repoOf('p1');
        expect((await toRunnerRepo(repo, shared.id)).identity).toBeNull();
    });
});
