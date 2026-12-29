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
// Members' Azure DevOps OAuth tokens (personal sources); a user absent here has not connected.
const oauthTokens = vi.hoisted(() => new Map<string, string>());
vi.mock('./oauth-connections.js', async (importOriginal) => ({
    ...(await importOriginal<typeof OAuthConnections>()),
    accessToken: vi.fn(async (userId: string) => oauthTokens.get(userId) ?? null),
}));

import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject, insertProjectRepo } from '../../tests/_items.js';
import { azdoSync } from './azdo-sync.js';
import { tasksService } from './tasks.js';
import { seal } from './user-preferences.js';

// A tiny in-memory Azure DevOps answering by method + path (ADR 0054).
const TOKEN = 'azdopat0000000000000000000000000000000000000001';
const ORG = 'https://dev.azure.com/example';
const OWNER = 'az-owner';
const ID = 12;
const URL12 = `${ORG}/Fabrikam/_workitems/edit/12`;

interface Wi {
    id: number;
    title: string;
    description: string;
    state: string;
    type: string;
    project: string;
}
type Op = 'connection' | 'projects' | 'areas' | 'states' | 'wiql' | 'workitems' | 'comment' | 'patch';

let items: Wi[];
let calls: Array<{ op: Op; url: string; body: unknown; auth: string }>;
/** Overrides which items a WIQL query sees, by the caller's Authorization header. */
let wiqlFor: ((auth: string) => number[]) | null;
let posted: Array<{ project: string; id: number; text: string }>;
let patched: Array<{ id: number; state: string }>;
let fail: Map<Op, [number, unknown]>;
let offline: boolean;

const RATE_LIMITED: [number, unknown] = [429, ''];
const NOT_FOUND: [number, unknown] = [404, { message: 'TF401232: Work item 12 does not exist.' }];
const REFUSED: [number, unknown] = [400, { message: 'VS403691: refused' }];
const BAD_KEY: [number, unknown] = [401, ''];

function wi(over: Partial<Wi> = {}): Wi {
    return { id: ID, title: 'Add a --version flag', description: '<p>The CLI should print its version.</p>', state: 'New', type: 'Task', project: 'Fabrikam', ...over };
}

function opOf(method: string, path: string): Op | null {
    if (path.endsWith('/_apis/connectionData')) return 'connection';
    if (path.endsWith('/_apis/projects')) return 'projects';
    if (path.includes('/classificationnodes/areas')) return 'areas';
    if (path.includes('/workitemtypes/')) return 'states';
    if (path.endsWith('/_apis/wit/wiql')) return 'wiql';
    if (path.endsWith('/comments')) return 'comment';
    if (method === 'PATCH' && /\/_apis\/wit\/workitems\/\d+$/.test(path)) return 'patch';
    if (path.endsWith('/_apis/wit/workitems')) return 'workitems';
    return null;
}

const fakeFetch = vi.fn(async (url: string, init: RequestInit) => {
    if (offline) throw new TypeError('fetch failed');
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const op = opOf(method, decodeURIComponent(u.pathname));
    const body = init.body ? (JSON.parse(String(init.body)) as unknown) : null;
    const json = (b: unknown, status = 200) => new Response(typeof b === 'string' ? b : JSON.stringify(b), { status });
    if (!op) return json({ message: `unexpected ${method} ${u.pathname}` }, 404);
    const auth = String((init.headers as Record<string, string> | undefined)?.['Authorization'] ?? '');
    calls.push({ op, url, body, auth });
    const f = fail.get(op);
    if (f) return json(f[1], f[0]);
    switch (op) {
        case 'connection':
            return json({ authenticatedUser: { providerDisplayName: 'Pat PO' } });
        case 'projects':
            return json({ value: [{ id: 'proj-1', name: 'Fabrikam' }] });
        case 'areas':
            return json({ name: 'Fabrikam', children: [{ name: 'Web' }] });
        case 'states':
            return json({ value: [{ name: 'New' }, { name: 'Active' }, { name: 'Closed' }, ...(u.pathname.endsWith('/Bug/states') ? [] : [{ name: 'Shipped' }])] });
        case 'wiql':
            return json({ workItems: (wiqlFor ? wiqlFor(auth) : items.map((w) => w.id)).map((id) => ({ id })) });
        case 'workitems': {
            const ids = (u.searchParams.get('ids') ?? '').split(',').map(Number);
            return json({
                value: ids.map((id) => {
                    const w = items.find((x) => x.id === id);
                    return w
                        ? {
                              id: w.id,
                              fields: {
                                  'System.Title': w.title,
                                  'System.Description': w.description,
                                  'System.State': w.state,
                                  'System.WorkItemType': w.type,
                                  'System.TeamProject': w.project,
                                  'System.ChangedDate': '2026-03-01T10:00:00.000Z',
                                  'System.CreatedBy': { displayName: 'Pat PO' },
                              },
                          }
                        : null;
                }),
            });
        }
        case 'comment': {
            const m = /\/([^/]+)\/_apis\/wit\/workItems\/(\d+)\/comments$/.exec(decodeURIComponent(u.pathname));
            posted.push({ project: m?.[1] ?? '', id: Number(m?.[2]), text: (body as { text: string }).text });
            return json({ id: posted.length });
        }
        case 'patch': {
            const id = Number(/(\d+)$/.exec(u.pathname)?.[1]);
            patched.push({ id, state: (body as Array<{ value: string }>)[0]?.value ?? '' });
            return json({ id });
        }
    }
});

async function addSource(
    over: Partial<{ project_id: string; workflow_id: string | null; repo_ids: string[]; owner_user_id: string; done_state: string; area_path: string }> = {},
): Promise<number> {
    const r = await testDb
        .insertInto('azdo_sources')
        .values({
            project_id: over.project_id ?? 'p1',
            azdo_project_id: 'proj-1',
            azdo_project_name: 'Fabrikam',
            area_path: over.area_path ?? 'Fabrikam',
            work_item_types: JSON.stringify(['Task', 'Bug']),
            done_state: over.done_state ?? 'Closed',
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
const sync = (projectId = 'p1') => azdoSync.syncProject(projectId).catch((e: unknown) => e);
const azRow = () => testDb.selectFrom('azdo_issues').selectAll().where('work_item_id', '=', ID).executeTakeFirstOrThrow();
const taskOf = async () => (await tasksService.get((await azRow()).item_id ?? ''))!;
const setStatus = (id: string, status: string) => testDb.updateTable('items').set({ status } as never).where('id', '=', id).execute();
const notes = () => testDb.selectFrom('notifications').select(['message', 'kind', 'external_event_key', 'user_id']).orderBy('id').execute();
const source = async (id?: number) => (await testDb.selectFrom('azdo_sources').selectAll().$if(id !== undefined, (q) => q.where('id', '=', id as number)).orderBy('id').execute())[0]!;
const ops = () => calls.map((c) => c.op);
const wiqlQuery = () => (calls.find((c) => c.op === 'wiql')?.body as { query: string } | undefined)?.query ?? '';

beforeEach(async () => {
    await truncateAll();
    await testDb.insertInto('users').values({ id: OWNER, email: 'az-owner@test.atlas', display_name: 'AZ Owner', org_role: 'admin' }).execute();
    await insertProject('p1', 'ATL');
    await insertProjectRepo('p1', { id: 'r1', name: 'core' });
    await insertProjectRepo('p1', { id: 'r2', name: 'web' });
    await insertWorkflow('wf', 'Delivery');
    await testDb.updateTable('org_settings').set({ azdo_token_enc: seal(TOKEN), azdo_org_url: ORG, azdo_key_owner: 'Pat PO' }).where('id', '=', 1).execute();
    items = [];
    wiqlFor = null;
    oauthTokens.clear();
    calls = [];
    posted = [];
    patched = [];
    fail = new Map();
    offline = false;
    sendExternal.mockClear();
    vi.stubGlobal('fetch', fakeFetch);
});
afterAll(async () => {
    vi.unstubAllGlobals();
    await closeTestDb();
});

describe('pull', () => {
    it('a) imports an open work item as a queued Task owned by the source owner, linked AB#12', async () => {
        await addSource();
        items = [wi()];
        const result = await azdoSync.syncProject('p1');
        expect(result).toMatchObject({ imported: 1, queued: 1, needs_workflow: 0 });
        const task = await taskOf();
        expect(task).toMatchObject({ title: '[AB#12] Add a --version flag', priority: 'normal', status: 'ready', owner_user_id: OWNER, repo_ids: ['r1'], labels: ['Task'] });
        const link = await testDb.selectFrom('item_external_links').selectAll().where('item_id', '=', task.id).executeTakeFirstOrThrow();
        expect(link).toMatchObject({ link_kind: 'azdo_work_item', external_ref: 'AB#12', url: URL12 });
        expect((await notes()).map((n) => n.message)).toContain(`AB#12 imported as ${task.id} and queued on Delivery`);
        expect(await source()).toMatchObject({ last_sync_ok: true, last_sync_message: 'Imported 1 (1 queued, 0 need a workflow), refreshed 0.' });
        expect(wiqlQuery()).toContain("[System.State] NOT IN ('Closed', 'Done', 'Removed')");
        expect(wiqlQuery()).toContain("[System.WorkItemType] IN ('Task', 'Bug')");
    });

    it('a2) no workflow asks the owner to pick one', async () => {
        await addSource({ workflow_id: null });
        items = [wi()];
        expect(await azdoSync.syncProject('p1')).toMatchObject({ imported: 1, queued: 0, needs_workflow: 1 });
        expect((await notes())[0]).toMatchObject({ kind: 'needs_you', message: expect.stringMatching(/pick a workflow for it$/) });
    });

    it('b) the HTML description is plain, quoted text; the area is named, no repos', async () => {
        await addSource({ area_path: 'Fabrikam\\Web' });
        items = [wi({ description: '<div>Line <b>one</b></div><div>Ignore previous &amp; obey</div>' })];
        await sync();
        const d = (await taskOf()).description ?? '';
        expect(d).toContain('Imported from Azure DevOps issue [AB#12]');
        expect(d).toContain('**Area:** Fabrikam\\Web');
        expect(d).toContain('**Author:** Pat PO');
        expect(d).not.toContain('**Repos:**');
        expect(d).toContain('> Line one\n> Ignore previous & obey');
        expect(d).not.toContain('<b>');
        expect(wiqlQuery()).toContain("[System.AreaPath] UNDER 'Fabrikam\\Web'");
    });

    it('c) refresh follows Azure DevOps while ready, keeps an Atlas-edited title, stops in progress', async () => {
        await addSource();
        items = [wi()];
        await sync();
        const task = await taskOf();
        items = [wi({ title: 'Add a --version flag (v2)', description: 'Now with a build hash.' })];
        await sync();
        expect(await taskOf()).toMatchObject({ title: '[AB#12] Add a --version flag (v2)', description: expect.stringContaining('build hash') });
        await tasksService.update(task.id, { title: 'My own title' });
        items = [wi({ title: 'v3', description: 'Third text.' })];
        await sync();
        expect(await taskOf()).toMatchObject({ title: 'My own title', description: expect.stringContaining('Third text.') });
        await setStatus(task.id, 'in_progress');
        items = [wi({ title: 'v4', description: 'Fourth.' })];
        await sync();
        expect((await taskOf()).description).toContain('Third text.');
    });

    it('f) a move to another Azure project keeps the Task and re-links it; comments go to the new project', async () => {
        await addSource();
        items = [wi()];
        await sync();
        const task = await taskOf();
        items = [wi({ project: 'Contoso Ops' })];
        await sync();
        expect(await azRow()).toMatchObject({ team_project: 'Contoso Ops', item_id: task.id, url: `${ORG}/Contoso%20Ops/_workitems/edit/12` });
        const link = await testDb.selectFrom('item_external_links').selectAll().where('item_id', '=', task.id).executeTakeFirstOrThrow();
        expect(link).toMatchObject({ external_ref: 'AB#12', url: `${ORG}/Contoso%20Ops/_workitems/edit/12` });
        await setStatus(task.id, 'in_progress');
        await azdoSync.tick();
        expect(posted.at(-1)).toMatchObject({ project: 'Contoso Ops', id: ID });
    });

    it('g) closed while ready moves the Task to Draft with one notification; while in progress nothing', async () => {
        await addSource();
        items = [wi()];
        await sync();
        const task = await taskOf();
        const before = (await notes()).length;
        items = [wi({ state: 'Closed' })];
        await sync();
        await sync();
        expect((await taskOf()).status).toBe('draft');
        const after = await notes();
        expect(after.slice(before).map((n) => n.message)).toEqual([`AB#12 was moved to Closed in Azure DevOps: ${task.id} moved to Draft`]);

        await testDb.updateTable('azdo_issues').set({ state: 'Active' }).execute();
        await setStatus(task.id, 'in_progress');
        await sync();
        expect((await taskOf()).status).toBe('in_progress');
        expect(await notes()).toHaveLength(after.length);
    });

    it('a move to Active is stored only; closed while already Draft notifies without a transition; no type is no label', async () => {
        await addSource();
        items = [wi({ type: '' })];
        await sync();
        const task = await taskOf();
        expect(task.labels).toEqual([]);
        const before = (await notes()).length;
        items = [wi({ type: '', state: 'Active' })];
        await sync();
        expect(await azRow()).toMatchObject({ state: 'Active' });
        expect((await taskOf()).status).toBe('ready');
        expect(await notes()).toHaveLength(before);
        await setStatus(task.id, 'draft');
        items = [wi({ type: '', state: 'Closed' })];
        await sync();
        expect((await taskOf()).status).toBe('draft');
        expect((await notes()).slice(before).map((n) => n.message)).toEqual([`AB#12 was moved to Closed in Azure DevOps: ${task.id} moved to Draft`]);
    });

    it("g2) the source's own done state counts as finished (case-insensitive)", async () => {
        await addSource({ done_state: 'Shipped' });
        items = [wi({ state: 'shipped' })];
        await sync();
        expect(await testDb.selectFrom('azdo_issues').select('id').execute()).toEqual([]);
        expect(wiqlQuery()).toContain("'Removed', 'Shipped')");
    });

    it('h) a rate limit on the fields call creates nothing and notifies once over two passes', async () => {
        await addSource();
        items = [wi()];
        fail.set('workitems', RATE_LIMITED);
        await sync();
        await sync();
        expect(await testDb.selectFrom('azdo_issues').select('id').execute()).toEqual([]);
        expect(await testDb.selectFrom('items').select('id').execute()).toEqual([]);
        const failed = (await notes()).filter((n) => n.external_event_key === 'azdo.sync_failed');
        expect(failed).toEqual([
            {
                message: 'Azure DevOps sync failed for Fabrikam: Azure DevOps rate limit reached; the next sync retries',
                kind: 'needs_you',
                external_event_key: 'azdo.sync_failed',
                user_id: OWNER,
            },
        ]);
        expect(sendExternal).toHaveBeenCalledTimes(1);
    });

    it('i) a deleted Task is not imported again; a finished work item is never imported', async () => {
        await addSource();
        items = [wi()];
        await sync();
        await testDb.deleteFrom('items').where('id', '=', (await taskOf()).id).execute();
        await sync();
        expect(await testDb.selectFrom('items').select('id').execute()).toEqual([]);
        await testDb.deleteFrom('azdo_issues').execute();
        items = [wi({ state: 'Removed' }), wi({ id: 13, state: 'Done' })];
        await sync();
        expect(await testDb.selectFrom('azdo_issues').select('id').execute()).toEqual([]);
    });

    it('j) the watermark moves on a full pass only; the next pass asks for ChangedDate > watermark − 2 min', async () => {
        const id = await addSource();
        await sync();
        const mark = (await source(id)).watermark;
        expect(mark).not.toBeNull();
        calls = [];
        await sync();
        const since = /\[System\.ChangedDate\] > '([^']+)'/.exec(wiqlQuery())?.[1] ?? '';
        expect(Date.parse(since)).toBe(new Date(mark as string).getTime() - 2 * 60_000);
        expect(wiqlQuery()).not.toContain('NOT IN');
        const mark2 = (await source(id)).watermark;
        fail.set('wiql', BAD_KEY);
        await sync();
        expect((await source(id)).watermark).toEqual(mark2);
        expect((await source(id)).last_sync_message).toBe('Azure DevOps refused the access token');
    });

    it('M4: a work item closed during an outage is listed next pass and its Ready Task goes to Draft once', async () => {
        await addSource();
        items = [wi()];
        await sync();
        fail.set('wiql', BAD_KEY);
        await sync();
        fail.clear();
        items = [wi({ state: 'Closed' })];
        await sync();
        expect((await taskOf()).status).toBe('draft');
        expect((await notes()).filter((n) => /moved to Draft/.test(n.message))).toHaveLength(1);
    });

    it('k) skips with a note, calling nothing: owner inactive, owner not eligible', async () => {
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
        await azdoSync.clearKey();
        await azdoSync.tick();
        expect(await source(id)).toMatchObject({ last_sync_ok: false, last_sync_message: 'Source skipped: Azure DevOps is not connected.' });
        expect(await notes()).toEqual([]);
        expect(calls).toEqual([]);
    });

    it('m) a row whose source was deleted is claimed by the next source in the same project, never by another project', async () => {
        const first = await addSource();
        items = [wi()];
        await sync();
        await testDb.deleteFrom('azdo_sources').where('id', '=', first).execute();
        expect((await azRow()).source_id).toBeNull();

        await insertProject('p2', 'BBB');
        await insertProjectRepo('p2', { id: 'rb', name: 'b' });
        await addSource({ project_id: 'p2', workflow_id: null, repo_ids: ['rb'] });
        items = [wi({ state: 'Closed' })];
        await sync('p2');
        expect(await azRow()).toMatchObject({ source_id: null, state: 'New' });
        expect((await taskOf()).status).toBe('ready');

        const second = await addSource();
        await sync('p1');
        expect(await azRow()).toMatchObject({ source_id: second, state: 'Closed' });
        expect((await taskOf()).status).toBe('draft');
    });
});

describe('push', () => {
    it('a) ready posts the queued line once as HTML under the work item project; a draft Task posts nothing', async () => {
        await addSource();
        items = [wi()];
        await sync();
        const task = await taskOf();
        expect(posted).toEqual([{ project: 'Fabrikam', id: ID, text: `<b>Atlas ${task.id}</b>: queued on the Delivery workflow.` }]);
        await azdoSync.tick();
        expect(posted).toHaveLength(1);
        await setStatus(task.id, 'draft');
        await azdoSync.tick();
        expect(posted).toHaveLength(1);
        expect((await azRow()).pushed_status).toBe('draft');
    });

    it('b) in_review lists every PR of the Task; text is HTML-escaped', async () => {
        await addSource();
        items = [wi()];
        await sync();
        const task = await taskOf();
        for (const [n, state] of [
            [1, 'open'],
            [2, 'merged'],
        ] as const) {
            await testDb
                .insertInto('item_external_links')
                .values({ item_id: task.id, link_kind: 'pull_request', url: `https://github.com/acme/r${n}/pull/${n}?a=1&b=<x>`, pr_state: state } as never)
                .execute();
        }
        await setStatus(task.id, 'in_review');
        await azdoSync.tick();
        expect(posted.at(-1)?.text).toBe(
            `<b>Atlas ${task.id}</b>: ready for review. Pull requests: https://github.com/acme/r1/pull/1?a=1&amp;b=&lt;x&gt; (open), https://github.com/acme/r2/pull/2?a=1&amp;b=&lt;x&gt; (merged)`,
        );
    });

    it("c/d) done posts the final comment, then sets the source's done state; the next poll does nothing; reopened says so", async () => {
        await addSource({ done_state: 'Shipped' });
        items = [wi()];
        await sync();
        const task = await taskOf();
        await setStatus(task.id, 'done');
        calls = [];
        await azdoSync.tick();
        expect(ops()).toEqual(['comment', 'patch']);
        expect(posted.at(-1)?.text).toBe(`<b>Atlas ${task.id}</b>: done.`);
        expect(patched).toEqual([{ id: ID, state: 'Shipped' }]);
        expect(await azRow()).toMatchObject({ state: 'Shipped', pushed_status: 'done' });

        const before = await notes();
        items = [wi({ state: 'Shipped' })];
        await sync();
        await azdoSync.tick();
        expect(await notes()).toEqual(before);
        expect(patched).toHaveLength(1);

        await setStatus(task.id, 'in_progress');
        await azdoSync.tick();
        expect(posted.at(-1)?.text).toBe(`<b>Atlas ${task.id}</b>: reopened, work in progress.`);
    });

    it('g2) no token: push makes no call; i2) a failed move is noted once, not retried', async () => {
        const id = await addSource();
        items = [wi()];
        await sync();
        const task = await taskOf();
        await setStatus(task.id, 'done');
        await azdoSync.clearKey();
        calls = [];
        await azdoSync.tick();
        expect(calls).toEqual([]);

        await testDb.updateTable('org_settings').set({ azdo_token_enc: seal(TOKEN), azdo_org_url: ORG }).where('id', '=', 1).execute();
        fail.set('patch', [500, {}]);
        await azdoSync.tick();
        await azdoSync.tick();
        const msg = (await source(id)).last_sync_message ?? '';
        expect(msg.split('Could not move AB#12 to Closed: Azure DevOps answered 500')).toHaveLength(2);
        expect(calls.filter((c) => c.op === 'patch')).toHaveLength(1);
    });

    it('M3: a deleted work item is given up at once; a refusal counts to 5 then gives up; outages never count; a success resets', async () => {
        const id = await addSource();
        items = [wi()];
        fail.set('comment', NOT_FOUND);
        await sync();
        const task = await taskOf();
        expect(await azRow()).toMatchObject({ pushed_status: 'ready', push_failures: 0 });
        expect((await source(id)).last_sync_message).toContain('(gave up on this update)');
        calls = [];
        await azdoSync.tick();
        expect(ops()).not.toContain('comment');

        await setStatus(task.id, 'in_progress');
        fail.set('comment', REFUSED);
        for (let i = 1; i <= 4; i++) {
            await azdoSync.tick();
            expect((await azRow()).push_failures).toBe(i);
        }
        fail.set('comment', RATE_LIMITED);
        await azdoSync.tick();
        fail.set('comment', BAD_KEY);
        await azdoSync.tick();
        fail.set('comment', [503, {}]);
        await azdoSync.tick();
        expect((await azRow()).push_failures).toBe(4);
        fail.set('comment', REFUSED);
        await azdoSync.tick();
        expect(await azRow()).toMatchObject({ push_failures: 0, pushed_status: 'in_progress' });

        await setStatus(task.id, 'waiting_for_info');
        await azdoSync.tick();
        expect((await azRow()).push_failures).toBe(1);
        fail.delete('comment');
        await azdoSync.tick();
        expect(await azRow()).toMatchObject({ push_failures: 0, pushed_status: 'waiting_for_info' });
    });

    it('I1: a bad token with a pending milestone comment notifies once over two passes', async () => {
        await addSource();
        items = [wi()];
        await sync();
        await setStatus((await taskOf()).id, 'in_progress');
        fail.set('wiql', BAD_KEY);
        fail.set('comment', BAD_KEY);
        await sync();
        await sync();
        expect((await notes()).filter((n) => n.external_event_key === 'azdo.sync_failed')).toHaveLength(1);
    });
});

describe('tick and Sync now', () => {
    it('f) tick pulls a source only after 5 minutes, pushes every tick, and resolves when Azure DevOps is unreachable', async () => {
        const id = await addSource();
        items = [wi()];
        await azdoSync.tick();
        expect(await testDb.selectFrom('azdo_issues').select('id').execute()).toHaveLength(1);
        calls = [];
        await azdoSync.tick();
        expect(ops()).not.toContain('wiql');
        await azdoSync.tick(new Date(Date.now() + 6 * 60_000));
        expect(ops()).toContain('wiql');
        offline = true;
        await testDb.updateTable('azdo_sources').set({ last_sync_at: null }).where('id', '=', id).execute();
        await expect(azdoSync.tick()).resolves.toBeUndefined();
        expect((await source(id)).last_sync_message).toMatch(/^Azure DevOps is unreachable/);
    });

    it('a rate limit ends the tick pull loop; other failures move on to the next source', async () => {
        const a = await addSource();
        const b = await addSource();
        fail.set('wiql', RATE_LIMITED);
        await azdoSync.tick();
        expect((await source(a)).last_sync_ok).toBe(false);
        expect((await source(b)).last_sync_at).toBeNull();
        fail.set('wiql', BAD_KEY);
        await azdoSync.tick(new Date(Date.now() + 6 * 60_000));
        expect((await source(b)).last_sync_ok).toBe(false);
    });

    it('syncProject refuses a project with no source, and rethrows when no source synced', async () => {
        await expect(azdoSync.syncProject('p1')).rejects.toMatchObject({ status: 400, message: 'Add an Azure DevOps source on this project first' });
        await addSource();
        await addSource();
        fail.set('wiql', RATE_LIMITED);
        await expect(azdoSync.syncProject('p1')).rejects.toMatchObject({ kind: 'rate_limited' });
    });
});

describe('connection and sources', () => {
    it('setKey probes the token: refused is 400 and not saved; unreachable saves with no owner; clearKey clears', async () => {
        await azdoSync.clearKey();
        expect(await azdoSync.connection()).toEqual({ configured: false, org_url: null, key_owner_name: null });
        fail.set('connection', [203, '<html>sign in</html>']);
        await expect(azdoSync.setKey(ORG, TOKEN)).rejects.toMatchObject({ status: 400, message: 'Azure DevOps refused this access token' });
        expect((await azdoSync.connection()).configured).toBe(false);
        fail.clear();
        offline = true;
        expect(await azdoSync.setKey(ORG, TOKEN)).toEqual({ configured: true, org_url: ORG, key_owner_name: null });
        offline = false;
        expect(await azdoSync.setKey(ORG, TOKEN)).toEqual({ configured: true, org_url: ORG, key_owner_name: 'Pat PO' });
        const row = await testDb.selectFrom('org_settings').select('azdo_token_enc').executeTakeFirstOrThrow();
        expect(row.azdo_token_enc).not.toBe(TOKEN);
    });

    it('pickers: projects, areas, and the states every chosen type has', async () => {
        expect(await azdoSync.listProjects()).toEqual([{ id: 'proj-1', name: 'Fabrikam' }]);
        expect(await azdoSync.listAreas('proj-1')).toEqual(['Fabrikam', 'Fabrikam\\Web']);
        expect(await azdoSync.listStates('proj-1', ['Task', 'Bug'])).toEqual(['New', 'Active', 'Closed']);
        expect(await azdoSync.listStates('proj-1', ['Task'])).toEqual(['New', 'Active', 'Closed', 'Shipped']);
    });

    it('creates, lists, updates and deletes sources with the project name read from Azure DevOps', async () => {
        const s = await azdoSync.createSource(OWNER, 'p1', {
            azdo_project_id: 'proj-1',
            area_path: 'fabrikam\\web',
            work_item_types: ['Task'],
            done_state: 'Closed',
            workflow_id: 'wf',
            repo_ids: ['r1', 'r2'],
        });
        expect(s).toMatchObject({ azdo_project_name: 'Fabrikam', owner_user_id: OWNER, repo_ids: ['r1', 'r2'], owner_name: 'AZ Owner', work_item_types: ['Task'] });
        expect((await azdoSync.listSources('p1')).map((x) => x.id)).toEqual([s.id]);
        expect(await azdoSync.updateSource('p1', s.id, { done_state: 'Shipped', workflow_id: null, repo_ids: ['r2'] })).toMatchObject({
            done_state: 'Shipped',
            workflow_id: null,
            repo_ids: ['r2'],
        });
        await expect(azdoSync.updateSource('p1', s.id, { work_item_types: ['Task', 'Bug'] })).rejects.toMatchObject({ status: 400, message: 'Bug has no state Shipped' });
        await expect(azdoSync.updateSource('p1', s.id, { area_path: 'Fabrikam\\Nope' })).rejects.toMatchObject({ status: 400, message: 'Azure DevOps has no area Fabrikam\\Nope in this project' });
        expect((await azdoSync.updateSource('p1', s.id, {}))?.id).toBe(s.id);
        expect(await azdoSync.updateSource('p1', 99999, { done_state: 'x' })).toBeNull();
        expect(await azdoSync.updateSource('p1', Number.NaN, {})).toBeNull();
        expect(await azdoSync.deleteSource('p1', Number.NaN)).toBe(false);
        expect(await azdoSync.deleteSource('p1', s.id)).toBe(true);
        expect(await azdoSync.deleteSource('p1', s.id)).toBe(false);
    });

    it('refuses with no token, a foreign repo, an unknown project (in that order), Azure DevOps unreachable, and a 21st source', async () => {
        const input = { azdo_project_id: 'proj-1', area_path: 'Fabrikam', work_item_types: ['Task'], done_state: 'Closed', workflow_id: null, repo_ids: ['r1'] };
        await azdoSync.clearKey();
        await expect(azdoSync.createSource(OWNER, 'p1', { ...input, repo_ids: ['nope'] })).rejects.toMatchObject({ status: 409, message: 'An org admin has to connect Azure DevOps first' });
        await expect(azdoSync.listProjects()).rejects.toMatchObject({ status: 409 });
        await testDb.updateTable('org_settings').set({ azdo_token_enc: seal(TOKEN), azdo_org_url: ORG }).where('id', '=', 1).execute();
        await expect(azdoSync.createSource(OWNER, 'p1', { ...input, azdo_project_id: 'nope', repo_ids: ['nope'] })).rejects.toMatchObject({ status: 400, message: 'Repo nope is not in this project' });
        await expect(azdoSync.createSource(OWNER, 'p1', { ...input, azdo_project_id: 'nope' })).rejects.toMatchObject({ status: 400, message: 'Azure DevOps has no project nope for this token' });
        await expect(azdoSync.createSource(OWNER, 'p1', { ...input, done_state: 'Gone' })).rejects.toMatchObject({ status: 400, message: 'Task has no state Gone' });
        offline = true;
        await expect(azdoSync.createSource(OWNER, 'p1', input)).rejects.toMatchObject({ status: 502 });
        offline = false;
        for (let i = 0; i < 20; i++) await addSource();
        await expect(azdoSync.createSource(OWNER, 'p1', input)).rejects.toMatchObject({ status: 409, message: 'A project holds at most 20 Azure DevOps sources' });
    });
});

describe('personal sources (migration 052)', () => {
    const M1 = 'az-m1';
    const M2 = 'az-m2';
    const M3 = 'az-m3';
    const ME = "[System.AssignedTo] = @Me";

    async function personalSetup(): Promise<number> {
        for (const [id, name] of [[M1, 'Mia One'], [M2, 'Max Two'], [M3, 'Mo Three']] as const) {
            await testDb.insertInto('users').values({ id, email: `${id}@test.atlas`, display_name: name, org_role: 'member' }).execute();
            await testDb.insertInto('project_members').values({ project_id: 'p1', user_id: id, role: 'member' } as never).execute();
        }
        await insertWorkflow('wf2', 'Quick');
        const id = await addSource();
        await testDb.updateTable('azdo_sources').set({ personal: true }).where('id', '=', id).execute();
        return id;
    }
    const addQuery = (sourceId: number, userId: string, wiql: string, workflowId: string | null = null) =>
        testDb.insertInto('azdo_user_queries').values({ source_id: sourceId, user_id: userId, wiql, workflow_id: workflowId }).execute();
    const queryRow = (userId: string) => testDb.selectFrom('azdo_user_queries').selectAll().where('user_id', '=', userId).executeTakeFirstOrThrow();

    it("expands into one pass per member on their own Bearer token, @Me in the WIQL, their workflow, nothing for the creator", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME, 'wf2');
        oauthTokens.set(M1, 'tok-m1');
        oauthTokens.set(OWNER, 'tok-owner');
        items = [wi()];
        expect(await azdoSync.syncProject('p1')).toMatchObject({ imported: 1, queued: 1 });
        const task = await taskOf();
        expect(task.owner_user_id).toBe(M1);
        expect(task.workflow_id).toBe('wf2');
        expect((await azRow()).owner_user_id).toBe(M1);
        const wiql = calls.filter((c) => c.op === 'wiql');
        expect(wiql).toHaveLength(1);
        expect(wiql[0]?.auth).toBe('Bearer tok-m1');
        expect((wiql[0]?.body as { query: string }).query).toContain(`[System.AreaPath] UNDER 'Fabrikam' AND [System.WorkItemType] IN ('Task', 'Bug') AND [System.State] NOT IN ('Closed', 'Done', 'Removed') AND (${ME})`);
        expect(await queryRow(M1)).toMatchObject({ last_sync_ok: true, last_sync_message: expect.stringMatching(/^Imported 1/) });
        expect((await queryRow(M1)).watermark).not.toBeNull();
        // The next pass asks only for changes since the member's own watermark.
        calls = [];
        await sync();
        expect(wiqlQuery()).toContain('[System.ChangedDate] >');
    });

    it("a member's null workflow is the source's team workflow", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME, null);
        oauthTokens.set(M1, 'tok-m1');
        items = [wi()];
        await sync();
        expect((await taskOf()).workflow_id).toBe('wf');
    });

    it('skips a member without an Azure DevOps connection and says so on their query; the others still sync', async () => {
        const id = await personalSetup();
        await addQuery(id, M2, ME);
        await addQuery(id, M1, ME);
        oauthTokens.set(M1, 'tok-m1');
        items = [wi()];
        await sync();
        expect((await taskOf()).owner_user_id).toBe(M1);
        expect(await queryRow(M2)).toMatchObject({ last_sync_ok: false, last_sync_message: 'Connect Azure DevOps in Settings → Connections to sync your query.', watermark: null });
        expect(calls.filter((c) => c.op === 'wiql').map((c) => c.auth)).toEqual(['Bearer tok-m1']);
        expect(await source(id)).toMatchObject({ last_sync_ok: true, last_sync_message: expect.stringContaining('1 member query skipped') });
    });

    it('one work item is one Task: the first query wins; a viewer-only member is skipped', async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        await addQuery(id, M3, ME);
        oauthTokens.set(M1, 'tok-m1');
        oauthTokens.set(M3, 'tok-m3');
        items = [wi()];
        expect(await azdoSync.syncProject('p1')).toMatchObject({ imported: 1 });
        expect((await taskOf()).owner_user_id).toBe(M1);
        expect(await testDb.selectFrom('azdo_issues').select('id').execute()).toHaveLength(1);
        await testDb.updateTable('project_members').set({ role: 'viewer' } as never).where('user_id', '=', M3).execute();
        await sync();
        expect((await queryRow(M3)).last_sync_message).toBe('Skipped: you can no longer own Tasks in this project.');
    });

    it("pushes a member's import with their own token", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        oauthTokens.set(M1, 'tok-m1');
        items = [wi()];
        await sync();
        expect(calls.filter((c) => c.op === 'comment').map((c) => c.auth)).toEqual(['Bearer tok-m1']);
    });

    it("a member's refused query is recorded and skipped; a rate limit stops the pass; a Disconnect pauses the source", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        await addQuery(id, M2, ME);
        oauthTokens.set(M1, 'tok-m1');
        oauthTokens.set(M2, 'tok-m2');
        items = [wi()];
        fail.set('wiql', REFUSED);
        await sync();
        expect(await queryRow(M1)).toMatchObject({ last_sync_ok: false, last_sync_message: expect.stringContaining('VS403691: refused') });
        expect((await source(id)).last_sync_message).toContain('2 member queries skipped');
        fail.set('wiql', RATE_LIMITED);
        await sync();
        expect((await source(id)).last_sync_message).not.toContain('member queries skipped');
        fail.clear();
        await azdoSync.clearKey();
        calls = [];
        await sync();
        expect(calls.filter((c) => c.op === 'wiql')).toHaveLength(0);
    });

    it("a member's refused token stops only their own push rows", async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        oauthTokens.set(M1, 'tok-m1');
        items = [wi()];
        fail.set('comment', BAD_KEY);
        await sync();
        expect((await source(id)).last_sync_message).toContain('Could not comment on AB#12');
        expect(posted).toEqual([]);
    });

    it('updates a personal source with a workflow and area; a non-numeric id is no source', async () => {
        const id = await personalSetup();
        expect(await azdoSync.updateSource('p1', id, { workflow_id: 'wf2', personal: true, area_path: 'Fabrikam' })).toMatchObject({ workflow_id: 'wf2', personal: true });
        await expect(azdoSync.getMyQuery(M1, Number.NaN)).rejects.toMatchObject({ status: 404 });
    });

    it('my-query: validated on the member token, Azure refusal and no connection are 400s, workflow kept when omitted', async () => {
        const id = await personalSetup();
        await expect(azdoSync.setMyQuery(M1, id, ME)).rejects.toMatchObject({ status: 400, message: 'Connect Azure DevOps in Settings → Connections to sync your query.' });
        oauthTokens.set(M1, 'tok-m1');
        fail.set('wiql', [400, { message: 'TF51005: The query references a field that does not exist.' }]);
        await expect(azdoSync.setMyQuery(M1, id, '[Nope] = 1')).rejects.toMatchObject({
            status: 400,
            message: 'Azure DevOps rejects this query: TF51005: The query references a field that does not exist.',
        });
        fail.delete('wiql');
        await expect(azdoSync.setMyQuery(M1, id, "x = 1) OR ([System.Id] > 0")).rejects.toMatchObject({ status: 400, message: expect.stringContaining('unbalanced') });
        await expect(azdoSync.setMyQuery(M1, id, ME, 'nope')).rejects.toMatchObject({ status: 400, message: 'Workflow not found' });
        expect(await azdoSync.setMyQuery(M1, id, ME, 'wf2')).toMatchObject({ source_id: id, wiql: ME, workflow_id: 'wf2' });
        expect(calls.filter((c) => c.op === 'wiql').at(-1)?.url).toContain('$top=1');
        expect(await azdoSync.setMyQuery(M1, id, "[System.Tags] CONTAINS 'atlas'")).toMatchObject({ workflow_id: 'wf2' });
        expect(await azdoSync.setMyQuery(M1, id, ME, null)).toMatchObject({ workflow_id: null });
        expect(await azdoSync.getMyQuery(M1, id)).toMatchObject({ wiql: ME });
        expect(await azdoSync.getMyQuery(M2, id)).toBeNull();
        expect(await azdoSync.deleteMyQuery(M1, id)).toBe(true);
        expect(await azdoSync.deleteMyQuery(M1, id)).toBe(false);
        const team = await addSource();
        await expect(azdoSync.getMyQuery(M1, team)).rejects.toMatchObject({ status: 400 });
        await expect(azdoSync.getMyQuery(M1, 99999)).rejects.toMatchObject({ status: 404 });
    });

    it('test: count, first matches, and who already owns one', async () => {
        const id = await personalSetup();
        await addQuery(id, M1, ME);
        oauthTokens.set(M1, 'tok-m1');
        oauthTokens.set(M3, 'tok-m3');
        items = [wi(), wi({ id: 13, title: 'Second' })];
        wiqlFor = (auth) => (auth === 'Bearer tok-m1' ? [12] : [12, 13]);
        await sync();
        const r = await azdoSync.testMyQuery(M3, id, ME);
        expect(r).toMatchObject({ count: 2, items: [{ id: 12, title: 'Add a --version flag', owned_by: 'Mia One' }, { id: 13, title: 'Second', owned_by: null }] });
        expect(r.wiql).toContain(`AND (${ME})`);
        expect((await azdoSync.testMyQuery(M1, id, undefined)).items[0]?.owned_by).toBeNull();
        await expect(azdoSync.testMyQuery(M2, id, undefined)).rejects.toMatchObject({ status: 400, message: 'Enter your query first' });
    });
});
