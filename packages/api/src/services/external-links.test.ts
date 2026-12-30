// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterEach, afterAll, vi } from 'vitest';

vi.mock('../routes/events.js', () => ({ broadcastSSE: vi.fn() }));
// No credential in runner mode: the Task owner's runner reads the PR with its `gh`.
vi.mock('./runner-rpc.js', async (importOriginal) => ({ ...(await importOriginal<typeof RunnerRpc>()), callRunner: vi.fn() }));
vi.mock('./runner-exec.js', async (importOriginal) => ({ ...(await importOriginal<typeof RunnerExec>()), userRunner: vi.fn() }));

import {
    externalLinks,
    parseGithubPrUrl,
    fetchGithubPrTitle,
    fetchGithubPrState,
    fetchGithubPr,
    fetchGithubCi,
    fetchGithubPrViaRunner,
} from './external-links.js';
import type * as RunnerRpc from './runner-rpc.js';
import type * as RunnerExec from './runner-exec.js';
import { callRunner, resetRunnerGateway } from './runner-rpc.js';
import { userRunner } from './runner-exec.js';
import { broadcastSSE } from '../routes/events.js';
import { credentialsService } from './credentials.js';
import { eventsLog } from './events-log.js';
import { testDb, truncateAll, closeTestDb } from '../../tests/_pg-db.js';
import { insertProject, insertItem } from '../../tests/_items.js';
import { connectFake, makeRunner, makeSharedRunner } from '../../tests/_fake-runner.js';
import type { RunnerRow } from './runners.js';
import type * as NodeChildProcess from 'node:child_process';

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL');
    // Items only — PR external links attach to any item type, but the
    // non-epic items need a parent epic.
    await insertItem({ id: 'ATL-EPIC', type: 'task', project_id: 'p1', title: 'Epic' });
    await insertItem({
        id: 'ATL-1',
        type: 'sub_task',
        project_id: 'p1',
        parent_id: 'ATL-EPIC',
        parent_type: 'task',
        title: 'Story',
    });
    await insertItem({
        id: 'ATL-2',
        type: 'sub_task',
        project_id: 'p1',
        parent_id: 'ATL-EPIC',
        parent_type: 'task',
        title: 'Bug',
    });
});

afterAll(async () => {
    await closeTestDb();
});

describe('parseGithubPrUrl', () => {
    it('parses a canonical GitHub PR URL', () => {
        expect(parseGithubPrUrl('https://github.com/foo/bar/pull/123')).toEqual({
            owner: 'foo',
            repo: 'bar',
            number: '123',
        });
    });

    it('accepts trailing slash and querystring/fragment', () => {
        expect(parseGithubPrUrl('https://github.com/foo/bar/pull/42/files')).toMatchObject({
            number: '42',
        });
        expect(parseGithubPrUrl('https://github.com/foo/bar/pull/42?x=y')).toMatchObject({
            number: '42',
        });
        expect(parseGithubPrUrl('https://github.com/foo/bar/pull/42#diff-0')).toMatchObject({
            number: '42',
        });
    });

    it('accepts http as well as https', () => {
        expect(parseGithubPrUrl('http://github.com/foo/bar/pull/9')).toMatchObject({ number: '9' });
    });

    it('rejects non-PR URLs', () => {
        expect(parseGithubPrUrl('https://github.com/foo/bar')).toBeNull();
        expect(parseGithubPrUrl('https://github.com/foo/bar/issues/123')).toBeNull();
        expect(parseGithubPrUrl('https://gitlab.com/foo/bar/-/merge_requests/1')).toBeNull();
        expect(parseGithubPrUrl('not-a-url')).toBeNull();
        expect(parseGithubPrUrl('')).toBeNull();
    });

    it('trims surrounding whitespace', () => {
        expect(parseGithubPrUrl('  https://github.com/foo/bar/pull/7  ')).toMatchObject({
            number: '7',
        });
    });
});

describe('fetchGithubPrTitle', () => {
    it('returns null for a non-PR URL without spawning gh', async () => {
        expect(await fetchGithubPrTitle('not-a-pr-url')).toBeNull();
    });

    it('returns null when gh fails (no auth / not installed / network error)', async () => {
        // Use a fake binary path so the spawn fails fast regardless of host
        // gh state. Sandbox-friendly — no network call required.
        const got = await fetchGithubPrTitle(
            'https://github.com/no-such-user/no-such-repo/pull/9999999',
            { PATH: '' },
        );
        expect(got).toBeNull();
    });

    // EL-EXTRA — covers the `typeof parsed.title === 'string' ? ... : null`
    // branch on the success path, which the two tests above never reach
    // (one short-circuits before spawning `gh`, the other only exercises
    // the catch block). Mocks `node:child_process`'s `execFile` so `gh` is
    // never actually spawned. Migrated from `exec` (shell string) to
    // `execFile` (array-form args) with the command-injection fix in
    // external-links.ts (Batch 1 audit).
    describe('with a mocked gh CLI', () => {
        beforeEach(() => {
            vi.resetModules();
        });

        afterEach(() => {
            vi.doUnmock('node:child_process');
            vi.resetModules();
        });

        it('returns the title when gh succeeds with a string title', async () => {
            vi.doMock('node:child_process', async () => {
                const actual =
                    await vi.importActual<typeof NodeChildProcess>(
                        'node:child_process',
                    );
                return {
                    ...actual,
                    execFile: (
                        _file: string,
                        _args: string[],
                        _opts: unknown,
                        cb: (err: unknown, res?: { stdout: string; stderr: string }) => void,
                    ) => {
                        cb(null, { stdout: JSON.stringify({ title: 'Add the thing' }), stderr: '' });
                    },
                };
            });
            const mod = await import('./external-links.js');
            const got = await mod.fetchGithubPrTitle('https://github.com/foo/bar/pull/1');
            expect(got).toBe('Add the thing');
        });

        it('returns null when gh succeeds but title is not a string', async () => {
            vi.doMock('node:child_process', async () => {
                const actual =
                    await vi.importActual<typeof NodeChildProcess>(
                        'node:child_process',
                    );
                return {
                    ...actual,
                    execFile: (
                        _file: string,
                        _args: string[],
                        _opts: unknown,
                        cb: (err: unknown, res?: { stdout: string; stderr: string }) => void,
                    ) => {
                        cb(null, { stdout: JSON.stringify({ title: null }), stderr: '' });
                    },
                };
            });
            const mod = await import('./external-links.js');
            const got = await mod.fetchGithubPrTitle('https://github.com/foo/bar/pull/1');
            expect(got).toBeNull();
        });
    });
});

describe('externalLinks.create', () => {
    const url = 'https://github.com/foo/bar/pull/42';

    it('inserts a new pull_request link and records an external_link event', async () => {
        const link = await externalLinks.create({
            itemId: 'ATL-1',
            url,
            linkKind: 'pull_request',
            title: 'Add the thing',
            externalRef: '42',
        });
        expect(link.id).toBeTypeOf('number');
        expect(link.item_id).toBe('ATL-1');
        expect(link.url).toBe(url);
        expect(link.title).toBe('Add the thing');
        expect(link.external_ref).toBe('42');

        const events = await eventsLog.list('ATL-1');
        const evt = events.find((e) => e.event_type === 'link_created' && e.field === 'external_link');
        expect(evt).toBeDefined();
        expect(evt?.to_value).toBe(url);
        expect(evt?.detail).toBe(`pull_request → ${url}`);
    });

    it('is idempotent on (item_id, url) — second call returns the same id', async () => {
        const a = await externalLinks.create({ itemId: 'ATL-1', url, linkKind: 'pull_request' });
        const b = await externalLinks.create({ itemId: 'ATL-1', url, linkKind: 'pull_request' });
        expect(b.id).toBe(a.id);
        // Second call must NOT emit a duplicate created event.
        const events = await eventsLog.list('ATL-1');
        expect(
            events.filter((e) => e.event_type === 'link_created' && e.field === 'external_link'),
        ).toHaveLength(1);
    });

    it('allows the same URL on a different item', async () => {
        const a = await externalLinks.create({ itemId: 'ATL-1', url, linkKind: 'pull_request' });
        const b = await externalLinks.create({ itemId: 'ATL-2', url, linkKind: 'pull_request' });
        expect(a.id).not.toBe(b.id);
        expect(a.item_id).toBe('ATL-1');
        expect(b.item_id).toBe('ATL-2');
    });

    it('persists nullable fields as null when omitted', async () => {
        const link = await externalLinks.create({ itemId: 'ATL-1', url, linkKind: 'pull_request' });
        expect(link.title).toBeNull();
        expect(link.external_ref).toBeNull();
        expect(link.created_by_run_id).toBeNull();
    });
});

describe('externalLinks.list', () => {
    it('returns links ordered newest-first', async () => {
        await externalLinks.create({
            itemId: 'ATL-1',
            url: 'https://github.com/o/r/pull/1',
            linkKind: 'pull_request',
        });
        await externalLinks.create({
            itemId: 'ATL-1',
            url: 'https://github.com/o/r/pull/2',
            linkKind: 'pull_request',
        });
        await externalLinks.create({
            itemId: 'ATL-1',
            url: 'https://github.com/o/r/pull/3',
            linkKind: 'pull_request',
        });
        const rows = await externalLinks.list('ATL-1');
        expect(rows).toHaveLength(3);
        expect(rows.map((r) => r.url)).toEqual([
            'https://github.com/o/r/pull/3',
            'https://github.com/o/r/pull/2',
            'https://github.com/o/r/pull/1',
        ]);
    });

    it('scopes by item_id', async () => {
        await externalLinks.create({
            itemId: 'ATL-1',
            url: 'https://github.com/o/r/pull/1',
            linkKind: 'pull_request',
        });
        await externalLinks.create({
            itemId: 'ATL-2',
            url: 'https://github.com/o/r/pull/2',
            linkKind: 'pull_request',
        });
        const onOne = await externalLinks.list('ATL-1');
        const onTwo = await externalLinks.list('ATL-2');
        expect(onOne).toHaveLength(1);
        expect(onTwo).toHaveLength(1);
        expect(onOne[0]?.url).toContain('/pull/1');
        expect(onTwo[0]?.url).toContain('/pull/2');
    });

    it('returns [] for an item with no links', async () => {
        expect(await externalLinks.list('ATL-1')).toEqual([]);
    });
});

describe('externalLinks.delete', () => {
    it('removes the row and records a link_deleted event', async () => {
        const url = 'https://github.com/foo/bar/pull/42';
        const link = await externalLinks.create({
            itemId: 'ATL-1',
            url,
            linkKind: 'pull_request',
        });
        await externalLinks.delete(link.id);
        expect(await externalLinks.list('ATL-1')).toEqual([]);
        const events = await eventsLog.list('ATL-1');
        const evt = events.find(
            (e) => e.event_type === 'link_deleted' && e.field === 'external_link',
        );
        expect(evt).toBeDefined();
        expect(evt?.to_value).toBe(url);
    });

    it('is a no-op (no event) when the link id is unknown', async () => {
        await externalLinks.delete(999_999);
        const events = await eventsLog.list('ATL-1');
        expect(events.filter((e) => e.event_type === 'link_deleted')).toHaveLength(0);
    });

    // items.pr_url is written by the workflow engine and is a separate column
    // from the link row; leaving it set kept the detail page rendering a PR the
    // Owner had just unlinked.
    it('clears items.pr_url when it points at the removed PR', async () => {
        const url = 'https://github.com/foo/bar/pull/42';
        await testDb.updateTable('items').set({ pr_url: url }).where('id', '=', 'ATL-1').execute();
        const link = await externalLinks.create({
            itemId: 'ATL-1',
            url,
            linkKind: 'pull_request',
        });
        await externalLinks.delete(link.id);
        const row = await testDb
            .selectFrom('items')
            .select('pr_url')
            .where('id', '=', 'ATL-1')
            .executeTakeFirst();
        expect(row?.pr_url).toBeNull();
    });

    it('leaves items.pr_url alone when it points at a different PR', async () => {
        const kept = 'https://github.com/foo/bar/pull/1';
        await testDb
            .updateTable('items')
            .set({ pr_url: kept })
            .where('id', '=', 'ATL-1')
            .execute();
        const link = await externalLinks.create({
            itemId: 'ATL-1',
            url: 'https://github.com/foo/bar/pull/2',
            linkKind: 'pull_request',
        });
        await externalLinks.delete(link.id);
        const row = await testDb
            .selectFrom('items')
            .select('pr_url')
            .where('id', '=', 'ATL-1')
            .executeTakeFirst();
        expect(row?.pr_url).toBe(kept);
    });
});

describe('external link cascade on item delete', () => {
    it('removes external links when the item is deleted', async () => {
        await externalLinks.create({
            itemId: 'ATL-1',
            url: 'https://github.com/o/r/pull/1',
            linkKind: 'pull_request',
        });
        await testDb.deleteFrom('items').where('id', '=', 'ATL-1').execute();
        const rows = await testDb
            .selectFrom('item_external_links')
            .selectAll()
            .execute();
        expect(rows).toEqual([]);
    });
});

describe('fetchGithubPrState', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function stubGithub(status: number, body: unknown) {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
        vi.stubGlobal('fetch', fetchMock);
        return fetchMock;
    }

    it('GETs the pulls endpoint with the bearer token and maps merged_at to merged', async () => {
        const fetchMock = stubGithub(200, { state: 'closed', merged_at: '2026-09-01T00:00:00Z' });
        expect(await fetchGithubPrState('https://github.com/foo/bar/pull/42', 'tok')).toBe('merged');
        const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(calledUrl).toBe('https://api.github.com/repos/foo/bar/pulls/42');
        expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok');
    });

    it('maps an unmerged closed PR to closed and anything else to open', async () => {
        stubGithub(200, { state: 'closed', merged_at: null });
        expect(await fetchGithubPrState('https://github.com/foo/bar/pull/1', 'tok')).toBe('closed');
        stubGithub(200, { state: 'open', merged_at: null });
        expect(await fetchGithubPrState('https://github.com/foo/bar/pull/1', 'tok')).toBe('open');
    });

    it('returns null on a GitHub error, a network failure, or a non-PR URL', async () => {
        stubGithub(404, { message: 'Not Found' });
        expect(await fetchGithubPrState('https://github.com/foo/bar/pull/1', 'tok')).toBeNull();
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
        expect(await fetchGithubPrState('https://github.com/foo/bar/pull/1', 'tok')).toBeNull();
        expect(await fetchGithubPrState('https://github.com/foo/bar/issues/1', 'tok')).toBeNull();
    });
});

describe('GitHub Enterprise Server host', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it('e) on GHES, parses only that host’s PR URLs and reads them from its API', async () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', 'ghe.example.com');
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ state: 'open' }), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        expect(parseGithubPrUrl('https://ghe.example.com/o/r/pull/7')).toEqual({ owner: 'o', repo: 'r', number: '7' });
        for (const bad of [
            'https://github.com/o/r/pull/7',
            'https://ghe.example.com.evil.io/o/r/pull/7',
            'https://ghe.example.com@evil.io/o/r/pull/7',
        ]) {
            expect(parseGithubPrUrl(bad)).toBeNull();
            expect(await fetchGithubPr(bad, 'tok')).toBeNull();
        }
        expect(fetchMock).not.toHaveBeenCalled();
        await fetchGithubPr('https://ghe.example.com/o/r/pull/7', 'tok');
        expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://ghe.example.com/api/v3/repos/o/r/pulls/7');
    });

    it('f) by default github.com still parses and a GHES URL does not', () => {
        expect(parseGithubPrUrl('https://github.com/o/r/pull/7')).not.toBeNull();
        expect(parseGithubPrUrl('https://ghe.example.com/o/r/pull/7')).toBeNull();
    });
});

describe('PR state refresh', () => {
    const url = 'https://github.com/foo/bar/pull/42';
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        vi.mocked(broadcastSSE).mockClear();
        await testDb
            .insertInto('credentials')
            .values({
                id: 'cred-1',
                label: 'GH PAT',
                host: 'github',
                kind: 'pat',
                username: 'octocat',
                token_encrypted: 'enc',
                token_fingerprint: 'fp',
                scope: 'repo',
                expires_at: null,
            })
            .execute();
        // ADR 0018 — the remote and its credential live on the repo.
        await testDb
            .updateTable('project_repos')
            .set({ credential_id: 'cred-1', git_url: 'https://github.com/foo/bar.git' })
            .where('id', '=', 'p1')
            .execute();
        vi.spyOn(credentialsService, 'getToken').mockResolvedValue('tok');
        fetchMock = vi.fn(async () =>
            new Response(JSON.stringify({ state: 'closed', merged_at: '2026-09-01T00:00:00Z' }), {
                status: 200,
            }),
        );
        vi.stubGlobal('fetch', fetchMock);
        await externalLinks.create({ itemId: 'ATL-1', url, linkKind: 'pull_request' });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    async function storedState() {
        return testDb
            .selectFrom('item_external_links')
            .select(['pr_state', 'pr_state_checked_at'])
            .where('item_id', '=', 'ATL-1')
            .executeTakeFirstOrThrow();
    }

    it('refreshPrStates fetches synchronously, persists the state and broadcasts the change', async () => {
        const links = await externalLinks.refreshPrStates('ATL-1');
        expect(links).toHaveLength(1);
        expect(links[0]?.pr_state).toBe('merged');
        expect(links[0]).not.toHaveProperty('pr_state_checked_at');
        expect((await storedState()).pr_state_checked_at).not.toBeNull();
        expect(broadcastSSE).toHaveBeenCalledWith({
            type: 'counts_changed',
            issueType: 'sub_task',
            issueId: 'ATL-1',
        }, expect.anything());
    });

    it('a credential whose token cannot be read leaves the link unchecked and calls nobody', async () => {
        vi.mocked(credentialsService.getToken).mockRejectedValue(new Error('cannot decrypt'));
        const links = await externalLinks.refreshPrStates('ATL-1');
        expect(links[0]?.pr_state).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        expect((await storedState()).pr_state_checked_at).toBeNull();
    });

    it('a GitHub error whose body cannot be read still stamps the check and keeps the state', async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 502, text: () => Promise.reject(new Error('socket reset')) } as never);
        const links = await externalLinks.refreshPrStates('ATL-1');
        expect(links[0]?.pr_state).toBeNull();
        expect((await storedState()).pr_state_checked_at).not.toBeNull();
    });

    describe('a merged Task PR', () => {
        const taskPr = 'https://github.com/foo/bar/pull/12';
        const statusOf = async (id: string) =>
            (await testDb.selectFrom('items').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;

        beforeEach(async () => {
            await testDb.updateTable('items').set({ status: 'in_review' }).where('id', 'in', ['ATL-EPIC', 'ATL-1', 'ATL-2']).execute();
            await externalLinks.create({ itemId: 'ATL-EPIC', url: taskPr, linkKind: 'pull_request' });
        });

        it('closes the Task and the sub-tasks it was reviewed with', async () => {
            await externalLinks.refreshPrStates('ATL-EPIC');
            expect(await statusOf('ATL-EPIC')).toBe('done');
            expect(await statusOf('ATL-1')).toBe('done');
            expect(await statusOf('ATL-2')).toBe('done');
        });

        it('leaves the Task in review while a sub-task is still open', async () => {
            await testDb.updateTable('items').set({ status: 'in_progress' }).where('id', '=', 'ATL-2').execute();
            await externalLinks.refreshPrStates('ATL-EPIC');
            expect(await statusOf('ATL-1')).toBe('done');
            expect(await statusOf('ATL-2')).toBe('in_progress');
            expect(await statusOf('ATL-EPIC')).toBe('in_review');
        });

        it('the scheduler tick checks in-review Tasks without anyone opening them', async () => {
            await externalLinks.syncReviewedTaskPrs();
            expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/pulls/12'), expect.anything());
            expect(await statusOf('ATL-EPIC')).toBe('done');
        });

        it('with a PR per repo, the Task closes only when the last one merges (ADR 0017)', async () => {
            const webPr = 'https://github.com/foo/web/pull/3';
            await externalLinks.create({ itemId: 'ATL-EPIC', url: webPr, linkKind: 'pull_request' });
            let webMerged = false;
            fetchMock.mockImplementation(
                async (u: string) =>
                    new Response(
                        JSON.stringify(
                            u.includes('/web/') && !webMerged
                                ? { state: 'open', merged_at: null }
                                : { state: 'closed', merged_at: '2026-09-01T00:00:00Z' }
                        ),
                        { status: 200 }
                    )
            );
            await externalLinks.refreshPrStates('ATL-EPIC');
            expect(await statusOf('ATL-EPIC')).toBe('in_review');

            webMerged = true;
            await externalLinks.refreshPrStates('ATL-EPIC');
            expect(await statusOf('ATL-EPIC')).toBe('done');
        });

        it('a pushed branch on a generic repo keeps a multi-repo Task open after its PR merges (ADR 0042)', async () => {
            await externalLinks.create({ itemId: 'ATL-EPIC', url: 'https://git.example.com/acme/api/src/branch/atlas/x', linkKind: 'branch' });
            await externalLinks.refreshPrStates('ATL-EPIC');
            expect(await statusOf('ATL-EPIC')).toBe('in_review');
        });

        it('a Task that also works on a generic repo stays in review when its PRs merge, even with no branch link', async () => {
            await testDb
                .insertInto('project_repos')
                .values({ id: 'repo-gen', project_id: 'p1', name: 'api', git_url: 'https://git.example.com/acme/api.git', git_path: '/tmp/api', credential_id: null })
                .execute();
            const firstRepo = (await testDb.selectFrom('project_repos').select('id').where('project_id', '=', 'p1').where('id', '!=', 'repo-gen').executeTakeFirstOrThrow()).id;
            await testDb.updateTable('items').set({ repo_ids: JSON.stringify([firstRepo, 'repo-gen']) } as never).where('id', '=', 'ATL-EPIC').execute();
            await externalLinks.refreshPrStates('ATL-EPIC');
            expect(await statusOf('ATL-EPIC')).toBe('in_review');

            // Only GitHub repos: the merge closes it as before.
            await testDb.updateTable('items').set({ repo_ids: JSON.stringify([firstRepo]) } as never).where('id', '=', 'ATL-EPIC').execute();
            await testDb.updateTable('item_external_links').set({ pr_state: null }).where('item_id', '=', 'ATL-EPIC').execute();
            await externalLinks.refreshPrStates('ATL-EPIC');
            expect(await statusOf('ATL-EPIC')).toBe('done');
        });

        it("checks each PR with the credential of the repo it belongs to", async () => {
            await testDb
                .insertInto('credentials')
                .values({
                    id: 'cred-web',
                    label: 'Web PAT',
                    host: 'github',
                    kind: 'pat',
                    username: 'octocat',
                    token_encrypted: 'enc',
                    token_fingerprint: 'fp2',
                    scope: 'repo',
                    expires_at: null,
                })
                .execute();
            await testDb
                .insertInto('project_repos')
                .values({
                    id: 'repo-web',
                    project_id: 'p1',
                    name: 'web',
                    git_url: 'https://github.com/foo/web.git',
                    git_path: '/tmp/web',
                    credential_id: 'cred-web',
                })
                .execute();
            vi.mocked(credentialsService.getToken).mockImplementation(async (id: string) => (id === 'cred-web' ? 'tok-web' : 'tok'));
            await externalLinks.create({ itemId: 'ATL-EPIC', url: 'https://github.com/foo/web/pull/3', linkKind: 'pull_request' });

            await externalLinks.refreshPrStates('ATL-EPIC');

            const auth = (needle: string) =>
                (fetchMock.mock.calls.find(([u]) => String(u).includes(needle))?.[1] as { headers: Record<string, string> })
                    .headers['Authorization'];
            expect(auth('/foo/web/pulls/3')).toBe('Bearer tok-web');
            expect(auth('/foo/bar/pulls/12')).toBe('Bearer tok');
        });

        it('an open PR closes nothing', async () => {
            fetchMock.mockResolvedValue(new Response(JSON.stringify({ state: 'open', merged_at: null }), { status: 200 }));
            await externalLinks.syncReviewedTaskPrs();
            expect(await statusOf('ATL-EPIC')).toBe('in_review');
            expect(await statusOf('ATL-1')).toBe('in_review');
        });
    });

    it('does not broadcast when the state is unchanged', async () => {
        await externalLinks.refreshPrStates('ATL-1');
        vi.mocked(broadcastSSE).mockClear();
        await externalLinks.refreshPrStates('ATL-1');
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(broadcastSSE).not.toHaveBeenCalled();
    });

    it('stamps checked_at but keeps the last state when the lookup fails', async () => {
        await externalLinks.refreshPrStates('ATL-1');
        await testDb.updateTable('item_external_links').set({ pr_state_checked_at: null }).execute();
        fetchMock.mockResolvedValueOnce(new Response('{}', { status: 502 }));
        const links = await externalLinks.refreshPrStates('ATL-1');
        expect(links[0]?.pr_state).toBe('merged');
        expect((await storedState()).pr_state_checked_at).not.toBeNull();
    });

    it('skips GitHub entirely when the repo has no credential', async () => {
        vi.mocked(userRunner).mockClear();
        vi.mocked(callRunner).mockClear();
        await testDb.updateTable('project_repos').set({ credential_id: null }).where('id', '=', 'p1').execute();
        const links = await externalLinks.refreshPrStates('ATL-1');
        expect(links[0]?.pr_state).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        // ATLAS_EXECUTION=local keeps it that way: no runner is asked.
        expect(userRunner).not.toHaveBeenCalled();
        expect(callRunner).not.toHaveBeenCalled();
    });

    describe('no credential, runner mode: the Task owner’s runner reads the PR with its gh', () => {
        const taskPr = 'https://github.com/foo/bar/pull/12';
        const gh = (pr: object) => vi.mocked(callRunner).mockResolvedValue({ json: JSON.stringify(pr) });
        const statusOf = async (id: string) =>
            (await testDb.selectFrom('items').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;

        beforeEach(async () => {
            vi.stubEnv('ATLAS_EXECUTION', 'runner');
            vi.mocked(callRunner).mockReset();
            vi.mocked(userRunner).mockReset().mockResolvedValue('runner-1');
            await testDb.updateTable('project_repos').set({ credential_id: null }).where('id', '=', 'p1').execute();
            await testDb.updateTable('items').set({ status: 'in_review' }).where('id', 'in', ['ATL-EPIC', 'ATL-1', 'ATL-2']).execute();
            await externalLinks.create({ itemId: 'ATL-EPIC', url: taskPr, linkKind: 'pull_request' });
        });

        afterEach(() => vi.unstubAllEnvs());

        it('a merged PR closes the Task on the scheduler tick, as the credential path would', async () => {
            gh({ state: 'MERGED', headRefOid: 'sha9', statusCheckRollup: [] });
            await externalLinks.syncReviewedTaskPrs();
            expect(userRunner).toHaveBeenCalledWith(null);
            expect(callRunner).toHaveBeenCalledWith(
                'runner-1',
                'local.rpc',
                { op: 'gh.prView', url: taskPr, fields: ['state', 'headRefOid', 'statusCheckRollup'], identity: null },
                expect.anything(),
            );
            expect(fetchMock).not.toHaveBeenCalled();
            expect(await statusOf('ATL-EPIC')).toBe('done');
        });

        it('no runner online: skipped silently and left unchecked, so the next tick retries', async () => {
            vi.mocked(userRunner).mockRejectedValue(new Error('No runner online'));
            await externalLinks.syncReviewedTaskPrs();
            expect(callRunner).not.toHaveBeenCalled();
            const row = await testDb.selectFrom('item_external_links').select(['pr_state', 'pr_state_checked_at']).where('url', '=', taskPr).executeTakeFirstOrThrow();
            expect(row).toEqual({ pr_state: null, pr_state_checked_at: null });
            expect(await statusOf('ATL-EPIC')).toBe('in_review');
        });

        describe('the owner has no runner online', () => {
            let shared: RunnerRow;
            beforeEach(async () => {
                resetRunnerGateway();
                vi.mocked(userRunner).mockRejectedValue(new Error('No runner online'));
                shared = await makeSharedRunner();
                const older = await makeSharedRunner('build-00');
                await testDb
                    .insertInto('workflows')
                    .values({ id: 'wf-1', project_id: 'p1', name: 'W', graph: JSON.stringify({ nodes: [], edges: [] }) } as never)
                    .execute();
                await testDb
                    .insertInto('workflow_runs')
                    .values([
                        { id: 'run-old', workflow_id: 'wf-1', project_id: 'p1', item_id: 'ATL-EPIC', status: 'completed', runner_id: older.id, graph_snapshot: '{}', started_at: '2026-01-01T00:00:00Z' },
                        { id: 'run-new', workflow_id: 'wf-1', project_id: 'p1', item_id: 'ATL-EPIC', status: 'completed', runner_id: shared.id, graph_snapshot: '{}', started_at: '2026-02-01T00:00:00Z' },
                    ] as never)
                    .execute();
            });
            afterEach(() => resetRunnerGateway());

            it('b) the PR is read through the runner that ran the Task', async () => {
                await connectFake(shared);
                gh({ state: 'MERGED', headRefOid: 'sha9', statusCheckRollup: [] });
                await externalLinks.syncReviewedTaskPrs();
                expect(vi.mocked(callRunner).mock.calls[0]?.[0]).toBe(shared.id);
                const row = await testDb.selectFrom('item_external_links').select('pr_state').where('url', '=', taskPr).executeTakeFirstOrThrow();
                expect(row.pr_state).toBe('merged');
            });

            it('b3) the latest run was on someone\'s personal runner: never borrowed for the PR read', async () => {
                const personal = await makeRunner();
                await testDb
                    .insertInto('workflow_runs')
                    .values({ id: 'run-newest', workflow_id: 'wf-1', project_id: 'p1', item_id: 'ATL-EPIC', status: 'completed', runner_id: personal.id, graph_snapshot: '{}', started_at: '2026-03-01T00:00:00Z' } as never)
                    .execute();
                await connectFake(personal);
                await connectFake(shared);
                await externalLinks.syncReviewedTaskPrs();
                expect(callRunner).not.toHaveBeenCalled();
            });

            it('b2) that runner offline too: skipped, unchecked, retried next tick', async () => {
                await externalLinks.syncReviewedTaskPrs();
                expect(callRunner).not.toHaveBeenCalled();
                const row = await testDb.selectFrom('item_external_links').select(['pr_state', 'pr_state_checked_at']).where('url', '=', taskPr).executeTakeFirstOrThrow();
                expect(row).toEqual({ pr_state: null, pr_state_checked_at: null });
            });
        });

        it('a failing gh is a failed lookup: stamped, state kept', async () => {
            vi.mocked(callRunner).mockRejectedValue(new Error('gh: not logged in'));
            await externalLinks.syncReviewedTaskPrs();
            const row = await testDb.selectFrom('item_external_links').select(['pr_state', 'pr_state_checked_at']).where('url', '=', taskPr).executeTakeFirstOrThrow();
            expect(row.pr_state).toBeNull();
            expect(row.pr_state_checked_at).not.toBeNull();
        });
    });

    it('list returns immediately and refreshes never-checked links in the background', async () => {
        const links = await externalLinks.list('ATL-1');
        expect(links[0]?.pr_state).toBeNull();
        await vi.waitFor(async () => expect((await storedState()).pr_state).toBe('merged'));
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('list does not re-check a link checked within the last 5 minutes', async () => {
        await externalLinks.refreshPrStates('ATL-1');
        fetchMock.mockClear();
        await externalLinks.list('ATL-1');
        // Give a (wrongly) scheduled background refresh time to hit fetch.
        await new Promise((r) => setTimeout(r, 50));
        expect(fetchMock).not.toHaveBeenCalled();

        await testDb
            .updateTable('item_external_links')
            .set({ pr_state_checked_at: new Date(Date.now() - 6 * 60_000).toISOString() })
            .execute();
        await externalLinks.list('ATL-1');
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    });
});

describe('CI on a PR (migration 023)', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    // Routes by path so the PR, check-runs and status reads each get their own body.
    function stubRoutes(routes: Record<string, unknown>) {
        const fetchMock = vi.fn(async (u: string) => {
            const hit = Object.entries(routes).find(([needle]) => String(u).includes(needle));
            if (!hit || hit[1] === 500) return new Response('{}', { status: 500 });
            return new Response(JSON.stringify(hit[1]), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        return fetchMock;
    }

    it('fetchGithubPr returns the head sha alongside the state', async () => {
        stubRoutes({ '/pulls/1': { state: 'open', merged_at: null, head: { sha: 'abc' } } });
        expect(await fetchGithubPr('https://github.com/foo/bar/pull/1', 'tok')).toEqual({ state: 'open', headSha: 'abc' });
        stubRoutes({ '/pulls/1': { state: 'open', merged_at: null } });
        expect(await fetchGithubPr('https://github.com/foo/bar/pull/1', 'tok')).toEqual({ state: 'open', headSha: null });
    });

    it('fetchGithubCi reads check-runs and statuses for the commit and folds them', async () => {
        const fetchMock = stubRoutes({
            '/check-runs': { check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure', output: { title: '2 failed' } }] },
            '/status': { state: 'pending', statuses: [] },
        });
        expect(await fetchGithubCi('https://github.com/foo/bar/pull/1', 'abc', 'tok')).toEqual({
            state: 'failure',
            failing: [{ name: 'test', detail: '2 failed' }],
        });
        const urls = fetchMock.mock.calls.map(([u]) => String(u));
        expect(urls).toContain('https://api.github.com/repos/foo/bar/commits/abc/check-runs?per_page=100');
        expect(urls).toContain('https://api.github.com/repos/foo/bar/commits/abc/status?per_page=100');
    });

    it('fetchGithubPrViaRunner folds gh’s GraphQL rollup into the REST shapes', async () => {
        const read = (pr: unknown) => {
            vi.mocked(callRunner).mockResolvedValueOnce({ json: typeof pr === 'string' ? pr : JSON.stringify(pr) });
            return fetchGithubPrViaRunner('runner-1', 'https://github.com/foo/bar/pull/1');
        };
        expect(
            await read({
                state: 'OPEN',
                headRefOid: 'abc',
                statusCheckRollup: [
                    { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
                    { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
                    { __typename: 'StatusContext', context: 'ci/legacy', state: 'ERROR', description: 'broke' },
                ],
            }),
        ).toEqual({ state: 'open', headSha: 'abc', ci: { state: 'failure', failing: [{ name: 'test', detail: null }, { name: 'ci/legacy', detail: 'broke' }] } });
        expect(await read({ state: 'OPEN', headRefOid: 'abc', statusCheckRollup: [{ __typename: 'StatusContext', context: 'req', state: 'EXPECTED' }] })).toMatchObject({ ci: { state: 'pending' } });
        expect(await read({ state: 'OPEN' })).toEqual({ state: 'open', headSha: null, ci: { state: null, failing: [] } });
        expect(await read({ state: 'CLOSED', headRefOid: 'abc' })).toEqual({ state: 'closed', headSha: 'abc', ci: null });
        expect(await read('not json{')).toBeNull();
        expect(await fetchGithubPrViaRunner('runner-1', 'https://github.com/foo/bar/issues/1')).toBeNull();
    });

    it('fetchGithubCi follows rel="next" on both reads; a failing or off-host next page, or pages without end, is null', async () => {
        const B = 'https://api.github.com/repos/foo/bar/commits/abc';
        // Each URL's [status, body, next URL]; a missing URL is a 500.
        const stubPages = (pages: Record<string, [number, unknown, string?]>) => {
            const fetchMock = vi.fn(async (u: string) => {
                const [status, body, next] = pages[String(u)] ?? [500, {}];
                return new Response(JSON.stringify(body), { status, headers: next ? { Link: `<${next}>; rel="next", <${B}/x?page=9>; rel="last"` } : {} });
            });
            vi.stubGlobal('fetch', fetchMock);
            return fetchMock;
        };
        const pass = { name: 'a', status: 'completed', conclusion: 'success' };
        const pages: Record<string, [number, unknown, string?]> = {
            [`${B}/check-runs?per_page=100`]: [200, { total_count: 2, check_runs: [pass] }, `${B}/check-runs?per_page=100&page=2`],
            [`${B}/check-runs?per_page=100&page=2`]: [200, { total_count: 2, check_runs: [{ name: 'late', status: 'completed', conclusion: 'failure' }] }],
            [`${B}/status?per_page=100`]: [200, { total_count: 2, statuses: [{ context: 'ci/a', state: 'success' }] }, `${B}/status?per_page=100&page=2`],
            [`${B}/status?per_page=100&page=2`]: [200, { total_count: 2, statuses: [{ context: 'ci/b', state: 'error', description: 'broke' }] }],
        };
        const fetchMock = stubPages(pages);
        // The red check and the red status are only on page 2.
        expect(await fetchGithubCi('https://github.com/foo/bar/pull/1', 'abc', 'tok')).toEqual({
            state: 'failure',
            failing: [{ name: 'late', detail: null }, { name: 'ci/b', detail: 'broke' }],
        });
        expect(fetchMock).toHaveBeenCalledTimes(4);
        stubPages({ ...pages, [`${B}/status?per_page=100&page=2`]: [500, {}] });
        expect(await fetchGithubCi('https://github.com/foo/bar/pull/1', 'abc', 'tok')).toBeNull();
        // A next link off the API base is never fetched: the token stays on api.github.com.
        const off = stubPages({ ...pages, [`${B}/check-runs?per_page=100`]: [200, { check_runs: [pass] }, 'https://evil.example/repos/foo/bar/commits/abc/check-runs?page=2'] });
        expect(await fetchGithubCi('https://github.com/foo/bar/pull/1', 'abc', 'tok')).toBeNull();
        expect(off.mock.calls.map(([u]) => String(u)).some((u) => u.startsWith('https://evil.example'))).toBe(false);
        // A server whose next link never ends: given up after 50 pages.
        const loop = stubPages({ ...pages, [`${B}/check-runs?per_page=100`]: [200, { check_runs: [pass] }, `${B}/check-runs?per_page=100`] });
        expect(await fetchGithubCi('https://github.com/foo/bar/pull/1', 'abc', 'tok')).toBeNull();
        expect(loop.mock.calls.filter(([u]) => String(u).includes('/check-runs'))).toHaveLength(50);
    });

    it('fetchGithubCi tolerates missing arrays, and is null when either lookup fails or the URL is not a PR', async () => {
        stubRoutes({ '/check-runs': {}, '/status': {} });
        expect(await fetchGithubCi('https://github.com/foo/bar/pull/1', 'abc', 'tok')).toEqual({ state: null, failing: [] });
        stubRoutes({ '/check-runs': { check_runs: [] }, '/status': 500 });
        expect(await fetchGithubCi('https://github.com/foo/bar/pull/1', 'abc', 'tok')).toBeNull();
        expect(await fetchGithubCi('https://github.com/foo/bar/issues/1', 'abc', 'tok')).toBeNull();
    });

    describe('during the PR refresh', () => {
        const url = 'https://github.com/foo/bar/pull/5';

        beforeEach(async () => {
            vi.mocked(broadcastSSE).mockClear();
            await testDb
                .insertInto('credentials')
                .values({
                    id: 'cred-1',
                    label: 'GH PAT',
                    host: 'github',
                    kind: 'pat',
                    username: 'octocat',
                    token_encrypted: 'enc',
                    token_fingerprint: 'fp',
                    scope: 'repo',
                    expires_at: null,
                })
                .execute();
            await testDb
                .updateTable('project_repos')
                .set({ credential_id: 'cred-1', git_url: 'https://github.com/foo/bar.git' })
                .where('id', '=', 'p1')
                .execute();
            vi.spyOn(credentialsService, 'getToken').mockResolvedValue('tok');
            await externalLinks.create({ itemId: 'ATL-1', url, linkKind: 'pull_request' });
        });

        it('persists CI for an open PR and exposes it on the link', async () => {
            stubRoutes({
                '/pulls/5': { state: 'open', merged_at: null, head: { sha: 'sha1' } },
                '/check-runs': { check_runs: [{ name: 'lint', status: 'completed', conclusion: 'failure' }] },
                '/status': { statuses: [] },
            });
            const [link] = await externalLinks.refreshPrStates('ATL-1');
            expect(link?.ci_state).toBe('failure');
            expect(link?.ci_failing_checks).toEqual([{ name: 'lint', detail: null }]);
            const row = await testDb.selectFrom('item_external_links').selectAll().executeTakeFirstOrThrow();
            expect(row.ci_head_sha).toBe('sha1');
            expect(row.ci_checked_at).not.toBeNull();
            // A sub-task has no PR of its own to follow through on.
            expect(row.ci_handled_sha).toBeNull();
            expect(broadcastSSE).toHaveBeenCalled();
        });

        it('broadcasts when only the CI changed', async () => {
            const routes: Record<string, unknown> = {
                '/pulls/5': { state: 'open', merged_at: null, head: { sha: 'sha1' } },
                '/check-runs': { check_runs: [{ name: 'a', status: 'in_progress' }] },
                '/status': { statuses: [] },
            };
            stubRoutes(routes);
            await externalLinks.refreshPrStates('ATL-1');
            vi.mocked(broadcastSSE).mockClear();
            routes['/check-runs'] = { check_runs: [{ name: 'a', status: 'completed', conclusion: 'success' }] };
            const [link] = await externalLinks.refreshPrStates('ATL-1');
            expect(link?.ci_state).toBe('success');
            expect(broadcastSSE).toHaveBeenCalledTimes(1);
        });

        it('keeps the last CI reading when the CI lookup fails, and skips CI for a merged PR', async () => {
            const routes: Record<string, unknown> = {
                '/pulls/5': { state: 'open', merged_at: null, head: { sha: 'sha1' } },
                '/check-runs': { check_runs: [{ name: 'a', status: 'completed', conclusion: 'success' }] },
                '/status': { statuses: [] },
            };
            const fetchMock = stubRoutes(routes);
            await externalLinks.refreshPrStates('ATL-1');
            routes['/status'] = 500;
            expect((await externalLinks.refreshPrStates('ATL-1'))[0]?.ci_state).toBe('success');

            routes['/pulls/5'] = { state: 'closed', merged_at: '2026-09-01T00:00:00Z', head: { sha: 'sha1' } };
            fetchMock.mockClear();
            const [link] = await externalLinks.refreshPrStates('ATL-1');
            expect(link?.pr_state).toBe('merged');
            expect(link?.ci_state).toBe('success');
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it('a link never checked for CI reads as no CI', async () => {
            stubRoutes({});
            const [link] = await externalLinks.list('ATL-1');
            expect(link?.ci_state).toBeNull();
            expect(link?.ci_failing_checks).toEqual([]);
        });
    });
});

describe('GitLab merge requests beside GitHub pull requests', () => {
    const ghPr = 'https://github.com/foo/bar/pull/12';
    const glMr = 'https://gitlab.com/acme/other/-/merge_requests/4';
    type Init = { headers: Record<string, string> };
    let fetchMock: ReturnType<typeof vi.fn>;
    let mrState: string;

    beforeEach(async () => {
        const cred = (id: string, host: 'github' | 'gitlab') => ({
            id,
            label: id,
            host,
            kind: 'pat' as const,
            username: 'u',
            token_encrypted: 'enc',
            token_fingerprint: id,
            scope: 'repo',
            expires_at: null,
        });
        await testDb.insertInto('credentials').values([cred('cred-gh', 'github'), cred('cred-gl', 'gitlab')]).execute();
        await testDb.updateTable('project_repos').set({ credential_id: 'cred-gh', git_url: 'https://github.com/foo/bar.git' }).where('id', '=', 'p1').execute();
        await testDb
            .insertInto('project_repos')
            .values({ id: 'repo-gl', project_id: 'p1', name: 'gl', git_url: 'https://gitlab.com/acme/api.git', git_path: '/tmp/gl', credential_id: 'cred-gl', position: 1 })
            .execute();
        vi.spyOn(credentialsService, 'getToken').mockImplementation(async (id: string) => (id === 'cred-gl' ? 'glpat-gl' : 'ghp_gh'));
        mrState = 'opened';
        fetchMock = vi.fn(async (u: string) => {
            const body = u.includes('/api/v4/')
                ? { state: mrState, sha: 'g1', head_pipeline: { id: 1, status: 'success' } }
                : u.includes('/pulls/')
                  ? { state: 'open', merged_at: null, head: { sha: 'h1' } }
                  : { check_runs: [], statuses: [] };
            return new Response(JSON.stringify(body), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await testDb.updateTable('items').set({ status: 'in_review' }).where('id', 'in', ['ATL-EPIC', 'ATL-1', 'ATL-2']).execute();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const callsTo = (needle: string) => fetchMock.mock.calls.filter(([u]) => String(u).includes(needle)).map(([u, init]) => ({ url: String(u), ...(init as Init) }));

    it("g) a project with a GitHub and a GitLab repo reads each PR with its own provider's credential", async () => {
        await externalLinks.create({ itemId: 'ATL-EPIC', url: ghPr, linkKind: 'pull_request' });
        await externalLinks.create({ itemId: 'ATL-EPIC', url: glMr, linkKind: 'pull_request' });
        const links = await externalLinks.refreshPrStates('ATL-EPIC');
        expect(links.map((l) => [l.url, l.pr_state, l.ci_state])).toEqual(
            expect.arrayContaining([
                [ghPr, 'open', null],
                [glMr, 'open', 'success'],
            ]),
        );
        const githubCalls = callsTo('api.github.com');
        const gitlabCalls = callsTo('https://gitlab.com/api/v4/');
        expect(githubCalls.length).toBeGreaterThan(0);
        expect(githubCalls.every((c) => c.headers['Authorization'] === 'Bearer ghp_gh')).toBe(true);
        expect(gitlabCalls.map((c) => c.url)).toEqual(['https://gitlab.com/api/v4/projects/acme%2Fother/merge_requests/4']);
        expect(gitlabCalls.every((c) => c.headers['PRIVATE-TOKEN'] === 'glpat-gl')).toBe(true);
        expect(gitlabCalls.some((c) => c.headers['Authorization'])).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(githubCalls.length + gitlabCalls.length);
    });

    it('h) a merged MR closes the Task in review, as a merged PR does', async () => {
        mrState = 'merged';
        await externalLinks.create({ itemId: 'ATL-EPIC', url: glMr, linkKind: 'pull_request' });
        await externalLinks.syncReviewedTaskPrs();
        const status = await testDb.selectFrom('items').select('status').where('id', '=', 'ATL-EPIC').executeTakeFirstOrThrow();
        expect(status.status).toBe('done');
    });
});

describe('Bitbucket Cloud pull requests', () => {
    const bbPr = 'https://bitbucket.org/acme/api/pull-requests/3';
    const fullSha = 'abc123def4567890abc123def4567890abc123de';
    type Init = { headers: Record<string, string> };
    let fetchMock: ReturnType<typeof vi.fn>;
    let prState: string;

    beforeEach(async () => {
        await testDb
            .insertInto('credentials')
            .values({ id: 'cred-bb', label: 'BB', host: 'bitbucket', kind: 'pat', username: 'x-token-auth', token_encrypted: 'enc', token_fingerprint: 'bb', scope: '', expires_at: null })
            .execute();
        await testDb.updateTable('project_repos').set({ credential_id: 'cred-bb', git_url: 'https://bitbucket.org/acme/api.git' }).where('id', '=', 'p1').execute();
        vi.spyOn(credentialsService, 'getToken').mockResolvedValue('ATCTT3-bb');
        prState = 'OPEN';
        fetchMock = vi.fn(async (u: string) => {
            const body = u.endsWith('/statuses?pagelen=100')
                ? { values: [{ state: 'FAILED', key: 'unit', description: 'exit 1' }] }
                : u.includes('/commit/')
                  ? { hash: fullSha }
                  : { state: prState, source: { commit: { hash: 'abc123def456' } } };
            return new Response(JSON.stringify(body), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await testDb.updateTable('items').set({ status: 'in_review' }).where('id', 'in', ['ATL-EPIC', 'ATL-1', 'ATL-2']).execute();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("j) a Bitbucket PR is read with its repo's Bearer token; a failed build routes to CI follow-through; MERGED closes the Task", async () => {
        await externalLinks.create({ itemId: 'ATL-EPIC', url: bbPr, linkKind: 'pull_request' });
        const [link] = await externalLinks.refreshPrStates('ATL-EPIC');
        expect([link?.pr_state, link?.ci_state]).toEqual(['open', 'failure']);
        expect(link?.ci_failing_checks).toEqual([{ name: 'unit', detail: 'exit 1' }]);
        const calls = fetchMock.mock.calls.map(([u, init]) => ({ url: String(u), ...(init as Init) }));
        expect(calls.map((c) => c.url)).toEqual([
            'https://api.bitbucket.org/2.0/repositories/acme/api/pullrequests/3',
            'https://api.bitbucket.org/2.0/repositories/acme/api/commit/abc123def456',
            `https://api.bitbucket.org/2.0/repositories/acme/api/commit/${fullSha}/statuses?pagelen=100`,
        ]);
        expect(calls.every((c) => c.headers['Authorization'] === 'Bearer ATCTT3-bb')).toBe(true);
        // Follow-through claimed the full commit: the red build reached ci-follow-through.
        const row = await testDb.selectFrom('item_external_links').select(['ci_head_sha', 'ci_handled_sha']).executeTakeFirstOrThrow();
        expect(row).toEqual({ ci_head_sha: fullSha, ci_handled_sha: fullSha });

        prState = 'MERGED';
        expect((await externalLinks.refreshPrStates('ATL-EPIC'))[0]?.pr_state).toBe('merged');
        const status = await testDb.selectFrom('items').select('status').where('id', '=', 'ATL-EPIC').executeTakeFirstOrThrow();
        expect(status.status).toBe('done');
    });
});

describe('Bitbucket Data Center beside GitHub and Bitbucket Cloud', () => {
    const ghPr = 'https://github.com/foo/bar/pull/12';
    const bbPr = 'https://bitbucket.org/acme/api/pull-requests/3';
    const dcPr = 'https://bitbucket.example.com/projects/PROJ/repos/api/pull-requests/5';
    const sha = 'abc123def4567890abc123def4567890abc123de';
    type Init = { headers: Record<string, string> };
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'bitbucket.example.com');
        const cred = (id: string, host: 'github' | 'bitbucket' | 'bitbucket_dc') => ({
            id,
            label: id,
            host,
            kind: 'pat' as const,
            username: 'u',
            token_encrypted: 'enc',
            token_fingerprint: id,
            scope: '',
            expires_at: null,
        });
        await testDb.insertInto('credentials').values([cred('cred-gh', 'github'), cred('cred-bb', 'bitbucket'), cred('cred-dc', 'bitbucket_dc')]).execute();
        await testDb.updateTable('project_repos').set({ credential_id: 'cred-gh', git_url: 'https://github.com/foo/bar.git' }).where('id', '=', 'p1').execute();
        await testDb
            .insertInto('project_repos')
            .values([
                { id: 'repo-bb', project_id: 'p1', name: 'bb', git_url: 'https://bitbucket.org/acme/api.git', git_path: '/tmp/bb', credential_id: 'cred-bb', position: 1 },
                { id: 'repo-dc', project_id: 'p1', name: 'dc', git_url: 'https://bitbucket.example.com/scm/proj/api.git', git_path: '/tmp/dc', credential_id: 'cred-dc', position: 2 },
            ])
            .execute();
        const tokens: Record<string, string> = { 'cred-gh': 'ghp_gh', 'cred-bb': 'ATCTT3-bb', 'cred-dc': 'MDM3-dc' };
        vi.spyOn(credentialsService, 'getToken').mockImplementation(async (id: string) => tokens[id] ?? '');
        fetchMock = vi.fn(async (u: string) => {
            const body = u.includes('/rest/build-status/1.0/')
                ? { values: [{ state: 'FAILED', name: 'unit' }] }
                : u.includes('/rest/api/1.0/')
                  ? { state: 'OPEN', fromRef: { latestCommit: sha } }
                  : u.includes('api.bitbucket.org')
                    ? { state: 'MERGED', source: { commit: { hash: 'abc123def456' } } }
                    : u.includes('/pulls/')
                      ? { state: 'open', merged_at: null, head: { sha: 'h1' } }
                      : { check_runs: [], statuses: [] };
            return new Response(JSON.stringify(body), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('i) a project with GitHub, Bitbucket Cloud and DC repos reads each PR with its own credential; no DC token reaches api.bitbucket.org', async () => {
        for (const url of [ghPr, bbPr, dcPr]) await externalLinks.create({ itemId: 'ATL-EPIC', url, linkKind: 'pull_request' });
        const links = await externalLinks.refreshPrStates('ATL-EPIC');
        expect(links.map((l) => [l.url, l.pr_state, l.ci_state])).toEqual(
            expect.arrayContaining([
                [ghPr, 'open', null],
                [bbPr, 'merged', null],
                [dcPr, 'open', 'failure'],
            ]),
        );
        const calls = fetchMock.mock.calls.map(([u, init]) => ({ url: String(u), auth: (init as Init).headers['Authorization'] }));
        const dcCalls = calls.filter((c) => c.url.startsWith('https://bitbucket.example.com/'));
        expect(dcCalls.map((c) => c.url)).toEqual([
            'https://bitbucket.example.com/rest/api/1.0/projects/PROJ/repos/api/pull-requests/5',
            `https://bitbucket.example.com/rest/build-status/1.0/commits/${sha}?limit=100`,
        ]);
        expect(dcCalls.every((c) => c.auth === 'Bearer MDM3-dc')).toBe(true);
        const cloud = calls.filter((c) => c.url.includes('api.bitbucket.org'));
        expect(cloud.length).toBeGreaterThan(0);
        expect(cloud.every((c) => c.auth === 'Bearer ATCTT3-bb')).toBe(true);
        expect(calls.filter((c) => c.url.includes('api.github.com')).every((c) => c.auth === 'Bearer ghp_gh')).toBe(true);
        expect(calls.some((c) => !c.url.startsWith('https://bitbucket.example.com/') && c.auth?.includes('MDM3-dc'))).toBe(false);
    });
});
