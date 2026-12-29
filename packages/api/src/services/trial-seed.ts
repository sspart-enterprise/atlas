// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { IWorkflowGraph } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { serverWorkspacePath } from '../config.js';
import { projectsService } from './projects.js';
import { tasksService } from './tasks.js';
import { workflowsService } from './workflows.js';
import { kickWorkflowDispatch } from './workflow-engine.js';

const exec = promisify(execFile);
const SAMPLE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'trial', 'sample');
const PREFIX = 'TRY';

const TASKS = [
    {
        title: 'Add a subtract function',
        description: 'Add `subtract(a, b)` to sum.js with a test. This Task is already queued: open it to watch the run.',
    },
    {
        title: 'Reject non-numeric input',
        description:
            'sum() should throw a TypeError when either argument is not a number. Queue this one yourself: pick the Quick change workflow on the right.',
    },
    { title: 'Document the module in the README', description: 'Describe sum.js in README.md. Queue this one yourself too.' },
];

async function git(...args: string[]): Promise<void> {
    await exec('git', args, { windowsHide: true });
}

// A bare origin and a clone that has pushed one commit, so the worktree code
// can fetch and branch from `origin/main` with no network.
async function sampleRepo(): Promise<string> {
    const dir = join(serverWorkspacePath(), 'trial');
    const origin = join(dir, 'sample-origin.git');
    const clone = join(dir, 'sample');
    await mkdir(dir, { recursive: true });
    await git('init', '--bare', '-b', 'main', origin);
    await git('clone', origin, clone);
    // A clone of an empty repo names its unborn branch after the local
    // init.defaultBranch, which may not be main.
    await git('-C', clone, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    await git('-C', clone, 'config', 'user.name', 'Atlas Trial');
    await git('-C', clone, 'config', 'user.email', 'trial@atlas.local');
    await git('-C', clone, 'config', 'commit.gpgsign', 'false');
    await cp(SAMPLE_DIR, clone, { recursive: true });
    await git('-C', clone, 'add', '-A');
    await git('-C', clone, 'commit', '-m', 'Sample project');
    await git('-C', clone, 'push', '-u', 'origin', 'main');
    return clone;
}

/**
 * Trial mode's demo data, seeded when /setup completes: a project on a local
 * sample repo, the Quick change workflow (tests run with `node --test`, no
 * push or PR) and three Ready Tasks, the first one queued so a run starts at once.
 * Does nothing if the trial project already exists.
 */
export async function seedTrial(adminUserId: string): Promise<void> {
    const existing = await db.selectFrom('projects').select('id').where('issue_key_prefix', '=', PREFIX).executeTakeFirst();
    if (existing) return;

    const { project } = await projectsService.createFromClone({
        name: 'Trial project',
        issue_key_prefix: PREFIX,
        git_url: '',
        git_path: await sampleRepo(),
        credential_id: null,
        default_branch: 'main',
        description: 'Demo data for the Atlas trial. Agent output is simulated.',
    });

    const workflow = await workflowsService.createFromTemplate('quick', project.id);
    const graph: IWorkflowGraph = {
        ...workflow.graph,
        nodes: workflow.graph.nodes.map((n) => (n.id === 'check-tests' ? { ...n, command: 'node --test' } : n)),
    };
    await workflowsService.update(workflow.id, { push_code: false, raises_pr: false, status: 'active', graph });

    for (const [i, t] of TASKS.entries()) {
        const task = await tasksService.create({ project_id: project.id, ...t, owner_user_id: adminUserId });
        if (i === 0) await workflowsService.setItemWorkflow(task.id, workflow.id);
        else await tasksService.transition(task.id, 'ready');
    }
    await kickWorkflowDispatch('trial_seed');
}
