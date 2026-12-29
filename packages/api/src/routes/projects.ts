// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Reply, Req } from '../http/app.js';
import { auditFrom, keyDiff } from '../services/audit.js';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { workflowsService } from '../services/workflows.js';
import { kickWorkflowDispatch, startWorkflowRun } from '../services/workflow-engine.js';
import { ApiError } from '../utils/errors.js';
import { actingUserId, requireOrgAdmin, requireUser } from '../services/principal.js';
import { executionMode } from '../services/runner-exec.js';
import { revealOnRunner } from '../services/runner-local.js';
import { startSetupTest } from '../services/setup-test.js';
import { keepVisible, viewerOf, visibleProjectIds, workScope } from '../services/authz.js';
import { projectsService, PrefixCollisionError } from '../services/projects.js';
import { projectReposService } from '../services/project-repos.js';
import { projectHealth } from '../services/agent-scorecard.js';
import { GenerateAiScaffoldSchema, IssueKeyPrefixSchema, SetupTestSchema } from '@atlas/shared';
import type { IProjectRepo } from '@atlas/shared';
import { serverWorkspacePath } from '../config.js';
import { startClone, injectToken } from '../services/clone-runner.js';
import { startDelete } from '../services/delete-runner.js';
import { startReclone } from '../services/reclone-runner.js';
import { getProjectGitStatus } from '../services/git-status.js';
import { credentialsService } from '../services/credentials.js';
import { providerFor } from '../services/git-providers/index.js';
import { gitAuthHeader } from '../services/git-providers/provider-id.js';
import { projectEnvFileService, repoEnvFileService, UnknownEnvKeyError, type EnvSaveRow } from '../services/project-env-file.js';
import { orgOnlyKeyAfterEnvSave } from '../services/project-setup-runner.js';
import {
    folderExists,
    hasGitDir,
    readFolderOrigin,
    readHead,
    lsRemote,
    normalizeRepoUrl,
} from '../services/git-verify.js';
import {
    CreateProjectSchema,
    CreateProjectRepoSchema,
    UpdateProjectRepoSchema,
    DeleteProjectSchema,
    RecloneProjectSchema,
    UpdateProjectSchema,
} from '@atlas/shared';

/** The Health card's window; its label says "30 d". */
const PROJECT_HEALTH_DAYS = 30;

/** A folder's `remote.origin.url` can carry a token (`https://user:token@host/…`, or `https://token@host/…`). */
function withoutUserinfo(url: string): string {
    try {
        const u = new URL(url);
        // An ssh URL's user (`ssh://git@host/…`) is the account, not a secret.
        if (u.protocol === 'https:' || u.protocol === 'http:') u.username = '';
        u.password = '';
        return u.toString();
    } catch {
        // scp-style `git@host:repo` is not a URL and holds no secret.
        return url;
    }
}

export async function projectsRoutes(app: App) {
    app.get('/api/projects', async (req, reply) =>
        reply.send(keepVisible(await projectsService.list(), await visibleProjectIds(req), (p) => p.id)),
    );

    // Page-scoped variant for the visible /projects table. Defaults to
    // page=1&limit=20; max limit=100. Response shape matches the
    // analytics paged endpoints: { rows, total, page, limit }.
    app.get('/api/projects/paged', async (req, reply) => {
        const q = req.query as { page?: string; limit?: string };
        const page = parseInt(q.page ?? '1', 10) || 1;
        const limit = parseInt(q.limit ?? '20', 10) || 20;
        return reply.send(await projectsService.listPaged({ page, limit }, await visibleProjectIds(req)));
    });

    app.get('/api/projects/task-summary', async (req, reply) =>
        reply.send(keepVisible(await projectsService.taskSummary(await workScope(req)), await visibleProjectIds(req), (r) => r.project_id)),
    );

    app.get('/api/projects/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const project = await projectsService.get(id);
        if (!project) return reply.status(404).send({ error: 'Project not found' });
        return reply.send(project);
    });

    // The Project page's Health card: 30 days of this project's workflow runs,
    // through the same delivery maths as the fleet page (`agent-scorecard.ts`).
    app.get('/api/projects/:id/health', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await projectsService.get(id))) return reply.status(404).send({ error: 'Project not found' });
        const since = new Date(Date.now() - PROJECT_HEALTH_DAYS * 24 * 60 * 60 * 1000).toISOString();
        return reply.send(await projectHealth(id, since, await workScope(req)));
    });

    app.post('/api/projects', async (req, reply) => {
        const body = CreateProjectSchema.parse(req.body);
        try {
            const project = await projectsService.create(body, requireUser(req).id);
            await auditFrom(req, 'project.create', { type: 'project', id: project.id }, { name: project.name });
            return reply.status(201).send(project);
        } catch (err) {
            if (err instanceof PrefixCollisionError) {
                return reply.status(409).send({
                    error: err.message,
                    reason: err.reason,
                    conflict: err.conflict,
                });
            }
            /* v8 ignore next */
            throw err;
        }
    });

    app.get('/api/projects/prefix-available', async (req, reply) => {
        const raw = (req.query as { prefix?: string }).prefix;
        const parsed = IssueKeyPrefixSchema.safeParse(raw);
        if (!parsed.success) {
            return reply.send({ available: false, reason: 'invalid' });
        }
        const result = await projectsService.checkPrefix(parsed.data);
        if (result.available) return reply.send({ available: true });
        return reply.send({
            available: false,
            reason: result.reason,
            conflict: result.conflict,
        });
    });

    // ADR 0018 — every git action is on a repo of the project, not on the
    // project itself.
    async function repoOr404(
        projectId: string,
        repoId: string,
        reply: Reply
    ): Promise<IProjectRepo | null> {
        const repos = await projectReposService.list(projectId).catch(() => null);
        if (!repos) {
            await reply.status(404).send({ error: 'Project not found', kind: 'not_found' });
            return null;
        }
        const repo = repos.find((r) => r.id === repoId);
        if (!repo) {
            await reply.status(404).send({ error: 'Repo not found', kind: 'not_found' });
            return null;
        }
        return repo;
    }

    // "Test setup on my runner": 202 at once, then the output over `dry_run_*` SSE to the caller only.
    app.post('/api/projects/:id/repos/:repoId/setup-test', async (req, reply) => {
        const { id, repoId } = req.params as { id: string; repoId: string };
        const body = SetupTestSchema.parse(req.body ?? {});
        return reply.status(202).send(await startSetupTest(requireUser(req), id, repoId, body.runner_id));
    });

    app.post('/api/projects/:id/repos/:repoId/reveal', async (req, reply) => {
        const { id, repoId } = req.params as { id: string; repoId: string };
        const repo = await repoOr404(id, repoId, reply);
        if (!repo) return reply;
        // `local.rpc reveal`: the clone that matters is on my runner, opened on its machine.
        if (executionMode() === 'runner') {
            const opened = await revealOnRunner(await actingUserId(req), repo.id);
            return reply.send({ ok: true, ...opened });
        }
        // `opened_in` names the app so the toast can say what really happened.
        const opener: { bin: string; opened_in: string } | null =
            process.platform === 'win32'
                ? { bin: 'explorer.exe', opened_in: 'File Explorer' }
                : process.platform === 'darwin'
                  ? { bin: 'open', opened_in: 'Finder' }
                  : process.platform === 'linux'
                    ? { bin: 'xdg-open', opened_in: 'file manager' }
                    : null;
        if (!opener) {
            return reply
                .status(400)
                .send({ error: `Reveal is not supported on ${process.platform}` });
        }
        if (refuseNoServerClone(repo, reply)) return reply;
        // The opener is detached and its exit code is unreliable (explorer.exe
        // exits 1 on success), so check the folder up front.
        if (!folderExists(repo.git_path)) {
            return reply.status(409).send({ error: `Folder not found on disk: ${repo.git_path}` });
        }
        try {
            const child = spawn(opener.bin, [repo.git_path], {
                detached: true,
                stdio: 'ignore',
                windowsHide: false,
            });
            // A missing opener binary surfaces as an async 'error', not a throw.
            await new Promise<void>((resolve, reject) => {
                child.once('spawn', resolve);
                child.once('error', reject);
            });
            child.unref();
            return reply.send({ ok: true, path: repo.git_path, opened_in: opener.opened_in });
        } catch (err) {
            return reply.status(500).send({
                error: err instanceof Error ? err.message : 'Could not open file browser',
            });
        }
    });

    app.post('/api/projects/:id/repos/:repoId/reclone', async (req, reply) => {
        /* v8 ignore next */
        const body = RecloneProjectSchema.parse(req.body ?? {});
        const { id, repoId } = req.params as { id: string; repoId: string };
        const repo = await repoOr404(id, repoId, reply);
        if (!repo) return reply;
        if (refuseNoServerClone(repo, reply)) return reply;
        try {
            const recloneId = await startReclone({
                repoId: repo.id,
                destination: repo.git_path,
                branch: repo.default_branch,
                ...(body.reclone_id ? { recloneId: body.reclone_id } : {}),
            });
            return reply.status(202).send({ reclone_id: recloneId });
        } catch (err) {
            /* v8 ignore next */
            return reply.status(400).send({ error: err instanceof Error ? err.message : 'Could not start reclone' });
        }
    });

    app.get('/api/projects/:id/repos/:repoId/status', async (req, reply) => {
        const { id, repoId } = req.params as { id: string; repoId: string };
        const repo = await repoOr404(id, repoId, reply);
        if (!repo) return reply;
        if (refuseNoServerClone(repo, reply)) return reply;

        try {
            const s = await getProjectGitStatus(repo.git_path, repo.default_branch, repo.credential_id, repo.git_url);
            return reply.send({
                local_head: s.localHead,
                remote_head: s.remoteHead,
                behind: s.behind,
                uncommitted: s.uncommitted,
            });
        } catch (err) {
            /* v8 ignore next */
            return reply.status(500).send({ error: err instanceof Error ? err.message : 'git status failed' });
        }
    });

    app.get('/api/projects/:id/repos/:repoId/head', async (req, reply) => {
        const { id, repoId } = req.params as { id: string; repoId: string };
        const repo = await repoOr404(id, repoId, reply);
        if (!repo) return reply;
        if (!repo.git_path)
            return reply.send({ short_sha: null, subject: null, relative_time: null });
        try {
            const { execFile } = await import('node:child_process');
            const { promisify } = await import('node:util');
            const { parseGitHeadOutput, GIT_HEAD_FORMAT } = await import(
                '../services/git-head.js'
            );
            const exec = promisify(execFile);
            const { stdout } = await exec(
                'git',
                ['-C', repo.git_path, 'log', '-1', `--pretty=format:${GIT_HEAD_FORMAT}`],
                { timeout: 10_000 },
            );
            return reply.send(parseGitHeadOutput(stdout));
        } catch {
            return reply.send({ short_sha: null, subject: null, relative_time: null });
        }
    });

    app.get('/api/projects/folder-origin', async (req, reply) => {
        const { path } = req.query as { path?: string };
        if (!path) return reply.status(400).send({ error: 'path query param required' });
        if (!folderExists(path)) return reply.send({ origin: null });
        if (!hasGitDir(path)) return reply.send({ origin: null });
        const origin = await readFolderOrigin(path);
        return reply.send({ origin: origin && withoutUserinfo(origin) });
    });

    // Folder → git → not already registered → origin matches → credential can
    // reach the remote. Shared by connecting a project and adding a repo to one.
    async function checkLocalClone(body: { folder_path: string; repo_url: string; credential_id: string }) {
        const checks = {
            folder_exists: folderExists(body.folder_path),
            has_git: false,
            origin_matches: false,
            ls_remote_ok: false,
        };
        if (!checks.folder_exists) return { error: { ok: false, checks, error_kind: 'missing_folder' } };
        checks.has_git = hasGitDir(body.folder_path);
        if (!checks.has_git) return { error: { ok: false, checks, error_kind: 'not_git' } };

        const existing = await projectReposService.ownerOfPath(body.folder_path);
        if (existing) {
            return {
                error: {
                    ok: false,
                    checks: { ...checks, origin_matches: true, ls_remote_ok: true },
                    error_kind: 'already_registered',
                    existing_project: { id: existing.id, name: existing.name },
                },
            };
        }

        const folderOrigin = await readFolderOrigin(body.folder_path);
        checks.origin_matches =
            !!folderOrigin && normalizeRepoUrl(folderOrigin) === normalizeRepoUrl(body.repo_url);
        if (!checks.origin_matches) {
            const head = await readHead(body.folder_path);
            return {
                error: {
                    ok: false,
                    checks,
                    folder_origin: folderOrigin && withoutUserinfo(folderOrigin),
                    head_branch: head?.branch ?? null,
                    head_sha: head?.sha ?? null,
                    error_kind: 'origin_mismatch',
                },
            };
        }

        const reach = await reachRemote(body);
        checks.ls_remote_ok = reach === null;
        if (reach) return { error: { ok: false, checks, error_kind: reach } };

        return { checks, head: await readHead(body.folder_path) };
    }

    // `git ls-remote` with the credential: null when it can read the repo. Connect and link both ask it.
    async function reachRemote(body: { repo_url: string; credential_id: string }): Promise<'credential_missing' | 'auth_failed' | null> {
        const cred = await credentialsService.get(body.credential_id);
        if (!cred) return 'credential_missing';
        let token: string;
        try {
            token = await credentialsService.getToken(body.credential_id);
        } catch {
            return 'credential_missing';
        }
        // A Bearer header (Bitbucket Data Center) has no URL-userinfo form: lsRemote writes it for the plain URL.
        const header = gitAuthHeader(cred.host, cred.username, token, cred.label);
        const ok = header.startsWith('AUTHORIZATION: basic ')
            ? await lsRemote(injectToken(body.repo_url, cred.username, token))
            : await lsRemote(body.repo_url, header);
        return ok ? null : 'auth_failed';
    }

    // A linked repo (git_path '') has no folder on the server: the server-side git routes below refuse it
    // rather than run git in the API's own working directory (`git -C ''` is the cwd).
    function refuseNoServerClone(repo: IProjectRepo, reply: Reply): boolean {
        if (repo.git_path) return false;
        void reply.status(409).send({
            error: `${repo.name} has no clone on the server: it is linked, and each runner clones it on its own machine.`,
            kind: 'conflict',
        });
        return true;
    }

    // ADR 0018 — a project's repos, all equal; none is primary.
    app.get('/api/repos', async (req, reply) => {
        return reply.send(keepVisible(await projectReposService.listAll(), await visibleProjectIds(req), (r) => r.project_id));
    });

    app.get('/api/projects/:id/repos', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send(await projectReposService.list(id));
    });

    app.post('/api/projects/:id/repos', async (req, reply) => {
        const { id } = req.params as { id: string };
        const body = CreateProjectRepoSchema.parse(req.body);
        providerFor(body.repo_url).assertRepoUrl(body.repo_url);
        const { orgAdmin } = await viewerOf(req);
        // Connect probes a folder on the API host, as folder-origin does.
        if (body.mode === 'connect' && !orgAdmin) throw new ApiError('forbidden', 'Only an org admin can connect a folder on the server', 403);
        await projectReposService.assertCredentialFits(body.credential_id, body.repo_url, orgAdmin);
        await projectReposService.assertNameFree(id, body.name);
        if (body.mode === 'link') {
            const reach = await reachRemote(body);
            if (reach) {
                const message =
                    reach === 'credential_missing'
                        ? 'That credential is gone or cannot mint a token. Pick another in Admin → Service credentials.'
                        : `The credential cannot read ${body.repo_url}. Check the URL and that the token can read this repository.`;
                return reply.status(400).send({ error: message, kind: 'validation_error', error_kind: reach });
            }
            const repo = await projectReposService.insert({
                project_id: id,
                name: body.name,
                git_url: body.repo_url,
                git_path: '',
                credential_id: body.credential_id,
                default_branch: body.default_branch,
            });
            await credentialsService.markUsed(body.credential_id);
            await auditFrom(req, 'repo.add', { type: 'project', id }, { repo_id: repo.id, name: body.name, mode: 'link' });
            return reply.status(201).send(repo);
        }
        if (body.mode === 'connect') {
            const verified = await checkLocalClone(body);
            if ('error' in verified) return reply.status(400).send(verified.error);
            const repo = await projectReposService.insert({
                project_id: id,
                name: body.name,
                git_url: body.repo_url,
                git_path: body.folder_path,
                credential_id: body.credential_id,
                default_branch: verified.head?.branch ?? 'main',
            });
            await credentialsService.markUsed(body.credential_id);
            await auditFrom(req, 'repo.add', { type: 'project', id }, { repo_id: repo.id, name: body.name, mode: 'connect' });
            return reply.status(201).send(repo);
        }
        const project = await projectsService.get(id);
        /* v8 ignore next -- assertNameFree already 404s a missing project */
        if (!project) return reply.status(404).send({ error: 'Project not found' });
        // F-009 — see `repoFolderName`: skips the project prefix when the
        // repo name already carries it. Both parts are slugs, so the folder
        // can't escape the workspace.
        const destination = join(
            serverWorkspacePath(),
            projectReposService.repoFolderName(project.name, body.name),
        );
        // A removed repo leaves its folder behind; say so instead of git's raw "fatal: already exists".
        if (existsSync(destination) && readdirSync(destination).length > 0) {
            throw new ApiError(
                'conflict',
                `${destination} already exists. Link it with Advanced → Use existing folder, or delete the folder and clone again.`,
                409,
            );
        }
        const cloneId = await startClone(
            {
                repo_url: body.repo_url,
                credential_id: body.credential_id,
                project_name: project.name,
                issue_key_prefix: project.issue_key_prefix,
                default_branch: body.default_branch,
                destination,
                clone_id: body.clone_id,
                scope: { projectId: id },
            },
            async (clone) => ({
                repo: await projectReposService.insert({
                    project_id: id,
                    name: body.name,
                    ...clone,
                    credential_id: body.credential_id,
                    default_branch: body.default_branch,
                }),
            })
        );
        await auditFrom(req, 'repo.add', { type: 'project', id }, { name: body.name, mode: 'clone', clone_id: cloneId });
        return reply.status(202).send({ clone_id: cloneId, destination });
    });

    app.patch('/api/projects/:id/repos/:repoId', async (req, reply) => {
        const { id, repoId } = req.params as { id: string; repoId: string };
        const body = UpdateProjectRepoSchema.parse(req.body);
        return reply.send(await projectReposService.update(id, repoId, body, (await viewerOf(req)).orgAdmin));
    });

    app.delete('/api/projects/:id/repos/:repoId', async (req, reply) => {
        const { id, repoId } = req.params as { id: string; repoId: string };
        await projectReposService.remove(id, repoId);
        await auditFrom(req, 'repo.remove', { type: 'project', id }, { repo_id: repoId });
        return reply.status(204).send();
    });

    app.post('/api/projects/:id/delete', async (req, reply) => {
        const { id } = req.params as { id: string };
        const body = DeleteProjectSchema.parse(req.body);
        const project = await projectsService.get(id);
        if (!project) return reply.status(404).send({ error: 'Project not found' });
        if (body.mode === 'purge' && body.confirm_name !== project.name) {
            return reply.status(400).send({ error: 'Project name confirmation does not match' });
        }
        try {
            const deleteId = startDelete({
                projectId: id,
                mode: body.mode,
                ...(body.delete_id ? { deleteId: body.delete_id } : {}),
            });
            return reply.status(202).send({ delete_id: deleteId });
        } catch (err) {
            /* v8 ignore next */
            return reply.status(400).send({ error: err instanceof Error ? err.message : 'Could not start delete' });
        }
    });

    app.patch('/api/projects/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const before = await projectsService.get(id);
        if (!before) return reply.status(404).send({ error: 'Project not found' });
        const body = UpdateProjectSchema.parse(req.body);
        // A shared runner runs every project it serves as one OS user, so the org opens a project to it, not the project.
        if (body.shared_runners !== undefined) requireOrgAdmin(req);
        const project = await projectsService.update(id, body);
        if (body.team_id !== undefined && body.team_id !== before.team_id) {
            await auditFrom(req, 'project.team', { type: 'project', id }, { from: before.team_id, to: project.team_id });
        }
        if (body.shared_runners !== undefined && body.shared_runners !== before.shared_runners) {
            await auditFrom(req, 'project.shared_runners', { type: 'project', id }, { from: before.shared_runners, to: project.shared_runners });
            void kickWorkflowDispatch('project_updated');
        }
        // Dropping a required tool can start a Task that was waiting for a runner with it.
        if (body.required_tools !== undefined && JSON.stringify(body.required_tools) !== JSON.stringify(before.required_tools)) {
            // Audited: a new requirement can hold every Task of the project (review M10).
            await auditFrom(req, 'project.required_tools', { type: 'project', id }, { from: before.required_tools, to: project.required_tools });
            void kickWorkflowDispatch('project_updated');
        }
        return reply.send(project);
    });

    app.delete('/api/projects/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await projectsService.get(id))) return reply.status(404).send({ error: 'Project not found' });
        await projectsService.delete(id);
        await auditFrom(req, 'project.delete', { type: 'project', id });
        return reply.status(204).send();
    });

    // Theme 09b — AI-Readiness Agent trigger. Spawns a project-scope
    // agent run that generates the seven scaffolding files on a fresh
    // branch + pushes + opens a PR via `gh`. Owner reviews on GitHub
    // and merges. Token-gated; preconditions checked explicitly so
    // the UI can surface clear failure messages.
    app.post(
        '/api/projects/:id/generate-ai-scaffold',
        async (req, reply) => {
            const { id } = req.params as { id: string };
            const project = await projectsService.get(id);
            if (!project) return reply.status(404).send({ error: 'Project not found' });
            // ADR 0018 — the scaffold reads a checkout, so it runs on a repo.
            // The body may name one; otherwise the project's first repo.
            const body = GenerateAiScaffoldSchema.parse(req.body ?? {});
            const repos = await projectReposService.list(id);
            const repo = body.repo_id ? repos.find((r) => r.id === body.repo_id) : repos[0];
            if (!repo) {
                return reply.status(409).send({
                    error: 'Project has no repo',
                    detail: 'Add a repo to this project before generating AI scaffold.',
                });
            }
            if (repo.clone_status !== 'ready') {
                return reply.status(409).send({
                    error: 'Repo is not cloned yet',
                    detail: `clone_status='${repo.clone_status}'. Wait for the clone to finish before generating AI scaffold.`,
                });
            }
            if (!repo.credential_id) {
                return reply.status(409).send({
                    error: 'Repo has no credential attached',
                    detail: 'Attach a credential before generating AI scaffold — git push needs it.',
                });
            }
            try {
                // ADR 0014 — the scaffold is the project's AI Readiness
                // workflow (worktree + push + PR), created from the starter
                // template on first use.
                const templateName = workflowsService.listTemplates().find((t) => t.id === 'ai-readiness')?.name;
                const existing = (await workflowsService.list(id)).find((w) => w.name === templateName);
                const workflow = existing ?? (await workflowsService.createFromTemplate('ai-readiness', id));
                const runId = await startWorkflowRun(workflow.id, null, undefined, {
                    repoIds: [repo.id],
                    startedByUserId: req.principal?.kind === 'user' ? req.principal.user.id : null,
                });
                await auditFrom(req, 'workflow.start', { type: 'workflow_run', id: runId }, { workflow_id: workflow.id, item_id: null });
                return reply.status(202).send({ run_id: runId, workflow_id: workflow.id });
            } catch (err) {
                // An ApiError carries its own status; it is not a spawn failure.
                if (err instanceof ApiError) throw err;
                return reply.status(500).send({
                    error: 'Failed to spawn AI-readiness run',
                    detail: (err as Error).message,
                });
            }
        },
    );

    // Project tier (`project_env_vars`) and repo tier (`repo_env_vars`, ADR
    // 0036 amendment) share these handlers. Lists are metadata only; a value
    // leaves only through the reveal route, which logs and audits it.
    type EnvStore = typeof projectEnvFileService;
    type EnvScope = { store: EnvStore; ownerId: string; projectId: string; meta: Record<string, string> };

    async function projectEnvScope(id: string, reply: Reply): Promise<EnvScope | null> {
        const project = await projectsService.get(id);
        if (!project) {
            await reply.status(404).send({ error: 'Project not found' });
            return null;
        }
        return { store: projectEnvFileService, ownerId: project.id, projectId: project.id, meta: { scope: 'project' } };
    }

    async function repoEnvScope(id: string, repoId: string, reply: Reply): Promise<EnvScope | null> {
        // Only this project's repo: its secrets are admin(P)-gated on this project's id.
        const repo = await repoOr404(id, repoId, reply);
        if (!repo) return null;
        return { store: repoEnvFileService, ownerId: repo.id, projectId: id, meta: { scope: 'repo', repo_id: repo.id } };
    }

    async function revealEnv(req: Req, reply: Reply, scope: EnvScope, key: string) {
        if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
            return reply.status(400).send({
                error: `Invalid key "${key}" — must be UPPER_SNAKE_CASE`,
                kind: 'validation_error',
            });
        }
        const value = await scope.store.dbRevealOne(scope.ownerId, key);
        if (value === null) {
            return reply.status(404).send({ error: 'Secret not found' });
        }
        req.log.info({ tag: 'secret_reveal', ...scope.meta, project_id: scope.projectId, key }, 'secret revealed');
        await auditFrom(req, 'secret.reveal', { type: 'project', id: scope.projectId }, { ...scope.meta, key });
        return reply.send({ key, value });
    }

    async function saveEnv(req: Req, reply: Reply, scope: EnvScope) {
        const raw = req.body as { vars?: unknown };
        if (!raw || !Array.isArray(raw.vars)) {
            return reply.status(400).send({ error: 'Expected { vars: Array<{key,value}> }' });
        }
        const KEY_RE = /^[A-Z][A-Z0-9_]*$/;
        const seen = new Set<string>();
        const next: EnvSaveRow[] = [];
        for (const item of raw.vars) {
            const v = item as { key?: unknown; value?: unknown; keep?: unknown };
            const hasValue = typeof v.value === 'string';
            const hasKeep = typeof v.keep === 'string';
            if (typeof v.key !== 'string' || hasValue === hasKeep) {
                return reply
                    .status(400)
                    .send({ error: 'Each row must have a string key and exactly one of value or keep' });
            }
            if (!KEY_RE.test(v.key)) {
                return reply
                    .status(400)
                    .send({ error: `Invalid key "${v.key}" — must be UPPER_SNAKE_CASE` });
            }
            if (seen.has(v.key)) {
                return reply.status(400).send({ error: `Duplicate key "${v.key}"` });
            }
            seen.add(v.key);
            next.push(hasKeep ? { key: v.key, keep: v.keep as string } : { key: v.key, value: v.value as string });
        }

        if (!(await viewerOf(req)).orgAdmin) {
            const repoId = scope.store === repoEnvFileService ? scope.ownerId : null;
            const key = await orgOnlyKeyAfterEnvSave(scope.projectId, repoId, next.map((r) => r.key));
            if (key) {
                throw new ApiError(
                    'forbidden',
                    `\${variable.${key}} in a setup script would then read the org shared secret: only an org admin can make that change. Keep ${key} in this project's or repo's secrets, or remove it from the setup script first.`,
                    403,
                );
            }
        }
        const before = await scope.store.dbList(scope.ownerId);
        const oldValue = new Map(before.map((v) => [v.key, v.value]));
        try {
            await scope.store.dbUpsert(scope.ownerId, next);
        } catch (err) {
            if (err instanceof UnknownEnvKeyError) return reply.status(400).send({ error: err.message });
            /* v8 ignore next 3 */
            return reply
                .status(500)
                .send({
                    error: err instanceof Error ? err.message : 'Could not save project secrets',
                });
        }
        // dbUpsert refused any keep of an unknown key above, so each one has a stored value.
        const after = next.map((r) => ('keep' in r ? { key: r.key, value: oldValue.get(r.keep)! } : r));
        await auditFrom(req, 'secret.update', { type: 'project', id: scope.projectId }, { ...scope.meta, ...keyDiff(before, after) });
        return reply.send({ vars: await scope.store.dbListMetadata(scope.ownerId) });
    }

    app.get('/api/projects/:id/env', async (req, reply) => {
        const { id } = req.params as { id: string };
        const scope = await projectEnvScope(id, reply);
        if (!scope) return reply;
        return reply.send({ vars: await scope.store.dbListMetadata(scope.ownerId) });
    });

    app.get('/api/projects/:id/env/:key/value', async (req, reply) => {
        const { id, key } = req.params as { id: string; key: string };
        const scope = await projectEnvScope(id, reply);
        if (!scope) return reply;
        return revealEnv(req, reply, scope, key);
    });

    app.put('/api/projects/:id/env', async (req, reply) => {
        const { id } = req.params as { id: string };
        const scope = await projectEnvScope(id, reply);
        if (!scope) return reply;
        return saveEnv(req, reply, scope);
    });

    app.get('/api/projects/:id/repos/:repoId/env', async (req, reply) => {
        const { id, repoId } = req.params as { id: string; repoId: string };
        const scope = await repoEnvScope(id, repoId, reply);
        if (!scope) return reply;
        return reply.send({ vars: await scope.store.dbListMetadata(scope.ownerId) });
    });

    app.get('/api/projects/:id/repos/:repoId/env/:key/value', async (req, reply) => {
        const { id, repoId, key } = req.params as { id: string; repoId: string; key: string };
        const scope = await repoEnvScope(id, repoId, reply);
        if (!scope) return reply;
        return revealEnv(req, reply, scope, key);
    });

    app.put('/api/projects/:id/repos/:repoId/env', async (req, reply) => {
        const { id, repoId } = req.params as { id: string; repoId: string };
        const scope = await repoEnvScope(id, repoId, reply);
        if (!scope) return reply;
        return saveEnv(req, reply, scope);
    });
}
