// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OAuthConnections from './oauth-connections.js';

vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => undefined,
    broadcastSSE: vi.fn(),
}));
const sendExternal = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('./external-notifications.js', () => ({ sendExternalForEach: sendExternal, sendExternalForNotification: vi.fn() }));
// Members' Linear OAuth tokens (personal sources); a user absent here has not connected.
const oauthTokens = vi.hoisted(() => new Map<string, string>());
vi.mock('./oauth-connections.js', async (importOriginal) => ({
    ...(await importOriginal<typeof OAuthConnections>()),
    accessToken: vi.fn(async (userId: string) => oauthTokens.get(userId) ?? null),
}));

import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject, insertProjectRepo } from '../../tests/_items.js';
import type { LnComment, LnIssue } from './linear-api.js';
import { linearSync } from './linear-sync.js';
import { tasksService } from './tasks.js';
import { seal } from './user-preferences.js';

// A tiny in-memory Linear answering by operationName (ADR 0046).
const KEY = 'lin_api_testkey0000000000000000000001';
const OWNER = 'ln-owner';
const ID = '00000000-0000-0000-0000-000000000012';

let issues: LnIssue[];
let commentsOf: Map<string, LnComment[]>;
let calls: Array<{ op: string; vars: Record<string, unknown>; auth: string }>;
/** Overrides which issues AtlasIssues answers, by the caller's Authorization header. */
let issuesFor: ((auth: string) => LnIssue[]) | null;
let posted: Array<{ issueId: string; body: string }>;
let moved: Array<{ id: string; stateId: string }>;
let states: Array<{ id: string; type: string; position: number }>;
/** A failure for an operation: [status, body] answered instead of the normal one. */
let fail: Map<string, [number, unknown]>;
let offline: boolean;
/** Serve `issues` one per page; a page index in `failPage` answers BAD_KEY instead. */
let onePerPage: boolean;
let failPage: number | null;

const RATELIMITED: [number, unknown] = [400, { errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }];
const NOT_FOUND: [number, unknown] = [200, { errors: [{ message: 'Entity not found: Issue', extensions: { code: 'NOT_FOUND' } }] }];
const REFUSED: [number, unknown] = [200, { errors: [{ message: 'Argument invalid' }] }];
const BAD_KEY: [number, unknown] = [401, {}];

function lnIssue(over: Partial<LnIssue> = {}): LnIssue {
    return {
        id: ID,
        identifier: 'ENG-12',
        title: 'Add a --version flag',
        description: 'The CLI should print its version.',
        url: 'https://linear.app/example/issue/ENG-12',
        updatedAt: '2026-03-01T10:00:00.000Z',
        state: { type: 'unstarted' },
        creator: { id: 'u-a1', name: 'Pat PO', guest: false },
        labels: { nodes: [{ name: 'atlas' }] },
        team: { id: 'team-eng' },
        ...over,
    };
}
const comment = (id: string, body: string, guest = false, name = 'Sam Dev'): LnComment => ({ id, body, createdAt: '2026-03-01T11:00:00.000Z', user: { id: `u-${id}`, name, guest } });

const fakeFetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (offline) throw new TypeError('fetch failed');
    const { operationName: op, variables: vars } = JSON.parse(String(init.body)) as { operationName: string; variables: Record<string, unknown> };
    const auth = String((init.headers as Record<string, string> | undefined)?.['Authorization'] ?? '');
    calls.push({ op, vars, auth });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const f = fail.get(op);
    if (f) return json(f[1], f[0]);
    switch (op) {
        case 'AtlasViewer':
            return json({ data: { viewer: { name: 'Pat PO', organization: { name: 'Example' } } } });
        case 'AtlasTeams':
            return json({ data: { teams: { nodes: [{ id: 'team-eng', key: 'ENG', name: 'Engineering' }], pageInfo: { hasNextPage: false, endCursor: null } } } });
        case 'AtlasIssues': {
            const after = vars['after'] as string | null;
            if (onePerPage) {
                const i = after ? Number(after) : 0;
                if (i === failPage) return json(BAD_KEY[1], BAD_KEY[0]);
                return json({ data: { issues: { nodes: [issues[i]], pageInfo: { hasNextPage: i + 1 < issues.length, endCursor: String(i + 1) } } } });
            }
            const all = issuesFor ? issuesFor(auth) : issues;
            const first = Number(vars['first']);
            const start = after ? Number(after) : 0;
            const more = start + first < all.length;
            return json({ data: { issues: { nodes: all.slice(start, start + first), pageInfo: { hasNextPage: more, endCursor: more ? String(start + first) : null } } } });
        }
        case 'AtlasComments':
            return json({ data: { issue: { comments: { nodes: commentsOf.get(String(vars['id'])) ?? [] } } } });
        case 'AtlasCommentCreate': {
            const input = vars['input'] as { issueId: string; body: string };
            posted.push(input);
            return json({ data: { commentCreate: { success: true, comment: { id: `cm-${posted.length}` } } } });
        }
        case 'AtlasCompletedStates':
            return json({ data: { team: { states: { nodes: states } } } });
        case 'AtlasIssueUpdate':
            moved.push({ id: String(vars['id']), stateId: (vars['input'] as { stateId: string }).stateId });
            return json({ data: { issueUpdate: { success: true } } });
    }
    return json({ errors: [{ message: `unexpected ${op}` }] });
});

async function addSource(over: Partial<{ project_id: string; workflow_id: string | null; repo_ids: string[]; owner_user_id: string }> = {}): Promise<number> {
    const r = await testDb
        .insertInto('linear_sources')
        .values({
            project_id: over.project_id ?? 'p1',
            team_id: 'team-eng',
            team_key: 'ENG',
            team_name: 'Engineering',
            labels: JSON.stringify(['atlas']),
            workflow_id: over.workflow_id === undefined ? 'wf' : over.workflow_id,
            repo_ids: JSON.stringify(over.repo_ids ?? ['r1']),
            owner_user_id: over.owner_user_id ?? OWNER,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    return r.id;
}
const insertWorkflow = (id: string, name: string, projectId = 'p1') =>
    testDb.insertInto('workflows').values({ id, project_id: projectId, name, input_kind: 'item', graph: JSON.stringify({ nodes: [], edges: [] }) } as never).execute();
const sync = (projectId = 'p1') => linearSync.syncProject(projectId).catch((e: unknown) => e);
const lnRow = () => testDb.selectFrom('linear_issues').selectAll().where('linear_id', '=', ID).executeTakeFirstOrThrow();
const taskOf = async () => (await tasksService.get((await lnRow()).item_id ?? ''))!;
const setStatus = (id: string, status: string) => testDb.updateTable('items').set({ status } as never).where('id', '=', id).execute();
const notes = () => testDb.selectFrom('notifications').select(['message', 'kind', 'external_event_key', 'user_id']).orderBy('id').execute();
const source = async (id?: number) => (await testDb.selectFrom('linear_sources').selectAll().$if(id !== undefined, (q) => q.where('id', '=', id as number)).orderBy('id').execute())[0]!;
const ops = () => calls.map((c) => c.op);

beforeEach(async () => {
    await truncateAll();
    await testDb.insertInto('users').values({ id: OWNER, email: 'ln-owner@test.atlas', display_name: 'LN Owner', org_role: 'admin' }).execute();
    await insertProject('p1', 'ATL');
    await insertProjectRepo('p1', { id: 'r1', name: 'core' });
    await insertProjectRepo('p1', { id: 'r2', name: 'web' });
    await insertWorkflow('wf', 'Delivery');
    await testDb.updateTable('org_settings').set({ linear_api_key_enc: seal(KEY), linear_workspace: 'Example', linear_key_owner: 'Pat PO' }).where('id', '=', 1).execute();
    issues = [];
    issuesFor = null;
    oauthTokens.clear();
    commentsOf = new Map();
    calls = [];
    posted = [];
    moved = [];
    states = [
        { id: 'st-done-2', type: 'completed', position: 2 },
        { id: 'st-done-1', type: 'completed', position: 1 },
    ];
    fail = new Map();
    offline = false;
    onePerPage = false;
    failPage = null;
    sendExternal.mockClear();
    vi.stubGlobal('fetch', fakeFetch);
});
afterAll(async () => {
    vi.unstubAllGlobals();
    await closeTestDb();
});

describe('pull', () => {
    it('a) imports a labelled issue as a queued Task owned by the source owner, linked ENG-12', async () => {
        await addSource();
        issues = [lnIssue()];
        const result = await linearSync.syncProject('p1');
        expect(result).toMatchObject({ imported: 1, queued: 1, needs_workflow: 0 });
        const task = await taskOf();
        expect(task).toMatchObject({ title: '[ENG-12] Add a --version flag', priority: 'normal', status: 'ready', owner_user_id: OWNER, repo_ids: ['r1'] });
        const link = await testDb.selectFrom('item_external_links').selectAll().where('item_id', '=', task.id).executeTakeFirstOrThrow();
        expect(link).toMatchObject({ link_kind: 'linear_issue', external_ref: 'ENG-12', url: lnIssue().url });
        expect((await notes()).map((n) => n.message)).toContain(`ENG-12 imported as ${task.id} and queued on Delivery`);
        expect(await source()).toMatchObject({ last_sync_ok: true, last_sync_message: 'Imported 1 (1 queued, 0 need a workflow), refreshed 0.' });
    });

    it('a2) no workflow (or a stale one) asks the owner to pick one', async () => {
        await addSource({ workflow_id: null });
        issues = [lnIssue()];
        expect(await linearSync.syncProject('p1')).toMatchObject({ imported: 1, queued: 0, needs_workflow: 1 });
        expect((await notes())[0]).toMatchObject({ kind: 'needs_you', message: expect.stringMatching(/pick a workflow for it$/) });
    });

    it('b) quotes body and member comments, drops a guest comment, names the team and no repos', async () => {
        await addSource();
        issues = [lnIssue()];
        commentsOf.set(ID, [comment('c1', 'Member says hi'), comment('c2', 'Guest says buy now', true, 'Guest')]);
        await sync();
        const d = (await taskOf()).description ?? '';
        expect(d).toContain('**Team:** Engineering');
        expect(d).not.toContain('**Repos:**');
        expect(d).toContain('> The CLI should print its version.');
        expect(d).toContain('> Member says hi');
        expect(d).not.toContain('buy now');
    });

    it('c/d) refresh follows Linear while ready, keeps an Atlas-edited title, stops in progress; an integration issue is never refreshed', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        issues = [lnIssue({ title: 'Add a --version flag (v2)', description: 'Now with a build hash.' })];
        await sync();
        expect(await taskOf()).toMatchObject({ title: '[ENG-12] Add a --version flag (v2)', description: expect.stringContaining('build hash') });
        await tasksService.update(task.id, { title: 'My own title' });
        issues = [lnIssue({ title: 'v3', description: 'Third text.' })];
        await sync();
        expect(await taskOf()).toMatchObject({ title: 'My own title', description: expect.stringContaining('Third text.') });
        await setStatus(task.id, 'in_progress');
        issues = [lnIssue({ title: 'v4', description: 'Fourth.' })];
        await sync();
        expect((await taskOf()).description).toContain('Third text.');

        await testDb.updateTable('linear_issues').set({ author_trusted: false }).execute();
        await setStatus(task.id, 'ready');
        await sync();
        expect((await taskOf()).description).toContain('Third text.');
    });

    it('c) an issue created by an integration (creator null) is imported untrusted', async () => {
        await addSource();
        issues = [lnIssue({ creator: null })];
        await sync();
        expect(await lnRow()).toMatchObject({ author_trusted: false });
    });

    it('e) a poll right after Atlas commented changes nothing and does not import the Atlas comment', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        const before = await taskOf();
        expect(posted).toHaveLength(1);
        commentsOf.set(ID, [comment('cm-1', posted[0]?.body ?? '')]);
        await sync();
        expect(await taskOf()).toMatchObject({ title: before.title, description: before.description });
        expect(posted).toHaveLength(1);
    });

    it('f) a move to another team keeps the Task, re-links it as OPS-3, even when a second source lists it', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        issues = [lnIssue({ identifier: 'OPS-3', url: 'https://linear.app/example/issue/OPS-3', team: { id: 'team-ops' } })];
        await addSource();
        await sync();
        expect(await testDb.selectFrom('items').select('id').where('type', '=', 'task').execute()).toHaveLength(1);
        expect(await lnRow()).toMatchObject({ identifier: 'OPS-3', item_id: task.id });
        const link = await testDb.selectFrom('item_external_links').selectAll().where('item_id', '=', task.id).executeTakeFirstOrThrow();
        expect(link).toMatchObject({ external_ref: 'OPS-3', url: 'https://linear.app/example/issue/OPS-3' });
    });

    it('g) completed while ready moves the Task to Draft with one notification; while in progress nothing', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        const before = (await notes()).length;
        issues = [lnIssue({ state: { type: 'completed' } })];
        await sync();
        await sync();
        expect((await taskOf()).status).toBe('draft');
        const after = await notes();
        expect(after.slice(before).map((n) => n.message)).toEqual([`ENG-12 was completed in Linear: ${task.id} moved to Draft`]);

        await testDb.updateTable('linear_issues').set({ state_type: 'started' }).execute();
        await setStatus(task.id, 'in_progress');
        await sync();
        expect((await taskOf()).status).toBe('in_progress');
        expect(await notes()).toHaveLength(after.length);
    });

    it('h) RATELIMITED on the comments call creates nothing and notifies once over two passes', async () => {
        await addSource();
        issues = [lnIssue()];
        fail.set('AtlasComments', RATELIMITED);
        await sync();
        await sync();
        expect(await testDb.selectFrom('linear_issues').select('id').execute()).toEqual([]);
        expect(await testDb.selectFrom('items').select('id').execute()).toEqual([]);
        const failed = (await notes()).filter((n) => n.external_event_key === 'linear.sync_failed');
        expect(failed).toEqual([
            { message: 'Linear sync failed for Engineering: Linear rate limit reached; the next sync retries', kind: 'needs_you', external_event_key: 'linear.sync_failed', user_id: OWNER },
        ]);
        expect(sendExternal).toHaveBeenCalledTimes(1);
    });

    it('i) a deleted Task is not imported again; l) a triage or finished issue is never imported', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        await testDb.deleteFrom('items').where('id', '=', (await taskOf()).id).execute();
        await sync();
        expect(await testDb.selectFrom('items').select('id').execute()).toEqual([]);
        await testDb.deleteFrom('linear_issues').execute();
        issues = [lnIssue({ state: { type: 'triage' } }), lnIssue({ id: 'other', identifier: 'ENG-13', state: { type: 'canceled' } })];
        await sync();
        expect(await testDb.selectFrom('linear_issues').select('id').execute()).toEqual([]);
    });

    it('j/M4/M6) the watermark moves on a full pass only; the next pass asks for updatedAt > watermark − 2 min', async () => {
        const id = await addSource();
        await sync();
        const mark = (await source(id)).watermark;
        expect(mark).not.toBeNull();
        calls = [];
        await sync();
        const since = (calls.find((c) => c.op === 'AtlasIssues')?.vars['filter'] as { updatedAt: { gt: string } }).updatedAt.gt;
        expect(Date.parse(since)).toBe(new Date(mark as string).getTime() - 2 * 60_000);
        const mark2 = (await source(id)).watermark;

        // A failed pass leaves it.
        fail.set('AtlasIssues', BAD_KEY);
        await sync();
        expect((await source(id)).watermark).toEqual(mark2);
        fail.clear();

        // Seven pages (past the old 5-page cap): a failed sixth page leaves it; a full pass imports all seven and moves it.
        onePerPage = true;
        issues = Array.from({ length: 7 }, (_, k) => lnIssue({ id: `big-${k}`, identifier: `ENG-${100 + k}` }));
        failPage = 5;
        await sync();
        expect((await source(id)).watermark).toEqual(mark2);
        failPage = null;
        calls = [];
        await sync();
        const s = await source(id);
        expect(s.last_sync_ok).toBe(true);
        expect(new Date(s.watermark as string).getTime()).toBeGreaterThan(new Date(mark2 as string).getTime());
        expect(calls.filter((c) => c.op === 'AtlasIssues')).toHaveLength(7);
        const rows = await testDb.selectFrom('linear_issues').select('linear_id').where('linear_id', 'like', 'big-%').where('item_id', 'is not', null).execute();
        expect(rows.map((r) => r.linear_id).sort()).toEqual(issues.map((i) => i.id).sort());
    });

    it('a start in Linear is stored only; completed while already Draft notifies without a transition', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        const before = (await notes()).length;
        issues = [lnIssue({ state: { type: 'started' } })];
        await sync();
        expect(await lnRow()).toMatchObject({ state_type: 'started' });
        expect((await taskOf()).status).toBe('ready');
        expect(await notes()).toHaveLength(before);
        await setStatus(task.id, 'draft');
        issues = [lnIssue({ state: { type: 'completed' } })];
        await sync();
        expect((await taskOf()).status).toBe('draft');
        expect((await notes()).slice(before).map((n) => n.message)).toEqual([`ENG-12 was completed in Linear: ${task.id} moved to Draft`]);
    });

    it('M4: an issue completed during an outage is listed next pass and its Ready Task goes to Draft once', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        fail.set('AtlasIssues', BAD_KEY);
        await sync();
        fail.clear();
        issues = [lnIssue({ state: { type: 'completed' } })];
        await sync();
        expect((await taskOf()).status).toBe('draft');
        expect((await notes()).filter((n) => /moved to Draft/.test(n.message))).toHaveLength(1);
    });

    it('k) skips with a note, calling nothing: owner inactive, owner not eligible, no key', async () => {
        const id = await addSource();
        await testDb.updateTable('users').set({ status: 'deactivated' } as never).where('id', '=', OWNER).execute();
        await sync();
        expect((await source(id)).last_sync_message).toBe('Source skipped: its owner is no longer active.');
        await testDb.updateTable('users').set({ status: 'active', org_role: 'member' } as never).where('id', '=', OWNER).execute();
        await sync();
        expect((await source(id)).last_sync_message).toBe('Source skipped: its owner can no longer own Tasks in this project.');
        expect(calls).toEqual([]);
    });

    it('M5: after clearKey a tick shows "not connected" on each source, notifies nobody and calls nothing', async () => {
        const id = await addSource();
        await linearSync.clearKey();
        await linearSync.tick();
        expect(await source(id)).toMatchObject({ last_sync_ok: false, last_sync_message: 'Source skipped: Linear is not connected.' });
        expect(await notes()).toEqual([]);
        expect(calls).toEqual([]);
    });

    it('m) F29: a row whose source was deleted is claimed by the next source in the same project; M1: never by another project', async () => {
        const first = await addSource();
        issues = [lnIssue()];
        await sync();
        await testDb.deleteFrom('linear_sources').where('id', '=', first).execute();
        expect((await lnRow()).source_id).toBeNull();

        await insertProject('p2', 'BBB');
        await insertProjectRepo('p2', { id: 'rb', name: 'b' });
        await addSource({ project_id: 'p2', workflow_id: null, repo_ids: ['rb'] });
        issues = [lnIssue({ state: { type: 'completed' } })];
        await sync('p2');
        expect(await lnRow()).toMatchObject({ source_id: null, state_type: 'unstarted' });
        expect((await taskOf()).status).toBe('ready');

        const second = await addSource();
        await sync('p1');
        expect(await lnRow()).toMatchObject({ source_id: second, state_type: 'completed' });
        expect((await taskOf()).status).toBe('draft');
    });
});

describe('push', () => {
    it('a) ready posts the queued line once; e) a draft Task posts nothing', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        expect(posted).toEqual([{ issueId: ID, body: `**Atlas ${task.id}**: queued on the Delivery workflow.` }]);
        await linearSync.tick();
        expect(posted).toHaveLength(1);
        await setStatus(task.id, 'draft');
        await linearSync.tick();
        expect(posted).toHaveLength(1);
        expect((await lnRow()).pushed_status).toBe('draft');
    });

    it('b) in_review lists every PR of the Task across repos', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        for (const [n, state] of [
            [1, 'open'],
            [2, 'merged'],
        ] as const) {
            await testDb
                .insertInto('item_external_links')
                .values({ item_id: task.id, link_kind: 'pull_request', url: `https://github.com/acme/r${n}/pull/${n}`, pr_state: state } as never)
                .execute();
        }
        await setStatus(task.id, 'in_review');
        await linearSync.tick();
        expect(posted.at(-1)?.body).toBe(
            `**Atlas ${task.id}**: ready for review. Pull requests: https://github.com/acme/r1/pull/1 (open), https://github.com/acme/r2/pull/2 (merged)`,
        );
    });

    it('c/d) done posts the final comment, then moves the issue to the lowest completed state; the next poll does nothing; reopened says so', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        await setStatus(task.id, 'done');
        calls = [];
        await linearSync.tick();
        expect(ops()).toEqual(['AtlasCommentCreate', 'AtlasCompletedStates', 'AtlasIssueUpdate']);
        expect(posted.at(-1)?.body).toBe(`**Atlas ${task.id}**: done.`);
        expect(moved).toEqual([{ id: ID, stateId: 'st-done-1' }]);
        expect(await lnRow()).toMatchObject({ state_type: 'completed', pushed_status: 'done' });

        const before = await notes();
        issues = [lnIssue({ state: { type: 'completed' } })];
        await sync();
        await linearSync.tick();
        expect(await notes()).toEqual(before);
        expect(moved).toHaveLength(1);

        await setStatus(task.id, 'in_progress');
        await linearSync.tick();
        expect(posted.at(-1)?.body).toBe(`**Atlas ${task.id}**: reopened, work in progress.`);
    });

    it('g2) no key: push makes no call; h2) no completed state is noted, not retried; i2) a failed move is noted once', async () => {
        const id = await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        await setStatus(task.id, 'done');
        await linearSync.clearKey();
        calls = [];
        await linearSync.tick();
        expect(calls).toEqual([]);

        await testDb.updateTable('org_settings').set({ linear_api_key_enc: seal(KEY) }).where('id', '=', 1).execute();
        states = [];
        await linearSync.tick();
        expect((await source(id)).last_sync_message).toContain('No completed state in Engineering');
        calls = [];
        await linearSync.tick();
        expect(ops()).not.toContain('AtlasCompletedStates');

        // Reopen and finish again with a move Linear refuses.
        await setStatus(task.id, 'in_progress');
        await linearSync.tick();
        await setStatus(task.id, 'done');
        states = [{ id: 's', type: 'completed', position: 0 }];
        fail.set('AtlasIssueUpdate', [500, {}]);
        await linearSync.tick();
        await linearSync.tick();
        const msg = (await source(id)).last_sync_message ?? '';
        expect(msg.split('Could not move ENG-12 to done: Linear answered 500')).toHaveLength(2);
    });

    it('M3: a deleted issue is given up at once; a refusal counts to 5 then gives up; outages never count; a success resets', async () => {
        const id = await addSource();
        issues = [lnIssue()];
        fail.set('AtlasCommentCreate', NOT_FOUND);
        await sync();
        const task = await taskOf();
        expect(await lnRow()).toMatchObject({ pushed_status: 'ready', push_failures: 0 });
        expect((await source(id)).last_sync_message).toContain('(gave up on this update)');
        calls = [];
        await linearSync.tick();
        expect(ops()).not.toContain('AtlasCommentCreate');

        await setStatus(task.id, 'in_progress');
        fail.set('AtlasCommentCreate', REFUSED);
        for (let i = 1; i <= 4; i++) {
            await linearSync.tick();
            expect((await lnRow()).push_failures).toBe(i);
        }
        fail.set('AtlasCommentCreate', RATELIMITED);
        await linearSync.tick();
        fail.set('AtlasCommentCreate', BAD_KEY);
        await linearSync.tick();
        fail.set('AtlasCommentCreate', [503, {}]);
        await linearSync.tick();
        expect((await lnRow()).push_failures).toBe(4);
        fail.set('AtlasCommentCreate', REFUSED);
        await linearSync.tick();
        expect(await lnRow()).toMatchObject({ push_failures: 0, pushed_status: 'in_progress' });

        await setStatus(task.id, 'waiting_for_info');
        await linearSync.tick();
        expect((await lnRow()).push_failures).toBe(1);
        fail.delete('AtlasCommentCreate');
        await linearSync.tick();
        expect(await lnRow()).toMatchObject({ push_failures: 0, pushed_status: 'waiting_for_info' });
    });

    it('I1: a bad key with a pending milestone comment notifies once over two passes', async () => {
        await addSource();
        issues = [lnIssue()];
        await sync();
        await setStatus((await taskOf()).id, 'in_progress');
        fail.set('AtlasIssues', BAD_KEY);
        fail.set('AtlasCommentCreate', BAD_KEY);
        await sync();
        await sync();
        expect((await notes()).filter((n) => n.external_event_key === 'linear.sync_failed')).toHaveLength(1);
    });
});

describe('tick and Sync now', () => {
    it('f) tick pulls a source only after 5 minutes, pushes every tick, and resolves when Linear is unreachable', async () => {
        const id = await addSource();
        issues = [lnIssue()];
        await linearSync.tick();
        expect(await testDb.selectFrom('linear_issues').select('id').execute()).toHaveLength(1);
        calls = [];
        await linearSync.tick();
        expect(ops()).not.toContain('AtlasIssues');
        await linearSync.tick(new Date(Date.now() + 6 * 60_000));
        expect(ops()).toContain('AtlasIssues');
        offline = true;
        await testDb.updateTable('linear_sources').set({ last_sync_at: null }).where('id', '=', id).execute();
        await expect(linearSync.tick()).resolves.toBeUndefined();
        expect((await source(id)).last_sync_message).toMatch(/^Linear is unreachable/);
    });

    it('a rate limit ends the tick pull loop; other failures move on to the next source', async () => {
        const a = await addSource();
        const b = await addSource();
        fail.set('AtlasIssues', RATELIMITED);
        await linearSync.tick();
        expect((await source(a)).last_sync_ok).toBe(false);
        expect((await source(b)).last_sync_at).toBeNull();
        fail.set('AtlasIssues', BAD_KEY);
        await linearSync.tick(new Date(Date.now() + 6 * 60_000));
        expect((await source(b)).last_sync_ok).toBe(false);
    });

    it('syncProject refuses a project with no source, and rethrows when no source synced', async () => {
        await expect(linearSync.syncProject('p1')).rejects.toMatchObject({ status: 400, message: 'Add a Linear source on this project first' });
        await addSource();
        await addSource();
        fail.set('AtlasIssues', RATELIMITED);
        await expect(linearSync.syncProject('p1')).rejects.toMatchObject({ kind: 'rate_limited' });
    });

    it('a failed outward send of the failure notice does not fail the sync', async () => {
        await addSource();
        sendExternal.mockRejectedValueOnce(new Error('smtp down'));
        fail.set('AtlasIssues', BAD_KEY);
        await sync();
        expect((await notes()).filter((n) => n.external_event_key === 'linear.sync_failed').map((n) => n.user_id)).toEqual([OWNER]);
    });

    it('a rate limit on the done move stops the push pass; a PR with no state and no PR at all read plainly', async () => {
        const id = await addSource();
        issues = [lnIssue()];
        await sync();
        const task = await taskOf();
        await setStatus(task.id, 'in_review');
        await linearSync.tick();
        expect(posted.at(-1)?.body).toBe(`**Atlas ${task.id}**: ready for review.`);
        await testDb.insertInto('item_external_links').values({ item_id: task.id, link_kind: 'pull_request', url: 'https://github.com/acme/r/pull/9' } as never).execute();
        await setStatus(task.id, 'done');
        fail.set('AtlasCompletedStates', RATELIMITED);
        await linearSync.tick();
        expect(posted.at(-1)?.body).toBe(`**Atlas ${task.id}**: done. Pull request: https://github.com/acme/r/pull/9`);
        expect((await source(id)).last_sync_message).toContain('Could not move ENG-12 to done: Linear rate limit reached');
    });
});

describe('connection and sources', () => {
    it('setKey probes the key: refused is 400 and not saved; unreachable saves with no names; clearKey keeps sources', async () => {
        await linearSync.clearKey();
        expect(await linearSync.connection()).toEqual({ configured: false, workspace_name: null, key_owner_name: null });
        fail.set('AtlasViewer', BAD_KEY);
        await expect(linearSync.setKey(KEY)).rejects.toMatchObject({ status: 400, message: 'Linear refused this API key' });
        expect((await linearSync.connection()).configured).toBe(false);
        fail.clear();
        offline = true;
        expect(await linearSync.setKey(KEY)).toEqual({ configured: true, workspace_name: null, key_owner_name: null });
        offline = false;
        expect(await linearSync.setKey(KEY)).toEqual({ configured: true, workspace_name: 'Example', key_owner_name: 'Pat PO' });
        const row = await testDb.selectFrom('org_settings').select('linear_api_key_enc').executeTakeFirstOrThrow();
        expect(row.linear_api_key_enc).not.toBe(KEY);
    });

    it('creates, lists, updates and deletes sources with the team read from Linear', async () => {
        expect(await linearSync.listTeams()).toEqual([{ id: 'team-eng', key: 'ENG', name: 'Engineering' }]);
        const s = await linearSync.createSource(OWNER, 'p1', { team_id: 'team-eng', labels: ['atlas'], workflow_id: 'wf', repo_ids: ['r1', 'r2'] });
        expect(s).toMatchObject({ team_key: 'ENG', team_name: 'Engineering', owner_user_id: OWNER, repo_ids: ['r1', 'r2'], owner_name: 'LN Owner' });
        expect((await linearSync.listSources('p1')).map((x) => x.id)).toEqual([s.id]);
        expect(await linearSync.updateSource('p1', s.id, { labels: ['x', 'y'], workflow_id: null, repo_ids: ['r2'] })).toMatchObject({
            labels: ['x', 'y'],
            workflow_id: null,
            repo_ids: ['r2'],
        });
        expect((await linearSync.updateSource('p1', s.id, {}))?.id).toBe(s.id);
        expect(await linearSync.updateSource('p1', 99999, { labels: ['z'] })).toBeNull();
        expect(await linearSync.updateSource('p1', 99999, {})).toBeNull();
        expect(await linearSync.updateSource('p1', Number.NaN, {})).toBeNull();
        expect(await linearSync.deleteSource('p1', Number.NaN)).toBe(false);
        expect(await linearSync.deleteSource('p1', s.id)).toBe(true);
        expect(await linearSync.deleteSource('p1', s.id)).toBe(false);
    });

    it('only a personal source may have no labels, and its filter then has no label clause', async () => {
        const base = { team_id: 'team-eng', workflow_id: null, repo_ids: ['r1'] };
        await expect(linearSync.createSource(OWNER, 'p1', { ...base, labels: [] })).rejects.toMatchObject({ status: 400, message: 'Add at least one label, or make the source personal' });
        const s = await linearSync.createSource(OWNER, 'p1', { ...base, labels: [], personal: true });
        await expect(linearSync.updateSource('p1', s.id, { personal: false })).rejects.toMatchObject({ status: 400 });
        expect(await linearSync.updateSource('p1', s.id, { personal: false, labels: ['atlas'] })).toMatchObject({ personal: false, labels: ['atlas'] });
    });

    it('refuses with no key, a foreign repo, an unknown team (in that order), Linear unreachable, and a 21st source', async () => {
        const input = { team_id: 'team-eng', labels: ['atlas'], workflow_id: null, repo_ids: ['r1'] };
        await linearSync.clearKey();
        await expect(linearSync.createSource(OWNER, 'p1', { ...input, repo_ids: ['nope'] })).rejects.toMatchObject({ status: 409, message: 'An org admin has to connect Linear first' });
        await expect(linearSync.listTeams()).rejects.toMatchObject({ status: 409 });
        await testDb.updateTable('org_settings').set({ linear_api_key_enc: seal(KEY) }).where('id', '=', 1).execute();
        await expect(linearSync.createSource(OWNER, 'p1', { ...input, team_id: 'nope', repo_ids: ['nope'] })).rejects.toMatchObject({ status: 400, message: 'Repo nope is not in this project' });
        await expect(linearSync.createSource(OWNER, 'p1', { ...input, team_id: 'nope' })).rejects.toMatchObject({ status: 400, message: 'Linear has no team nope for this key' });
        await expect(linearSync.updateSource('p1', 1, { repo_ids: ['nope'] })).rejects.toMatchObject({ status: 400 });
        offline = true;
        await expect(linearSync.createSource(OWNER, 'p1', input)).rejects.toMatchObject({ status: 502 });
        offline = false;
        for (let i = 0; i < 20; i++) await addSource();
        await expect(linearSync.createSource(OWNER, 'p1', input)).rejects.toMatchObject({ status: 409, message: 'A project holds at most 20 Linear sources' });
    });
});

describe('personal sources (migration 053)', () => {
    const M1 = 'ln-m1';
    const M2 = 'ln-m2';
    const M3 = 'ln-m3';
    const ME = '{"assignee":{"isMe":{"eq":true}}}';

    async function personalSetup(): Promise<number> {
        for (const [id, name] of [[M1, 'Mia One'], [M2, 'Max Two'], [M3, 'Mo Three']] as const) {
            await testDb.insertInto('users').values({ id, email: `${id}@test.atlas`, display_name: name, org_role: 'member' }).execute();
            await testDb.insertInto('project_members').values({ project_id: 'p1', user_id: id, role: 'member' } as never).execute();
        }
        await insertWorkflow('wf2', 'Quick');
        const id = await addSource();
        await testDb.updateTable('linear_sources').set({ personal: true }).where('id', '=', id).execute();
        return id;
    }
    const addQuery = (sourceId: number, userId: string, filter: string, workflowId: string | null = null) =>
        testDb.insertInto('linear_user_queries').values({ source_id: sourceId, user_id: userId, filter, workflow_id: workflowId }).execute();
    const queryRow = (userId: string) => testDb.selectFrom('linear_user_queries').selectAll().where('user_id', '=', userId).executeTakeFirstOrThrow();
    const issueCalls = () => calls.filter((c) => c.op === 'AtlasIssues');

    it('expands into one pass per member on their own Bearer token, the filter ANDed with the scope, their workflow, nothing for the creator', async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME, 'wf2');
        oauthTokens.set(M1, 'tok-m1');
        oauthTokens.set(OWNER, 'tok-owner');
        issues = [lnIssue()];
        expect(await linearSync.syncProject('p1')).toMatchObject({ imported: 1, queued: 1 });
        const task = await taskOf();
        expect(task.owner_user_id).toBe(M1);
        expect(task.workflow_id).toBe('wf2');
        expect((await lnRow()).owner_user_id).toBe(M1);
        expect(issueCalls()).toHaveLength(1);
        expect(issueCalls()[0]?.auth).toBe('Bearer tok-m1');
        // The comment read for the description goes on the member's token too.
        expect(calls.filter((c) => c.op === 'AtlasComments').map((c) => c.auth)).toEqual(['Bearer tok-m1']);
        const filter = issueCalls()[0]?.vars['filter'] as { and: unknown[] };
        expect(filter.and).toHaveLength(2);
        expect(filter.and[0]).toMatchObject({ team: { id: { eq: 'team-eng' } }, state: { type: { nin: ['triage', 'completed', 'canceled'] } } });
        expect(filter.and[1]).toEqual(JSON.parse(ME));
        expect(await queryRow(M1)).toMatchObject({ last_sync_ok: true, last_sync_message: expect.stringMatching(/^Imported 1/) });
        expect((await queryRow(M1)).watermark).not.toBeNull();
        // The next pass asks only for changes since the member's own watermark.
        calls = [];
        await sync();
        expect((issueCalls()[0]?.vars['filter'] as { and: Array<Record<string, unknown>> }).and[0]).toHaveProperty('updatedAt');
    });

    it("a member's null workflow is the source's team workflow", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME, null);
        oauthTokens.set(M1, 'tok-m1');
        issues = [lnIssue()];
        await sync();
        expect((await taskOf()).workflow_id).toBe('wf');
    });

    it('skips a member without a Linear connection and says so on their filter; the others still sync', async () => {
        const id = await personalSetup();
        await addQuery(id, M2, ME);
        await addQuery(id, M1, ME);
        oauthTokens.set(M1, 'tok-m1');
        issues = [lnIssue()];
        await sync();
        expect((await taskOf()).owner_user_id).toBe(M1);
        expect(await queryRow(M2)).toMatchObject({ last_sync_ok: false, last_sync_message: 'Connect Linear in Settings → Connections to sync your filter.', watermark: null });
        expect(issueCalls().map((c) => c.auth)).toEqual(['Bearer tok-m1']);
        expect(await source(id)).toMatchObject({ last_sync_ok: true, last_sync_message: expect.stringContaining('1 member filter skipped') });
    });

    it('one issue is one Task: the first filter wins; a viewer-only member is skipped', async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        await addQuery(id, M3, ME);
        oauthTokens.set(M1, 'tok-m1');
        oauthTokens.set(M3, 'tok-m3');
        issues = [lnIssue()];
        expect(await linearSync.syncProject('p1')).toMatchObject({ imported: 1 });
        expect((await taskOf()).owner_user_id).toBe(M1);
        expect(await testDb.selectFrom('linear_issues').select('id').execute()).toHaveLength(1);
        await testDb.updateTable('project_members').set({ role: 'viewer' } as never).where('user_id', '=', M3).execute();
        await sync();
        expect((await queryRow(M3)).last_sync_message).toBe('Skipped: you can no longer own Tasks in this project.');
    });

    it("pushes a member's import with their own token, the org key once they've disconnected", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        oauthTokens.set(M1, 'tok-m1');
        issues = [lnIssue()];
        await sync();
        expect(calls.filter((c) => c.op === 'AtlasCommentCreate').map((c) => c.auth)).toEqual(['Bearer tok-m1']);
        oauthTokens.clear();
        calls = [];
        await setStatus((await taskOf()).id, 'in_progress');
        await sync();
        expect(calls.filter((c) => c.op === 'AtlasCommentCreate').map((c) => c.auth)).toEqual([KEY]);
    });

    it("a member's refused filter is recorded and skipped; a rate limit stops the pass; a Disconnect pauses the source", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        await addQuery(id, M2, ME);
        oauthTokens.set(M1, 'tok-m1');
        oauthTokens.set(M2, 'tok-m2');
        issues = [lnIssue()];
        fail.set('AtlasIssues', REFUSED);
        await sync();
        expect(await queryRow(M1)).toMatchObject({ last_sync_ok: false, last_sync_message: expect.stringContaining('Argument invalid') });
        expect((await source(id)).last_sync_message).toContain('2 member filters skipped');
        fail.set('AtlasIssues', RATELIMITED);
        await sync();
        expect((await queryRow(M1)).last_sync_ok).toBe(false);
        expect((await source(id)).last_sync_message).not.toContain('member filter skipped');
        fail.clear();
        await linearSync.clearKey();
        calls = [];
        await sync();
        expect(issueCalls()).toHaveLength(0);
    });

    it("a member's refused token stops only their own push rows", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        oauthTokens.set(M1, 'tok-m1');
        issues = [lnIssue()];
        fail.set('AtlasCommentCreate', BAD_KEY);
        await sync();
        expect((await source(id)).last_sync_message).toContain('Could not comment on ENG-12');
        expect(posted).toEqual([]);
    });

    it('updates a personal source with a workflow; a non-numeric id is no source', async () => {
        const id = await personalSetup();
        expect(await linearSync.updateSource('p1', id, { workflow_id: 'wf2', personal: true })).toMatchObject({ workflow_id: 'wf2', personal: true });
        await expect(linearSync.getMyQuery(M1, Number.NaN)).rejects.toMatchObject({ status: 404 });
    });

    it("my-query: validated on the member token, Linear's refusal and no connection are 400s, workflow kept when omitted", async () => {
        const id = await personalSetup();
        await expect(linearSync.setMyQuery(M1, id, ME)).rejects.toMatchObject({ status: 400, message: 'Connect Linear in Settings → Connections to sync your filter.' });
        oauthTokens.set(M1, 'tok-m1');
        fail.set('AtlasIssues', [400, { errors: [{ message: 'Field "nope" is not defined by type IssueFilter.' }] }]);
        await expect(linearSync.setMyQuery(M1, id, '{"nope":1}')).rejects.toMatchObject({
            status: 400,
            message: 'Linear rejects this filter: Field "nope" is not defined by type IssueFilter.',
        });
        fail.delete('AtlasIssues');
        await expect(linearSync.setMyQuery(M1, id, ME, 'nope')).rejects.toMatchObject({ status: 400, message: 'Workflow not found' });
        expect(await linearSync.setMyQuery(M1, id, ME, 'wf2')).toMatchObject({ source_id: id, filter: ME, workflow_id: 'wf2' });
        expect(issueCalls().at(-1)).toMatchObject({ auth: 'Bearer tok-m1', vars: { first: 1 } });
        expect(await linearSync.setMyQuery(M1, id, '{"priority":{"eq":1}}')).toMatchObject({ workflow_id: 'wf2' });
        expect(await linearSync.setMyQuery(M1, id, ME, null)).toMatchObject({ workflow_id: null });
        expect(await linearSync.getMyQuery(M1, id)).toMatchObject({ filter: ME });
        expect(await linearSync.getMyQuery(M2, id)).toBeNull();
        expect(await linearSync.deleteMyQuery(M1, id)).toBe(true);
        expect(await linearSync.deleteMyQuery(M1, id)).toBe(false);
        const team = await addSource();
        await expect(linearSync.getMyQuery(M1, team)).rejects.toMatchObject({ status: 400 });
        await expect(linearSync.getMyQuery(M1, 99999)).rejects.toMatchObject({ status: 404 });
    });

    it('test: count (capped at 250), first matches, and who already owns one', async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        oauthTokens.set(M1, 'tok-m1');
        oauthTokens.set(M3, 'tok-m3');
        const second = lnIssue({ id: 'id-13', identifier: 'ENG-13', title: 'Second', url: 'https://linear.app/example/issue/ENG-13' });
        issuesFor = (auth) => (auth === 'Bearer tok-m1' ? [lnIssue()] : [lnIssue(), second]);
        await sync();
        const r = await linearSync.testMyQuery(M3, id, ME);
        expect(r).toMatchObject({
            count: 2,
            count_capped: false,
            items: [
                { id: ID, identifier: 'ENG-12', title: 'Add a --version flag', owned_by: 'Mia One' },
                { id: 'id-13', identifier: 'ENG-13', title: 'Second', owned_by: null },
            ],
        });
        expect(JSON.parse(r.filter)).toMatchObject({ and: [{ team: { id: { eq: 'team-eng' } } }, JSON.parse(ME)] });
        expect((await linearSync.testMyQuery(M1, id, undefined)).items[0]?.owned_by).toBeNull();
        await expect(linearSync.testMyQuery(M2, id, undefined)).rejects.toMatchObject({ status: 400, message: 'Enter your filter first' });
        issuesFor = () => Array.from({ length: 260 }, (_, i) => lnIssue({ id: `many-${i}`, identifier: `ENG-${100 + i}` }));
        expect(await linearSync.testMyQuery(M3, id, ME)).toMatchObject({ count: 250, count_capped: true });
    });
});
