// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { serverWorkspacePath } from '../config.js';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { db } from '../db/kysely-client.js';
import { projectReposService } from './project-repos.js';
import { projectsService } from './projects.js';
import { SAMPLE_COMMITS } from './test-sample-repo.js';

// The project agent tests run in by default (ADR 0023 amendment).
//
// A test materialises a real Task, which spends a real issue key and appears in
// that project's lists. Running it in the Owner's own project by default puts
// test noise into real work, so tests default here instead: a project named
// "Tests" (prefix TST) with one local sample repo. Picking a real project is
// still one click away when the Owner wants the agent tested against real code.
//
// The sample repo is local-only — no remote, no credential — so nothing a test
// agent does can ever be pushed anywhere.

const execFileAsync = promisify(execFile);

const SAMPLE_REPO_NAME = 'atlas-test-sample';

async function git(cwd: string, args: string[]): Promise<void> {
    await execFileAsync('git', args, { cwd });
}

async function subjects(path: string): Promise<Set<string>> {
    const { stdout } = await execFileAsync('git', ['log', '--format=%s'], { cwd: path });
    return new Set(stdout.split('\n'));
}

/** Create the sample repo on disk, or add the commits a copy from an older Atlas lacks. Returns its path. */
async function ensureSampleRepo(root: string): Promise<string> {
    const path = join(root, SAMPLE_REPO_NAME);
    const isNew = !existsSync(join(path, '.git'));
    if (isNew) {
        mkdirSync(path, { recursive: true });
        await git(path, ['init', '-q', '-b', 'main']);
    }
    const have = isNew ? new Set<string>() : await subjects(path);
    for (const { message, files } of SAMPLE_COMMITS) {
        if (have.has(message)) continue;
        for (const [file, body] of Object.entries(files)) {
            mkdirSync(dirname(join(path, file)), { recursive: true });
            writeFileSync(join(path, file), body);
        }
        await git(path, ['add', '--', ...Object.keys(files)]);
        // An explicit identity: a machine with no global git config would
        // otherwise fail the very first commit.
        await git(path, ['-c', 'user.name=Atlas', '-c', 'user.email=atlas@localhost', 'commit', '-q', '-m', message]);
    }
    return path;
}

/** "TST", or the next free `T..` prefix when the Owner already uses TST. */
async function freePrefix(): Promise<string> {
    for (const candidate of ['TST', 'TSX', 'TSY', 'TSZ', 'TXT']) {
        if ((await projectsService.checkPrefix(candidate)).available) return candidate;
    }
    throw new Error('No free issue prefix for the agent test project (tried TST, TSX, TSY, TSZ, TXT)');
}


async function create(): Promise<string> {
    const existing = await db
        .selectFrom('projects')
        .select('id')
        .where('is_test_sandbox', '=', true)
        .executeTakeFirst();
    const projectId =
        existing?.id ??
        (
            await projectsService.create({
                name: 'Tests',
                issue_key_prefix: await freePrefix(),
                description: 'Where agent tests run by default. Items here are made by test runs.',
            })
        ).id;
    if (!existing) {
        await db.updateTable('projects').set({ is_test_sandbox: true }).where('id', '=', projectId).execute();
    }

    // A project the Owner stripped of its repo gets the sample back: a Task
    // needs at least one repo to be created at all.
    const repos = await projectReposService.list(projectId);
    if (repos.length === 0) {
        const path = await ensureSampleRepo(serverWorkspacePath());
        await projectReposService.insert({
            project_id: projectId,
            name: SAMPLE_REPO_NAME,
            git_url: '',
            git_path: path,
            credential_id: null,
            default_branch: 'main',
        });
    } else if (repos.some((r) => r.git_path === join(serverWorkspacePath(), SAMPLE_REPO_NAME))) {
        await ensureSampleRepo(serverWorkspacePath());
    }
    return projectId;
}

let pending: Promise<string> | null = null;

/**
 * The sandbox project's id, creating it (and its sample repo) on first use.
 *
 * Serialised: "Run all" starts several fixtures at once, and two of them
 * racing here would create two projects.
 */
export function ensureTestProject(): Promise<string> {
    pending ??= create().finally(() => {
        pending = null;
    });
    return pending;
}
