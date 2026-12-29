// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Theme 13 — tiny wrapper that invokes the api seed module. Spawned
// by `e2e/global-setup.ts` with DATABASE_URL pointing at atlas_e2e
// so the seed runs against the e2e DB (not the dev DB). Also sets the
// org's interim workspace folder (org_settings, Atlas Enterprise P0);
// global-setup then completes /setup as the break-glass admin.

import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSeed } from '../../packages/api/src/db/seed.js';
import { db } from '../../packages/api/src/db/kysely-client.js';
import {
    marketplaceService,
    MarketplaceSlugTakenError,
} from '../../packages/api/src/services/marketplace.js';
import {
    SEEDED_CLOSED_SESSION_ID,
    SEEDED_HISTORY_AGE_DAYS,
    SEEDED_PAUSED_SESSION_ID,
    SEEDED_RUN_ID,
} from './seed-ids.js';

await runSeed();

// W5 — install PO Writer from the marketplace so the /agents page is
// non-empty and the agents.spec.ts assertions ("shows the seeded PO Writer
// agent card", "clicking an agent card navigates to its detail page") have
// something to find. runSeed() only syncs the marketplace catalog; agents
// are installed via the legitimate marketplace install path (never by
// writing directly to the agents table).
//
// Idempotent: MarketplaceSlugTakenError means the agent is already
// installed (e.g. a re-run against a DB that survived a previous seed).
try {
    await marketplaceService.install('agent-po-writer');
} catch (err) {
    if (!(err instanceof MarketplaceSlugTakenError)) throw err;
}

// 2026-06-22 — Terminal v1 fixture. The Playwright spec at
// `e2e/pages/terminal.spec.ts` drives a real cli-session lifecycle
// (Start → Pause → Resume → Stop) which requires:
//
//   * a repo row with a usable `git_path` (ADR 0018 — a project has no
//     folder of its own; its repos do)
//   * that git_path to be a clone of a remote that accepts push (so
//     Stop's push-and-cleanup step doesn't strand the worktree)
//
// We provision both on disk under tmpdir/atlas-e2e-fixtures: a
// bare repo plays origin, a working clone is what `projects.git_path`
// points at. Wipe-and-recreate every seed so reruns are hermetic.
// The Atlas worktrees the Terminal route creates land alongside as
// `<E2E_FIX_DIR>/worktrees/<projectId>/…` and get wiped with the dir.
// E2E_FIXTURE_DIR: a second stack (flows/workflow-setup-ai.spec.ts) seeds its
// own copy so it never wipes the main stack's clone mid-suite.
const E2E_FIX_DIR = process.env['E2E_FIXTURE_DIR'] ?? join(tmpdir(), 'atlas-e2e-fixtures');
const BARE_REPO = join(E2E_FIX_DIR, 'remote.git');
const CLONE_PATH = join(E2E_FIX_DIR, 'project');
const PROJECT_ID = 'e2e-terminal-project';

if (existsSync(E2E_FIX_DIR)) {
    rmSync(E2E_FIX_DIR, { recursive: true, force: true });
}
mkdirSync(E2E_FIX_DIR, { recursive: true });

const gitOpts = { stdio: 'pipe' as const };
execFileSync('git', ['init', '--bare', '-b', 'main', BARE_REPO], gitOpts);
execFileSync('git', ['clone', BARE_REPO, CLONE_PATH], gitOpts);
execFileSync('git', ['-C', CLONE_PATH, 'config', 'user.email', 'e2e@atlas.local'], gitOpts);
execFileSync('git', ['-C', CLONE_PATH, 'config', 'user.name', 'Atlas E2E Bot'], gitOpts);
execFileSync('git', ['-C', CLONE_PATH, 'config', 'commit.gpgsign', 'false'], gitOpts);
writeFileSync(join(CLONE_PATH, 'README.md'), '# Atlas e2e fixture project\n', 'utf8');
execFileSync('git', ['-C', CLONE_PATH, 'add', 'README.md'], gitOpts);
execFileSync('git', ['-C', CLONE_PATH, 'commit', '-m', 'init'], gitOpts);
execFileSync('git', ['-C', CLONE_PATH, 'push', '-u', 'origin', 'main'], gitOpts);

await db
    .insertInto('projects')
    .values({
        id: PROJECT_ID,
        name: 'E2E Terminal',
        issue_key_prefix: 'ETM',
        description: 'Hermetic fixture project for the Terminal Playwright spec.',
    })
    .execute();
await db
    .insertInto('project_issue_counters')
    .values({ project_id: PROJECT_ID, last_seq: 0 })
    .execute();
// ADR 0018 — the project's repo carries its id, exactly as migration 045
// leaves a project that predates the change.
await db
    .insertInto('project_repos')
    .values({
        id: PROJECT_ID,
        project_id: PROJECT_ID,
        name: 'project',
        git_path: CLONE_PATH,
        git_url: '',
        default_branch: 'main',
        clone_status: 'ready',
        position: 0,
    })
    .execute();

// Seed one Task (Terminal v2 item-linkage spec picks it from the Start
// Session dialog's Item Autocomplete) and one Sub-task under it, so the
// Task / Sub-task detail specs and the dup-fetch + perf audits always have
// a row to open.
await db
    .insertInto('items')
    .values([
        {
            id: 'ETM-1',
            type: 'task',
            project_id: PROJECT_ID,
            title: 'E2E linked task',
            description: 'Used by the Terminal v2 item-linkage Playwright spec.',
            status: 'in_progress',
            priority: 'normal',
        },
        {
            id: 'ETM-2',
            type: 'sub_task',
            parent_id: 'ETM-1',
            parent_type: 'task',
            project_id: PROJECT_ID,
            title: 'E2E seeded sub-task',
            description: 'Seeded sub-task of ETM-1.',
            status: 'draft',
            priority: 'normal',
        },
    ])
    .execute();
await db
    .updateTable('project_issue_counters')
    .set({ last_seq: 2 })
    .where('project_id', '=', PROJECT_ID)
    .execute();

// History rows, so the run-detail, Terminal session/history and Stop-modal
// specs run instead of skipping. Rows only: starting a real run or session
// here would spawn a CLI. The finished run and the closed session are dated
// SEEDED_HISTORY_AGE_DAYS back so analytics-base-seed.spec.ts stays empty.
// Terminal sessions are personal (`user_id`); global-setup hands them to the
// admin once /setup has created one.
const old = new Date(Date.now() - SEEDED_HISTORY_AGE_DAYS * 86_400_000);
const at = (minutes: number) => new Date(old.getTime() + minutes * 60_000).toISOString();
const poWriter = await db
    .selectFrom('agents')
    .select(['cli', 'model'])
    .where('id', '=', 'agent-po-writer')
    .executeTakeFirstOrThrow();
await db
    .insertInto('agent_runs')
    .values({
        id: SEEDED_RUN_ID,
        agent_id: 'agent-po-writer',
        status: 'completed',
        cli: poWriter.cli,
        model: poWriter.model,
        prompt_snapshot: 'Draft acceptance criteria for the CSV export.',
        // Claude stream-json, as a real run stores it.
        output_text: [
            { type: 'system', subtype: 'init', session_id: 'e2e-seed', model: poWriter.model },
            { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Reading the request.' }] } },
            {
                type: 'result',
                subtype: 'success',
                result: 'Wrote three acceptance criteria for the CSV export.\n\n```atlas-outcome\n{"kind":"done","summary":"Acceptance criteria drafted"}\n```',
                total_cost_usd: 0.0421,
            },
        ]
            .map((e) => JSON.stringify(e))
            .join('\n'),
        outcome_kind: 'done',
        outcome_summary: 'Acceptance criteria drafted',
        input_tokens: 1200,
        output_tokens: 340,
        cache_creation_tokens: 0,
        cache_read_tokens: 800,
        total_cost_usd: 0.0421,
        created_at: at(0),
        started_at: at(0),
        completed_at: at(2),
    })
    .execute();

const SESSION_BRANCH = 'atlas/terminal/e2e-seeded-session';
const SESSION_WORKTREE = join(E2E_FIX_DIR, 'worktrees', PROJECT_ID, 'e2e-seeded-session');
execFileSync('git', ['-C', CLONE_PATH, 'worktree', 'add', '-b', SESSION_BRANCH, SESSION_WORKTREE], gitOpts);
// One commit on the branch and one uncommitted file, so Stop's review modal
// has both scopes to show and a PR to offer.
writeFileSync(join(SESSION_WORKTREE, 'CHANGELOG.md'), '# Changelog\n', 'utf8');
execFileSync('git', ['-C', SESSION_WORKTREE, 'add', 'CHANGELOG.md'], gitOpts);
execFileSync('git', ['-C', SESSION_WORKTREE, 'commit', '-m', 'Add a changelog'], gitOpts);
execFileSync('git', ['-C', SESSION_WORKTREE, 'push', '-u', 'origin', SESSION_BRANCH], gitOpts);
writeFileSync(join(SESSION_WORKTREE, 'notes.md'), 'Work in progress\n', 'utf8');
const session = { project_id: PROJECT_ID, repo_id: PROJECT_ID, cli: 'claude' as const, model: 'sonnet' };
await db
    .insertInto('cli_sessions')
    .values([
        {
            ...session,
            id: SEEDED_CLOSED_SESSION_ID,
            title: 'E2E closed session',
            status: 'closed',
            worktree_branch: 'atlas/terminal/e2e-closed-session',
            transcript_jsonl: [
                JSON.stringify({ type: 'user', message: { role: 'user', content: 'List the files in this repo.' } }),
                JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'There is one file: README.md.' }] } }),
            ].join('\n'),
            transcript_ingested_at: at(10),
            created_at: at(0),
            updated_at: at(10),
            last_active_at: at(10),
            closed_at: at(10),
        },
        {
            ...session,
            id: SEEDED_PAUSED_SESSION_ID,
            title: 'E2E paused session',
            status: 'paused',
            worktree_path: SESSION_WORKTREE,
            worktree_branch: SESSION_BRANCH,
        },
    ])
    .execute();

await db.destroy();
