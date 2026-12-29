// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Phase 2 of the guide stack (scripts/guide-stack.sh): give every page the
// guide photographs real content, made through the API the way the Owner would
// make it — and REAL agent runs, so Runs, Analytics, diffs, Tests and terminal
// history show what Atlas actually produced rather than SIMULATED canned text.
//
// This spends real tokens (a few dollars). Nothing is pushed anywhere: both
// workflows are set to push_code=false, and the repos' origins are local bare
// repos under /tmp/atlas-guide/origins.
//
// Run: pnpm guide:populate   (GUIDE_NO_AI=1 stops before the paid runs, to check the rest)

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADMIN, AUTH_STATE, PEOPLE, TEAMS } from './people.js';

const API = 'http://127.0.0.1:6001';
const ORIGIN = 'http://127.0.0.1:6010';
const DATABASE_URL = 'postgres://atlas:atlas@localhost:5500/atlas_guide';
const PROJECT = 'acme-notes';
const REPO_API = 'acme-notes-api';
const REPO_WEB = 'acme-notes-web';
const DATA = '/tmp/atlas-guide';

let cookie = '';

async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${API}${path}`, {
        method,
        headers: { cookie, origin: ORIGIN, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text}`);
    return (text ? JSON.parse(text) : null) as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`[guide] ${new Date().toISOString().slice(11, 19)} ${msg}`);

// ------------------------------------------------------- the company, its people

log('first-boot setup');
const setupToken = /setup token: (\S+)/.exec(readFileSync(join(DATA, 'logs', 'api.log'), 'utf8'))?.[1];
if (!setupToken) throw new Error('no setup token in api.log: run `pnpm guide:stack up` first');
const setup = await fetch(`${API}/api/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ setup_token: setupToken, admin: ADMIN, org_name: 'Acme', scheduling_timezone: 'Asia/Singapore' }),
});
if (!setup.ok) throw new Error(`setup → ${setup.status}: ${await setup.text()}`);
cookie = setup.headers.getSetCookie()[0]?.split(';')[0] ?? '';
const me = (await call<Array<{ id: string }>>('GET', '/api/users'))[0]?.id;
writeFileSync(
    AUTH_STATE,
    JSON.stringify({
        cookies: [{ name: 'atlas_session', value: cookie.split('=').slice(1).join('='), domain: '127.0.0.1', path: '/', expires: Math.floor(Date.now() / 1000) + 7 * 86_400, httpOnly: true, secure: false, sameSite: 'Lax' }],
        // The company is past its first day: hide the Get started checklist.
        origins: [{ origin: ORIGIN, localStorage: [{ name: `atlas.getStarted.dismissed.${me}`, value: '1' }] }],
    }),
);

log('people, teams');
const people = [me as string];
for (const [name, org_role] of PEOPLE) {
    const email = `${name.split(' ')[0]?.normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase()}@acme.example`;
    people.push((await call<{ id: string }>('POST', '/api/admin/users', { email, display_name: name, org_role })).id);
}
for (const t of TEAMS) {
    const { id } = await call<{ id: string }>('POST', '/api/admin/teams', { name: t.name, idp_group: t.group });
    for (let i = t.from; i < people.length; i += TEAMS.length) {
        await call('PUT', `/api/admin/teams/${id}/members/${people[i]}`, { role: i < TEAMS.length ? 'admin' : 'member' });
    }
}
for (const id of people.slice(1, 5)) await call('POST', `/api/projects/${PROJECT}/members`, { user_id: id, role: 'member' });

// One Task waits on its question for good; without this it would hold both repos and nothing else could start.
for (const repo of [REPO_API, REPO_WEB]) await call('PATCH', `/api/projects/${PROJECT}/repos/${repo}`, { max_concurrent_tasks: 4 });

log('six months of history in three more projects');
const tsx = (file: string) => execFileSync('pnpm', ['exec', 'tsx', file], { env: { ...process.env, DATABASE_URL, ATLAS_DATA_DIR: join(DATA, 'keys'), ATLAS_MASTER_KEY: readFileSync(join(DATA, 'master.key'), 'utf8').trim() }, stdio: 'inherit' });
tsx('e2e/fixtures/analytics-seed.ts');

log('budgets, email, single sign-on names');
await call('PUT', '/api/budgets', { scope: 'org', scope_id: null, monthly_usd: 600 });
for (const [id, monthly_usd] of [['an-store', 250], ['an-billing', 150], ['an-mobile', 120]] as const) await call('PUT', `/api/projects/${id}/budget`, { monthly_usd });
for (const id of people.slice(0, 4)) await call('PUT', '/api/budgets', { scope: 'user', scope_id: id, monthly_usd: 75 });

// ---------------------------------------------------------------- static data

log('credentials, secrets, guard-rails, reminders, scratch pad');
await call('POST', '/api/credentials', {
    label: 'Acme GitHub (bot)',
    username: 'acme-bot',
    // Never used: nothing in the guide stack pushes. It exists so the page has a row.
    token: 'example-not-a-real-token',
    scope: 'acme/*',
    human_name: 'Alex Rivera',
    human_email: 'alex@acme.example',
});
await call('PUT', '/api/environment-secrets', {
    vars: [
        { key: 'NPM_TOKEN', value: 'npm_exampleNotReal' },
        { key: 'SENTRY_DSN', value: 'https://example@sentry.invalid/1' },
    ],
});
await call('POST', '/api/guardrails', {
    category: 'secrets_credentials',
    rule_text: 'Never print or commit the contents of .env files.',
    detail: 'Reference secrets as ${variable.KEY} in setup scripts instead.',
    severity: 'block',
});
await call('POST', '/api/guardrails', {
    category: 'escalation_scope',
    rule_text: 'Ask the Owner before adding a new runtime dependency.',
    detail: null,
    severity: 'ask_owner',
});
await call('POST', `/api/projects/${PROJECT}/guardrails`, {
    title: 'Keep notes-api dependency-free',
    body_md: 'notes-api ships with zero npm dependencies. Use the Node standard library.',
    icon: 'shield',
});
await call('POST', '/api/reminders', {
    label: 'Review open pull requests',
    body: 'Check what is waiting in review before standup.',
    schedule: { kind: 'weekly', weekdays: [1, 2, 3, 4, 5], time_of_day: '09:30' },
    channel: 'notification',
});
await call('POST', '/api/reminders', {
    label: 'Release notes-api 0.2.0',
    body: '',
    schedule: { kind: 'once', at: new Date(Date.now() + 3 * 86_400_000).toISOString() },
    channel: 'both',
});
await call('POST', '/api/scratch-pad', {
    title: 'Ideas',
    body_md: '- Markdown export for notes\n- Pin a note to the top\n- Dark theme for notes-web',
});
await call('POST', '/api/scratch-pad', {
    title: 'Release checklist',
    body_md: '1. Bump version\n2. Update CHANGELOG\n3. Tag `v0.2.0`',
});

// ------------------------------------------------------------------ workflows

log('workflows from templates (installs their agents)');
type Wf = { id: string; name: string };
const quick = await call<Wf>('POST', '/api/workflows/from-template', { template_id: 'quick', project_id: PROJECT });
const delivery = await call<Wf>('POST', '/api/workflows/from-template', {
    template_id: 'delivery',
    project_id: PROJECT,
});
// The templates' Script steps ship empty; a run stops at an empty one.
const COMMANDS: Record<string, string> = { Lint: 'node --check src/*.js', Build: 'npm run build --if-present', Tests: 'npm test' };
for (const wf of [quick, delivery]) {
    const { graph } = await call<{ graph: { nodes: Array<{ type: string; label?: string; command?: string }> } }>('GET', `/api/workflows/${wf.id}`);
    for (const n of graph.nodes) if (n.type === 'script') n.command = COMMANDS[n.label ?? ''] ?? 'npm test';
    await call('PATCH', `/api/workflows/${wf.id}`, { push_code: false, raises_pr: false, graph, max_parallel_runs: 3 });
}
await call('PATCH', `/api/projects/${PROJECT}`, { default_workflow_id: quick.id });

// ---------------------------------------------------------------------- tasks

log('tasks');
type Item = { id: string };
const task = (title: string, description: string, repo_ids: string[], extra: Record<string, unknown> = {}) =>
    call<Item>('POST', '/api/tasks', { project_id: PROJECT, title, description, repo_ids, ...extra });

const tagFilter = await task(
    'Filter notes by tag',
    'Add `listNotes({ tag })` to notes-api so callers can list only the notes carrying a given tag. Without a tag it keeps returning every note. Cover it with tests.',
    [REPO_API],
    { priority: 'high', acceptance_criteria: '- `listNotes({ tag: "work" })` returns only notes tagged `work`\n- `listNotes()` is unchanged\n- `npm test` passes' },
);
const search = await task(
    'Search notes by title',
    'Add `searchNotes(query)` to notes-api: a case-insensitive substring match on the title. Cover it with tests.',
    [REPO_API],
);
const count = await task(
    'Show the note count in the page header',
    'notes-web should show "Acme Notes (3)" in the header, using a count helper exported from notes-api.',
    [REPO_API, REPO_WEB],
    { priority: 'normal' },
);
await task('Export notes to Markdown', 'A `toMarkdown(notes)` helper that renders each note as a `##` section.', [REPO_API], {
    priority: 'low',
});
const pin = await task('Pin a note to the top of the list', 'Pinned notes sort before the rest in `listNotes()`.', [REPO_API], {
    priority: 'normal',
    labels: ['ux'],
});

log('assistant chats, trackers, notifications');
tsx('e2e/fixtures/guide-extras.ts');

// ------------------------------------------------------------------ real runs

if (process.env['GUIDE_NO_AI'] === '1') {
    log('GUIDE_NO_AI=1: stopping before the real runs');
    process.exit(0);
}

type Run = { id: string; status: string; workflow_id: string };
async function start(workflowId: string, itemId: string): Promise<void> {
    await call('PUT', `/api/items/${itemId}/workflow`, { workflow_id: workflowId });
    try {
        await call('POST', `/api/workflows/${workflowId}/runs`, { item_id: itemId });
    } catch (err) {
        // Instant dispatch may already have started it from the queue.
        if (!String(err).includes('409')) throw err;
    }
}

async function waitSettled(itemId: string, label: string, timeoutMin: number): Promise<Run | undefined> {
    const until = Date.now() + timeoutMin * 60_000;
    let last = '';
    while (Date.now() < until) {
        const runs = await call<Run[]>('GET', `/api/items/${itemId}/workflow-runs`);
        const run = runs[0];
        if (run && run.status !== last) {
            last = run.status;
            log(`${label}: ${run.status}`);
        }
        if (run && run.status !== 'running') return run;
        await sleep(15_000);
    }
    log(`${label}: still running after ${timeoutMin} min — moving on`);
    return undefined;
}

log('starting real runs: quick ×3, delivery ×1');
await start(quick.id, tagFilter.id);
await start(quick.id, search.id);
await start(quick.id, pin.id);
await start(delivery.id, count.id);

// Agent tests while the other runs work: the Tests tab needs a real verdict.
const agents = await call<Array<{ id: string; slug?: string; name: string }>>('GET', '/api/agents');
for (const a of agents.filter((x) => ['Code Reviewer', 'Coder', 'Architect', 'PO Writer', 'Doc Writer'].includes(x.name))) {
    log(`test suite: ${a.name}`);
    await call('POST', `/api/agents/${a.id}/test-suite/runs`, { n_runs: 1 }).catch((e) => log(String(e)));
}

// A workflow eval: one fixture run through the whole Quick change chain, so
// the builder's Evals tab has a real result. Terminal sessions are NOT made
// here — they need a browser to get past Claude's folder-trust prompt, so the
// capture spec drives them (see "terminal sessions (real)").
log('workflow eval: Quick change');
const evalFixture = await call<{ id: string }>('POST', `/api/workflows/${quick.id}/tests`, {
    project_id: PROJECT,
    repo_id: REPO_API,
    name: 'Adds a count helper end to end',
    item_template: {
        issue_type: 'task',
        title: 'Add countNotes()',
        description: 'Export countNotes() from src/notes.js returning how many notes are stored. Cover it with a test.',
        acceptance_criteria: '- countNotes() returns 0 on an empty store and 2 after two adds\n- npm test passes',
    },
});
await call('POST', `/api/agent-tests/${evalFixture.id}/run`, {});
// The standalone terminal's folder; the capture spec opens a session in it.
const standaloneDir = join(DATA, 'scratch', 'release-notes');
mkdirSync(standaloneDir, { recursive: true });
writeFileSync(join(standaloneDir, 'CHANGELOG.md'), '# Changelog\n\n## 0.1.0\n\n- First release of notes-api.\n');

await Promise.all([
    waitSettled(tagFilter.id, `${tagFilter.id} quick`, 45),
    waitSettled(search.id, `${search.id} quick`, 45),
    waitSettled(pin.id, `${pin.id} quick`, 45),
    waitSettled(count.id, `${count.id} delivery`, 60),
]);

log('done');
