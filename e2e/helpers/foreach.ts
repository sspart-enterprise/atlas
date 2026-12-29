// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, type APIRequestContext } from '@playwright/test';
import { API, apiGet, apiPost } from './api.js';
import { sql } from './db.js';
import { createProject, deleteProject, insertRepo } from './projects.js';
import { fakeGithubClone, fakeGithubCredential, removeFakeGithubRepo } from './fake-github.js';

// For-each, Condition, HTTP and Extract specs (ADR 0059): a throwaway project
// whose repos are local clones of fake GitHub repos (helpers/fake-github.ts),
// so End's push lands in a local bare repo and its PR goes to the fake `gh`.
// Workflows are made over the API with hand-placed graphs; runs are watched
// over the API and on the run page.

export interface RepoSpec {
    /** Repo name; also the fake GitHub repo's name, so keep it unique per spec. */
    name: string;
    /** Extra files committed on main, path → content. */
    files?: Record<string, string>;
}

export interface ForeachProject {
    id: string;
    prefix: string;
    credentialId: string;
    repos: Array<{ id: string; name: string; clone: string; url: string }>;
}

/** A scratch dir per spec (removed by `dropForeachProject`). */
export const scratchDir = (prefix: string): string => join(tmpdir(), 'atlas-e2e-fixtures', `fe-${prefix.toLowerCase()}`);

/** Commit `files` on main of a clone and push them to its fake GitHub bare repo. */
function commitFiles(name: string, clone: string, files: Record<string, string>): void {
    for (const [path, body] of Object.entries(files)) {
        mkdirSync(dirname(join(clone, path)), { recursive: true });
        writeFileSync(join(clone, path), body);
    }
    const git = (...args: string[]) => execFileSync('git', args, { cwd: clone, stdio: 'pipe' });
    git('add', '-A');
    git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture files');
    // The clone's origin reads as the GitHub URL; push to the bare repo behind it.
    const bare = join(tmpdir(), 'atlas-e2e-github', 'atlas-e2e', `${name}.git`);
    git('push', bare, 'HEAD:main');
}

/** A project (prefix `prefix`) with one ready repo per spec, each a clone of a fake GitHub repo with a credential. */
export async function makeForeachProject(request: APIRequestContext, prefix: string, specs: RepoSpec[]): Promise<ForeachProject> {
    await dropForeachProject(request, prefix, specs.map((s) => s.name));
    const project = await createProject(request, `ForEach ${prefix}`, prefix, 'For-each e2e');
    const credentialId = await fakeGithubCredential(request, `e2e-${prefix.toLowerCase()}`);
    const root = scratchDir(prefix);
    mkdirSync(root, { recursive: true });
    const repos = specs.map((s, i) => {
        const clone = join(root, s.name);
        const url = fakeGithubClone(s.name, clone);
        if (s.files && Object.keys(s.files).length > 0) commitFiles(s.name, clone, s.files);
        const id = `${project.id}-${s.name}`;
        insertRepo(project.id, { id, name: s.name, git_path: clone, git_url: url, credential_id: credentialId, position: i });
        return { id, name: s.name, clone, url };
    });
    return { id: project.id, prefix, credentialId, repos };
}

/** Remove a For-each spec's project, runs, workflows, credential, fake repos and scratch dir. */
export async function dropForeachProject(request: APIRequestContext, prefix: string, repoNames: string[]): Promise<void> {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = '${prefix}'`)) {
        sql(`DELETE FROM workflow_runs WHERE project_id = '${id}'`);
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) await request.delete(`${API}/api/workflows/${wf}`);
        await deleteProject(request, id ?? '');
    }
    for (const [id] of sql(`SELECT id FROM credentials WHERE label = 'e2e-${prefix.toLowerCase()}'`)) await request.delete(`${API}/api/credentials/${id}`);
    for (const n of repoNames) removeFakeGithubRepo(n);
    rmSync(scratchDir(prefix), { recursive: true, force: true, maxRetries: 10 });
}

type GraphNode = Record<string, unknown> & { id: string; type: string };
type GraphEdge = { source: string; target: string; kind?: 'pass' | 'fail' };

/** A graph from nodes and edges, laid out top to bottom. */
export function graphOf(nodes: GraphNode[], edges: GraphEdge[]) {
    return {
        nodes: nodes.map((n, i) => ({ ...n, position: { x: 0, y: i * 130 } })),
        edges: edges.map((e, i) => ({ id: `e-${i}`, source: e.source, target: e.target, kind: e.kind ?? 'pass' })),
    };
}

export interface WorkflowBody {
    name: string;
    project_id: string;
    input_kind: 'item' | 'none' | 'repo';
    graph: ReturnType<typeof graphOf>;
    push_code?: boolean;
    raises_pr?: boolean;
    use_worktree?: boolean;
    max_loops?: number;
}

export function createWf(request: APIRequestContext, b: WorkflowBody) {
    return apiPost<{ id: string; name: string }>(request, '/api/workflows', {
        status: 'active',
        trigger: 'manual',
        use_worktree: b.input_kind !== 'none',
        push_code: false,
        raises_pr: false,
        ...b,
    });
}

export interface RunDetail {
    id: string;
    status: string;
    result: 'skipped' | null;
    park_reason: string | null;
    park_kind?: string | null;
    current_node_id: string | null;
    parked_node_id?: string | null;
    branch: string | null;
    pr_url: string | null;
    vars: Record<string, string>;
    worktree_path: string | null;
    foreach: Array<{ node_id: string; total: number; completed: number; skipped: number; running: number; needs_attention: number; cancelled: number; pending: number; waiting_reason?: string }>;
    repo_children: Array<{ id: string; workflow_id: string; repo_id: string | null; repo_name: string | null; status: string; result: 'skipped' | null; superseded_at: string | null; pr_url: string | null; branch: string | null }>;
}

export const getRun = (request: APIRequestContext, id: string) => apiGet<RunDetail>(request, `/api/workflow-runs/${id}`);

/** Start a run of a workflow that takes no item (a project run). */
export async function startProjectRun(request: APIRequestContext, workflowId: string): Promise<string> {
    return (await apiPost<{ run_id: string }>(request, `/api/workflows/${workflowId}/runs`, {})).run_id;
}

/** Poll a run until `pick` of it equals `want`. */
export async function waitRun<T>(request: APIRequestContext, id: string, pick: (r: RunDetail) => T, want: T, timeout = 90_000): Promise<RunDetail> {
    await expect.poll(async () => pick(await getRun(request, id)), { timeout, intervals: [500, 1_000] }).toEqual(want);
    return getRun(request, id);
}

/** `status:park_reason` — one string, so a failed poll says why the run parked. */
export const statusOf = (r: RunDetail): string => `${r.status}${r.park_reason ? `: ${r.park_reason}` : ''}`;

/** The live (not superseded) child per repo name. */
export function liveChildren(r: RunDetail): Record<string, RunDetail['repo_children'][number]> {
    return Object.fromEntries(r.repo_children.filter((c) => !c.superseded_at).map((c) => [c.repo_name ?? c.repo_id ?? '?', c]));
}
