// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../routes/events.js', () => ({ eventsRoutes: async () => undefined, broadcastSSE: vi.fn() }));

const m = vi.hoisted(() => ({ cleanup: vi.fn(), warn: vi.fn() }));
vi.mock('./worktree-orchestrator.js', async (orig) => ({ ...(await orig<object>()), cleanupWorktreeAfterPush: m.cleanup }));
vi.mock('./app-log.js', () => ({ appLog: () => ({ warn: m.warn, error: vi.fn() }) }));
const { cleanup, warn } = m;

import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertItem, insertProject } from '../../tests/_items.js';
import { removeTaskCheckouts, repositoriesMarkdown, runRepos, taskCheckouts, testCommandMarkdown } from './run-repos.js';

const BRANCH = 'atlas/wf/ATL-1';

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL', { git_path: '/ws/core', git_url: 'https://github.com/o/core' });
    // ADR 0018 — a repo's folder name is stored, not derived from its path.
    await testDb.updateTable('project_repos').set({ name: 'core' }).where('id', '=', 'p1').execute();
    await testDb
        .insertInto('project_repos')
        .values({ id: 'repo-web', project_id: 'p1', name: 'web', git_url: 'https://github.com/o/web', git_path: '/ws/web' })
        .execute();
    await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Task' });
    await insertItem({ id: 'ATL-2', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', title: 'Sub' });
});

afterAll(async () => {
    await closeTestDb();
});

describe('runRepos', () => {
    it('keeps a single-repo Task on the checkout the run recorded', async () => {
        const r = await runRepos({ project_id: 'p1', item_id: 'ATL-1', branch: BRANCH, worktree_path: '/wt/here' });
        expect(r.workspace).toBeNull();
        expect(r.repos.map((x) => [x.repo.id, x.path])).toEqual([['p1', '/wt/here']]);
    });

    it("nests a multi-repo Task's checkouts in one workspace, and a sub-task uses its Task's repos", async () => {
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-web', 'p1']) }).where('id', '=', 'ATL-1').execute();
        await testDb.updateTable('project_repos').set({ test_command: 'make test | tee out' }).where('id', '=', 'repo-web').execute();
        const r = await runRepos({ project_id: 'p1', item_id: 'ATL-2', branch: BRANCH, worktree_path: '/ignored' });
        // The workspace sits beside the first repo's resolved path (a drive letter on Windows).
        const ws = join(resolve('/ws'), 'worktrees', 'p1', 'ws', 'atlas__wf__ATL-1');
        expect(r.workspace).toBe(ws);
        expect(r.repos.map((x) => [x.repo.name, x.path])).toEqual([
            ['web', join(ws, 'web')],
            ['core', join(ws, 'core')],
        ]);

        const md = repositoriesMarkdown(r.repos, BRANCH);
        expect(md).toContain('| `./core` | https://github.com/o/core | `main` | - |');
        // The pipe is escaped so it stays one table cell.
        expect(md).toContain('| `./web` (first) | https://github.com/o/web | `main` | `make test \\| tee out` |');
        expect(md).toContain("A repo's Test command is its declared test suite");
        expect(md).toContain('Put Task-wide files (specs, QA CSVs) in the first repo, `./web`');
        // F-013 — the workspace tempts agents into `../<other-repo>/...`
        // imports that resolve only inside the run. ATL-5 shipped a test
        // doing exactly that; it can never pass after teardown.
        expect(md).toContain('This shared parent folder is temporary');
        expect(md).toContain('../<other-repo>/');
    });

    it('a project-scope run works the repo it was started on, not the first repo', async () => {
        await testDb.insertInto('workflows').values({ id: 'wf-ai', project_id: 'p1', name: 'AI', graph: '{"nodes":[],"edges":[]}' } as never).execute();
        await testDb
            .insertInto('workflow_runs')
            .values({
                id: 'run-ai',
                workflow_id: 'wf-ai',
                item_id: null,
                project_id: 'p1',
                graph_snapshot: '{"nodes":[],"edges":[]}',
                branch: 'atlas/wf/run-ai',
                repo_ids: JSON.stringify(['repo-web']),
            })
            .execute();
        const r = await runRepos({ project_id: 'p1', item_id: null, branch: 'atlas/wf/run-ai', worktree_path: '/wt/ai' });
        expect(r.repos.map((x) => [x.repo.id, x.path])).toEqual([['repo-web', '/wt/ai']]);
    });

    it("hangs the workspace off the Task's first repo", async () => {
        await testDb
            .updateTable('items')
            .set({ repo_ids: JSON.stringify(['repo-web', 'p1']) })
            .where('id', '=', 'ATL-1')
            .execute();
        const r = await runRepos({ project_id: 'p1', item_id: 'ATL-1', branch: BRANCH });
        expect(r.workspace).toBe(join(resolve('/ws'), 'worktrees', 'p1', 'ws', 'atlas__wf__ATL-1'));
        expect(r.repos.map((x) => basename(x.path))).toEqual(['web', 'core']);
    });
});


describe('runRepos — repo-scoped run', () => {
    it('works exactly the repo_id the run is scoped to, whatever the item or project run recorded', async () => {
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1', 'repo-web']) }).where('id', '=', 'ATL-1').execute();
        const r = await runRepos({ project_id: 'p1', item_id: null, branch: BRANCH, repo_id: 'repo-web' });
        expect(r.workspace).toBeNull();
        expect(r.repos.map((x) => x.repo.id)).toEqual(['repo-web']);
        const viaItem = await runRepos({ project_id: 'p1', item_id: 'ATL-1', branch: BRANCH, repo_id: 'repo-web' });
        expect(viaItem.repos.map((x) => x.repo.id)).toEqual(['repo-web']);
    });
});

describe('runRepos — no recorded repos', () => {
    it('falls back to the project repo when the item or the project-scope run is unknown', async () => {
        const gone = await runRepos({ project_id: 'p1', item_id: 'ATL-404', branch: BRANCH, worktree_path: '/wt/x' });
        expect(gone.repos.map((x) => x.repo.id)).toEqual(['p1']);
        const noRun = await runRepos({ project_id: 'p1', item_id: null, branch: 'atlas/wf/none', worktree_path: '/wt/y' });
        expect(noRun.repos.map((x) => [x.repo.id, x.path])).toEqual([['p1', '/wt/y']]);
    });

    it('computes a single repo checkout path when the run recorded none', async () => {
        const r = await runRepos({ project_id: 'p1', item_id: 'ATL-1', branch: BRANCH });
        expect(r.repos.map((x) => x.path)).toEqual([join(resolve('/ws'), 'worktrees', 'p1', 'atlas__wf__ATL-1')]);
    });

    it('has no repos without a project or a branch', async () => {
        expect(await runRepos({ project_id: null, item_id: 'ATL-1', branch: BRANCH })).toEqual({ repos: [], workspace: null });
        expect(await runRepos({ project_id: 'p1', item_id: 'ATL-1', branch: null })).toEqual({ repos: [], workspace: null });
    });
});

describe('repositoriesMarkdown — sparse input', () => {
    it('prints a dash for a repo with no remote and an empty branch when there is none', () => {
        const md = repositoriesMarkdown(
            [{ repo: { name: 'local', git_url: '', default_branch: 'main' } as never, path: join('ws', 'local') }],
            null,
        );
        expect(md).toContain('on branch ``:');
        expect(md).toContain('| `./local` (first) | - | `main` | - |');
    });
});

describe('testCommandMarkdown', () => {
    it("names a single repo's declared test suite, and says nothing when there is none", () => {
        expect(testCommandMarkdown({ test_command: '  pytest -q\n' })).toBe(
            "\n## Test command\n\nThis repo's declared test suite. Run it from the repo root:\n\n```sh\npytest -q\n```\n"
        );
        expect(testCommandMarkdown({ test_command: null })).toBe('');
        expect(testCommandMarkdown({ test_command: '   ' })).toBe('');
    });
});

describe('taskCheckouts / removeTaskCheckouts', () => {
    async function run(id: string, item: string, branch: string, status: string, worktree_path: string | null) {
        await testDb
            .insertInto('workflow_runs')
            .values({ id, workflow_id: 'wf-1', item_id: item, project_id: 'p1', graph_snapshot: '{"nodes":[],"edges":[]}', branch, status, worktree_path } as never)
            .execute();
    }

    beforeEach(async () => {
        vi.clearAllMocks();
        await testDb.insertInto('workflows').values({ id: 'wf-1', project_id: 'p1', name: 'W', graph: '{"nodes":[],"edges":[]}' } as never).execute();
    });

    it('finds nothing for an unknown Task', async () => {
        expect(await taskCheckouts('ATL-404')).toEqual({ checkouts: [], workspaces: [] });
    });

    it("collects each finished run's and each item's checkout, skipping running runs and items with no branch", async () => {
        await run('r-done', 'ATL-1', 'atlas/wf/done', 'completed', '/wt/done');
        await run('r-live', 'ATL-2', 'atlas/wf/live', 'running', '/wt/live');
        await testDb.updateTable('items').set({ worktree_branch: 'atlas/ATL-1', worktree_path: '/wt/item' } as never).where('id', '=', 'ATL-1').execute();

        const found = await taskCheckouts('ATL-1');

        expect(found.workspaces).toEqual([]);
        expect(found.checkouts.map((c) => [c.repo.id, c.path, c.branch]).sort()).toEqual([
            ['p1', '/wt/done', 'atlas/wf/done'],
            ['p1', '/wt/item', 'atlas/ATL-1'],
        ]);
    });

    it("reports a multi-repo run's workspace once", async () => {
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-web', 'p1']) }).where('id', '=', 'ATL-1').execute();
        await run('r-a', 'ATL-1', BRANCH, 'completed', null);
        await run('r-b', 'ATL-2', BRANCH, 'error', null);

        const found = await taskCheckouts('ATL-1');

        const ws = join(resolve('/ws'), 'worktrees', 'p1', 'ws', 'atlas__wf__ATL-1');
        expect(found.workspaces).toEqual([ws]);
        expect(found.checkouts.map((c) => c.path).sort()).toEqual([join(ws, 'core'), join(ws, 'web')]);
    });

    it('cleans up each checkout on disk, skips the rest, logs warnings and removes the workspaces', async () => {
        const root = mkdtempSync(join(tmpdir(), 'atlas-run-repos-'));
        const present = join(root, 'present');
        const workspace = join(root, 'ws');
        mkdirSync(present);
        mkdirSync(workspace);
        const repo = { id: 'p1', git_path: '/ws/core' } as never;
        cleanup.mockResolvedValueOnce({ warnings: ['branch busy'] } as never);

        await removeTaskCheckouts({
            checkouts: [
                { repo, path: present, branch: 'atlas/a' },
                { repo, path: join(root, 'missing'), branch: 'atlas/b' },
                { repo: { id: 'p1', git_path: '' } as never, path: present, branch: 'atlas/c' },
            ],
            workspaces: [workspace],
        });

        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ worktreePath: present, branch: 'atlas/a', repoGitPath: '/ws/core' }));
        expect(warn).toHaveBeenCalledWith({ path: present, warnings: ['branch busy'] }, '[task-delete] worktree cleanup');
        expect(existsSync(workspace)).toBe(false);
    });

    it('logs nothing when cleanup is clean', async () => {
        const root = mkdtempSync(join(tmpdir(), 'atlas-run-repos-'));
        cleanup.mockResolvedValueOnce({ warnings: [] } as never);
        await removeTaskCheckouts({ checkouts: [{ repo: { id: 'p1', git_path: '/ws/core' } as never, path: root, branch: 'b' }], workspaces: [] });
        expect(warn).not.toHaveBeenCalled();
    });
});
