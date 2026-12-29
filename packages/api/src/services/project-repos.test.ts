// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { branchUrl, projectReposService } from './project-repos.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';

// ADR 0018 — a project's repos are all equal: no primary, any of them can go,
// and the order they come back in is what a Task's "first repo" means.

afterAll(closeTestDb);

beforeEach(async () => {
    await truncateAll();
});

describe('projectReposService', () => {
    it('lists a project repos in position order, with no primary flag', async () => {
        await insertProject('p1', 'ATL');
        const web = await projectReposService.insert({
            project_id: 'p1',
            name: 'web',
            git_url: 'https://github.com/acme/web.git',
            git_path: '/tmp/web',
            credential_id: null,
            default_branch: 'main',
        });

        const repos = await projectReposService.list('p1');

        expect(repos.map((r) => r.id)).toEqual(['p1', web.id]);
        expect(repos[0]).not.toHaveProperty('primary');
    });

    it('a new repo allows one Task at a time', async () => {
        await insertProject('p1', 'ATL');
        expect((await projectReposService.list('p1'))[0]?.max_concurrent_tasks).toBe(1);
    });

    it('update stores max_concurrent_tasks', async () => {
        await insertProject('p1', 'ATL');
        const r = await projectReposService.update('p1', 'p1', { max_concurrent_tasks: 3 });
        expect(r.max_concurrent_tasks).toBe(3);
    });

    it('gives a project with no repos an empty list, not an error', async () => {
        await insertProject('p1', 'ATL', { no_repo: true });
        expect(await projectReposService.list('p1')).toEqual([]);
    });

    it('404s for a project that does not exist', async () => {
        await expect(projectReposService.list('nope')).rejects.toMatchObject({ status: 404 });
    });

    it('removes the last repo, leaving the project with none', async () => {
        await insertProject('p1', 'ATL');

        await projectReposService.remove('p1', 'p1');

        expect(await projectReposService.list('p1')).toEqual([]);
    });

    it('drops a removed repo from its Tasks', async () => {
        await insertProject('p1', 'ATL');
        const web = await insertProjectRepo('p1', { name: 'web' });
        const id = await insertItem({ id: 'i1', project_id: 'p1', type: 'task', repo_ids: ['p1', web] });

        await projectReposService.remove('p1', web);

        const row = await testDb
            .selectFrom('items')
            .select('repo_ids')
            .where('id', '=', id)
            .executeTakeFirst();
        expect(row?.repo_ids).toEqual(['p1']);
    });

    it('I2: strips a removed repo from Linear sources as from Jira sources, in this project only', async () => {
        await insertProject('p1', 'ATL');
        await insertProject('p2', 'BBB');
        const web = await insertProjectRepo('p1', { name: 'web' });
        const linear = (project_id: string) =>
            testDb
                .insertInto('linear_sources')
                .values({ project_id, team_id: 't', team_key: 'ENG', team_name: 'Eng', labels: '["atlas"]', repo_ids: JSON.stringify(['p1', web]) })
                .returning('id')
                .executeTakeFirstOrThrow();
        const mine = await linear('p1');
        const other = await linear('p2');
        await testDb.insertInto('jira_sources').values({ project_id: 'p1', jql: 'x', repo_ids: JSON.stringify(['p1', web]) } as never).execute();
        await testDb
            .insertInto('asana_sources')
            .values({ project_id: 'p1', asana_project_gid: '1', asana_project_name: 'Roadmap', tags: '[]', repo_ids: JSON.stringify(['p1', web]) })
            .execute();

        await testDb
            .insertInto('azdo_sources')
            .values({ project_id: 'p1', azdo_project_id: 'x', azdo_project_name: 'P', area_path: 'P', work_item_types: '["Task"]', done_state: 'Closed', repo_ids: JSON.stringify(['p1', web]) })
            .execute();

        await projectReposService.remove('p1', web);
        expect((await testDb.selectFrom('asana_sources').select('repo_ids').executeTakeFirstOrThrow()).repo_ids).toEqual(['p1']);
        expect((await testDb.selectFrom('azdo_sources').select('repo_ids').executeTakeFirstOrThrow()).repo_ids).toEqual(['p1']);

        const repoIds = (id: number) => testDb.selectFrom('linear_sources').select('repo_ids').where('id', '=', id).executeTakeFirstOrThrow();
        expect((await repoIds(mine.id)).repo_ids).toEqual(['p1']);
        expect((await repoIds(other.id)).repo_ids).toEqual(['p1', web]);
        expect((await testDb.selectFrom('jira_sources').select('repo_ids').executeTakeFirstOrThrow()).repo_ids).toEqual(['p1']);
    });

    it('numbers a new repo after the last one, even when an earlier one went', async () => {
        await insertProject('p1', 'ATL');
        const web = await projectReposService.insert({
            project_id: 'p1',
            name: 'web',
            git_url: '',
            git_path: '/tmp/web',
            credential_id: null,
            default_branch: 'main',
        });
        await projectReposService.remove('p1', 'p1');
        const engine = await projectReposService.insert({
            project_id: 'p1',
            name: 'engine',
            git_url: '',
            git_path: '/tmp/engine',
            credential_id: null,
            default_branch: 'main',
        });

        const repos = await projectReposService.list('p1');
        expect(repos.map((r) => r.id)).toEqual([web.id, engine.id]);
    });

    it('forTask keeps the Task order and falls back to the first repo', async () => {
        await insertProject('p1', 'ATL');
        const web = await insertProjectRepo('p1', { name: 'web' });

        const picked = await projectReposService.forTask({ project_id: 'p1', repo_ids: [web, 'p1'] });
        expect(picked.map((r) => r.id)).toEqual([web, 'p1']);

        const legacy = await projectReposService.forTask({ project_id: 'p1', repo_ids: [] });
        expect(legacy.map((r) => r.id)).toEqual(['p1']);
    });

    it('listAll spans projects', async () => {
        await insertProject('p1', 'ATL');
        await insertProject('p2', 'WEB');

        const all = await projectReposService.listAll();

        expect(all.map((r) => r.project_id).sort()).toEqual(['p1', 'p2']);
    });
});

// F-009 — the workspace folder a repo added after project creation clones into.
//
// Project create clones to `<project_name>` bare (`routes/projects.ts` clone
// handler); adding a repo later prefixed unconditionally, so a repo named
// after its project stuttered on disk. Observed 2026-09-20 as
// `atlas-sdlc-sandbox-atlas-sdlc-sandbox-web`.
//
// Mutation proof: restore the old unconditional
// `${slug(project.name)}-${body.name}` and the first two cases fail.
describe('branchUrl', () => {
    const template = 'https://git.example.com/{owner}/{repo}/src/branch/{branch}';
    it('b) fills owner, repo and an encoded branch', () => {
        expect(branchUrl({ git_url: 'https://git.example.com/acme/team/api.git', branch_url_template: template }, 'atlas/wf/T 1')).toBe(
            'https://git.example.com/acme/team/api/src/branch/atlas/wf/T%201',
        );
        expect(branchUrl({ git_url: 'https://git.example.com/a/b', branch_url_template: null }, 'x')).toBeNull();
    });

    it('a branch cannot leave the path, add a query or a fragment, or change the host', () => {
        const repo = { git_url: 'https://git.example.com/acme/api', branch_url_template: template };
        expect(branchUrl(repo, 'feat/x#1?a=b')).toBe('https://git.example.com/acme/api/src/branch/feat/x%231%3Fa%3Db');
        for (const b of ['a/../../../evil', '..', 'a/./b', '', 'a//b']) expect(branchUrl(repo, b), b).toBeNull();
        expect(branchUrl({ ...repo, branch_url_template: 'https://{branch}.example.com/x/{branch}' }, 'evil.com')).toBeNull();
        expect(branchUrl({ ...repo, branch_url_template: 'https://git.example.com@{branch}/{branch}' }, 'evil.com')).toBeNull();
        expect(branchUrl({ ...repo, branch_url_template: 'http://git.example.com/{branch}' }, 'x')).toBeNull();
    });

    it('update stores a template with known placeholders, clears it with null, and refuses an unknown one', async () => {
        await insertProject('p1', 'ATL');
        expect((await projectReposService.update('p1', 'p1', { branch_url_template: template })).branch_url_template).toBe(template);
        await expect(projectReposService.update('p1', 'p1', { branch_url_template: 'https://h.example/{org}/{branch}' })).rejects.toMatchObject({
            status: 400,
            message: 'The branch link may use only {owner}, {repo} and {branch}, and not in its host',
        });
        await expect(projectReposService.update('p1', 'p1', { branch_url_template: 'https://{owner}.example/{branch}' })).rejects.toMatchObject({ status: 400 });
        expect((await projectReposService.update('p1', 'p1', { branch_url_template: null })).branch_url_template).toBeNull();
    });
});

describe('repoFolderName (F-009)', () => {
    it('does not repeat the project name when the repo already carries it', () => {
        expect(
            projectReposService.repoFolderName('atlas-sdlc-sandbox', 'atlas-sdlc-sandbox-web'),
        ).toBe('atlas-sdlc-sandbox-web');
    });

    it('does not repeat when the repo name IS the project slug', () => {
        expect(projectReposService.repoFolderName('atlas-sdlc-sandbox', 'atlas-sdlc-sandbox')).toBe(
            'atlas-sdlc-sandbox',
        );
    });

    it('still prefixes a generic repo name, which would otherwise collide across projects', () => {
        expect(projectReposService.repoFolderName('Atlas SDLC Sandbox', 'web')).toBe(
            'atlas-sdlc-sandbox-web',
        );
        expect(projectReposService.repoFolderName('Other Project', 'web')).toBe('other-project-web');
    });

    it('only skips on a slug-boundary match, not a bare prefix', () => {
        // `atlas-sdlc-sandboxen` merely starts with the letters; it is a
        // different repo and must still be namespaced.
        expect(
            projectReposService.repoFolderName('atlas-sdlc-sandbox', 'atlas-sdlc-sandboxen'),
        ).toBe('atlas-sdlc-sandbox-atlas-sdlc-sandboxen');
    });
});


describe('projectReposService — lookups and refusals', () => {
    it('get finds a repo by id alone, and answers undefined for an unknown one', async () => {
        await insertProject('p1', 'ATL');
        expect((await projectReposService.get('p1'))?.project_id).toBe('p1');
        expect(await projectReposService.get('nope')).toBeUndefined();
    });

    it('update writes the given fields and returns the repo', async () => {
        await insertProject('p1', 'ATL');
        expect((await projectReposService.update('p1', 'p1', { default_branch: 'dev' })).default_branch).toBe('dev');
    });

    it('slug falls back to main when nothing slug-worthy is left', () => {
        expect(projectReposService.slug('!!!')).toBe('main');
        expect(projectReposService.slug('My Repo')).toBe('my-repo');
    });

    it('update 404s a repo that is not on the project, with or without changes', async () => {
        await insertProject('p1', 'ATL');
        await expect(projectReposService.update('p1', 'nope', { default_branch: 'dev' })).rejects.toMatchObject({ status: 404 });
        await expect(projectReposService.update('p1', 'nope', {})).rejects.toMatchObject({ status: 404 });
    });

    it('remove 404s a repo that is not on the project', async () => {
        await insertProject('p1', 'ATL');
        await expect(projectReposService.remove('p1', 'nope')).rejects.toMatchObject({ status: 404 });
    });

    it('remove refuses while a workflow run is working a Task on that repo', async () => {
        await insertProject('p1', 'ATL');
        await insertItem({ id: 'i1', project_id: 'p1', type: 'task', repo_ids: ['p1'] });
        await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'W', graph: '{"nodes":[],"edges":[]}' } as never).execute();
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'r1', workflow_id: 'wf', project_id: 'p1', item_id: 'i1', status: 'running', graph_snapshot: '{"nodes":[],"edges":[]}' } as never)
            .execute();
        await expect(projectReposService.remove('p1', 'p1')).rejects.toMatchObject({ status: 409 });
        expect((await projectReposService.list('p1')).map((r) => r.id)).toEqual(['p1']);
    });
});
