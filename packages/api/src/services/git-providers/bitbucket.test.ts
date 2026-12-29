// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitbucket, bitbucketApiBase, bitbucketPrRead } from './bitbucket.js';
import { bitbucketCi } from './bitbucket-common.js';
import { assertGitHostsConfig } from './gitlab.js';
import { prProviderFor, providerFor } from './index.js';
import { credentialsService } from '../credentials.js';
import { closeTestDb, truncateAll } from '../../../tests/_pg-db.js';

interface Call {
    url: string;
    method: string;
    redirect: RequestRedirect | undefined;
    headers: Record<string, string>;
    body: string | undefined;
}

let calls: Call[];
/** Each response is [status, body] or an Error the fetch rejects with. */
function stubFetch(...responses: ([number, unknown] | Error)[]) {
    calls = [];
    const queue = [...responses];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit = {}) => {
            calls.push({ url, method: init.method ?? 'GET', redirect: init.redirect, headers: init.headers as Record<string, string>, body: init.body as string | undefined });
            const next = queue.shift() ?? [500, {}];
            if (next instanceof Error) throw next;
            const [status, body] = next;
            return status >= 300 && status < 400
                ? new Response(null, { status, headers: { Location: 'https://evil.example/x' } })
                : new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
        }),
    );
}

const openInput = (credentialId: string | null, gitUrl = 'https://bitbucket.org/acme/api.git') => ({
    worktreePath: '/w',
    branch: 'atlas/wf/T-1',
    base: 'main',
    title: '[T-1] x',
    body: 'body',
    credentialId,
    projectId: 'p',
    gitUrl,
});

const API = 'https://api.bitbucket.org/2.0/repositories/acme/api';
const SHA = 'abc123def4567890abc123def4567890abc123de';

describe('git-providers/bitbucket', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });
    afterAll(async () => {
        await closeTestDb();
    });

    it('a) bitbucket.org URLs are Bitbucket Cloud; userinfo, one segment and a tail are refused', () => {
        expect(providerFor('https://bitbucket.org/Acme/API.git').id).toBe('bitbucket');
        expect(providerFor('git@bitbucket.org:acme/api.git').id).toBe('bitbucket');
        expect(bitbucket.claims('bitbucket.org')).toBe(true);
        expect(bitbucket.claims('github.com')).toBe(false);
        expect(bitbucket.repoSlug('https://bitbucket.org/Acme/API.git')).toBe('acme/api');
        expect(bitbucket.repoSlug('git@bitbucket.org:acme/api.git')).toBe('acme/api');
        expect(bitbucket.repoSlug('https://bitbucket.org/acme/api/')).toBe('acme/api');
        for (const bad of ['https://bitbucket.org/acme', 'https://bitbucket.org/acme/api/src/main', 'https://github.com/acme/api', 'https://bitbucket.org/acme/..', null])
            expect(bitbucket.repoSlug(bad)).toBeNull();
        expect(() => bitbucket.assertRepoUrl('https://bitbucket.org/acme/api.git')).not.toThrow();
        for (const bad of [
            'https://bitbucket.org/acme',
            'https://bitbucket.org/acme/api/src/main',
            'http://bitbucket.org/acme/api',
            'https://jdoe@bitbucket.org/acme/api.git',
            'git@bitbucket.org:acme/api.git',
            'not a url',
        ])
            expect(() => bitbucket.assertRepoUrl(bad)).toThrow('Use an https:// repository URL: https://bitbucket.org/<workspace>/<repo>');
    });

    it('b) PR URLs parse with a tail', () => {
        expect(prProviderFor('https://bitbucket.org/acme/api/pull-requests/12/overview?tab=x')).toMatchObject({
            provider: { id: 'bitbucket' },
            ref: { slug: 'acme/api', path: 'acme/api', number: '12' },
        });
        expect(prProviderFor('https://bitbucket.org/Acme/API/pull-requests/12')?.ref).toEqual({ slug: 'acme/api', path: 'Acme/API', number: '12' });
        for (const bad of [
            'https://bitbucket.org/acme/pull-requests/12',
            'https://bitbucket.org/acme/api/pull-requests/x',
            'https://jdoe@bitbucket.org/acme/api/pull-requests/12',
            'https://bitbucket.org.evil.com/acme/api/pull-requests/12',
            'https://bitbucket.org/acme/../pull-requests/12',
        ])
            expect(prProviderFor(bad)).toBeNull();
        expect(bitbucket.pr?.urlShape()).toBe('https://bitbucket.org/<workspace>/<repo>/pull-requests/<number>');
        expect(bitbucket.pr?.cli).toBeNull();
    });

    it('a2) ATLAS_BITBUCKET_API_BASE is the loopback, test-run-only override', () => {
        expect(bitbucketApiBase()).toBe('https://api.bitbucket.org/2.0');
        vi.stubEnv('ATLAS_BITBUCKET_API_BASE', 'http://127.0.0.1:6095/');
        expect(bitbucketApiBase()).toBe('http://127.0.0.1:6095');
        vi.stubEnv('ATLAS_BITBUCKET_API_BASE', 'http://evil.example');
        expect(() => bitbucketApiBase()).toThrow(
            'ATLAS_BITBUCKET_API_BASE is a test-only override: it needs ATLAS_E2E=1 (not NODE_ENV=production) and a loopback URL such as http://127.0.0.1:6095',
        );
    });

    describe('opening a pull request', () => {
        let credentialId: string;
        beforeEach(async () => {
            await truncateAll();
            const cred = await credentialsService.create({
                label: 'BB',
                host: 'bitbucket',
                kind: 'pat',
                username: 'x-token-auth',
                token: 'ATCTT3-test',
                scope: 'repository:write pullrequest:write',
                expires_at: null,
            });
            credentialId = cred.id;
        });

        it('c) open POSTs the PR with Bearer to the API base and returns its html link', async () => {
            stubFetch([200, { values: [] }], [201, { id: 3, links: { html: { href: 'https://bitbucket.org/acme/api/pull-requests/3' } } }]);
            const result = await bitbucket.pr?.open(openInput(credentialId));
            expect(calls[0]?.url).toBe(`${API}/pullrequests?state=OPEN&q=${encodeURIComponent('source.branch.name="atlas/wf/T-1"')}`);
            const post = calls[1]!;
            expect(post.method).toBe('POST');
            expect(post.url).toBe('https://api.bitbucket.org/2.0/repositories/acme/api/pullrequests');
            expect(post.headers.Authorization).toBe('Bearer ATCTT3-test');
            expect(post.redirect).toBe('manual');
            expect(JSON.parse(post.body ?? '')).toEqual({
                title: '[T-1] x',
                description: 'body',
                source: { branch: { name: 'atlas/wf/T-1' } },
                destination: { branch: { name: 'main' } },
                close_source_branch: false,
            });
            expect(result).toEqual({ opened: true, url: 'https://bitbucket.org/acme/api/pull-requests/3', alreadyExists: false });
        });

        it('c2) a branch with a quote or backslash is escaped inside the BBQL query', async () => {
            stubFetch([200, { values: [] }], [201, { links: { html: { href: 'https://bitbucket.org/acme/api/pull-requests/4' } } }]);
            await bitbucket.pr?.open({ ...openInput(credentialId), branch: 'a"b\\c' });
            expect(calls[0]?.url).toBe(`${API}/pullrequests?state=OPEN&q=${encodeURIComponent('source.branch.name="a\\"b\\\\c"')}`);
        });

        // Wave 6b final fix (ff77e412, I1): the PUT replaces the reviewer list, so the update first GETs
        // the full PR and echoes its reviewers; a failed GET leaves `reviewers` out.
        const FOUND: [number, unknown] = [200, { values: [{ id: 3, links: { html: { href: 'https://bitbucket.org/acme/api/pull-requests/3' } } }] }];
        const FIND_URL = `${API}/pullrequests?state=OPEN&q=${encodeURIComponent('source.branch.name="atlas/wf/T-1"')}`;

        it('d) an open PR on the branch is updated, not duplicated, echoing its reviewers', async () => {
            stubFetch(FOUND, [200, { reviewers: [{ uuid: '{u-1}', display_name: 'Ada' }, { display_name: 'no uuid' }] }], [200, {}]);
            expect(await bitbucket.pr?.open(openInput(credentialId))).toEqual({ opened: false, url: 'https://bitbucket.org/acme/api/pull-requests/3', alreadyExists: true });
            expect(calls.map((c) => [c.method, c.url])).toEqual([
                ['GET', FIND_URL],
                ['GET', `${API}/pullrequests/3`],
                ['PUT', `${API}/pullrequests/3`],
            ]);
            expect(JSON.parse(calls[2]?.body ?? '')).toEqual({ title: '[T-1] x', description: 'body', reviewers: [{ uuid: '{u-1}' }] });
        });

        it('d2) a PR with no reviewers sends []; an unreadable PR leaves reviewers out', async () => {
            stubFetch(FOUND, [200, { reviewers: [] }], [200, {}]);
            await bitbucket.pr?.open(openInput(credentialId));
            expect(JSON.parse(calls[2]?.body ?? '')).toEqual({ title: '[T-1] x', description: 'body', reviewers: [] });
            stubFetch(FOUND, [404, {}], [200, {}]);
            await bitbucket.pr?.open(openInput(credentialId));
            expect(JSON.parse(calls[2]?.body ?? '')).toEqual({ title: '[T-1] x', description: 'body' });
            stubFetch(FOUND, [200, { reviewers: 'nope' }], [200, {}]);
            await bitbucket.pr?.open(openInput(credentialId));
            expect(JSON.parse(calls[2]?.body ?? '')).toEqual({ title: '[T-1] x', description: 'body' });
        });

        it('e) when the update is refused (403) the description is posted as a PR comment', async () => {
            stubFetch(FOUND, [200, { reviewers: [] }], [403, {}], [201, {}]);
            expect(await bitbucket.pr?.open(openInput(credentialId))).toEqual({ opened: false, url: 'https://bitbucket.org/acme/api/pull-requests/3', alreadyExists: true });
            expect(calls).toHaveLength(4);
            expect(calls[3]?.method).toBe('POST');
            expect(calls[3]?.url).toBe(`${API}/pullrequests/3/comments`);
            expect(JSON.parse(calls[3]?.body ?? '')).toEqual({ content: { raw: 'body' } });
        });

        it('f) no credential, and a refused create, return the documented errors without the token', async () => {
            expect(await bitbucket.pr?.open(openInput(null))).toEqual({
                opened: false,
                url: null,
                alreadyExists: false,
                error: 'project credential_id is not configured — set it in Project Settings and re-run',
            });
            expect((await bitbucket.pr?.open(openInput('missing')))?.error).toBe('project credential missing not found or token unreadable — re-attach it in Project Settings');
            stubFetch([200, { values: [] }], [400, { type: 'error', error: { message: 'ATCTT3-test may not create here' } }]);
            expect((await bitbucket.pr?.open(openInput(credentialId)))?.error).toBe('Bitbucket Cloud refused the pull request (400): *** may not create here');
            // A redirect is never followed: the token stays with the configured API.
            stubFetch([200, { values: [] }], [307, {}]);
            expect((await bitbucket.pr?.open(openInput(credentialId)))?.error).toBe(
                'Bitbucket Cloud refused the pull request (307): the Bitbucket API at api.bitbucket.org answered 307: redirect refused. A moved or renamed repository redirects there: point the repo URL at its new path',
            );
            expect(calls).toHaveLength(2);
            stubFetch(new Error('connect ECONNREFUSED ATCTT3-test'), new Error('connect ECONNREFUSED ATCTT3-test'));
            expect((await bitbucket.pr?.open(openInput(credentialId)))?.error).toBe('Bitbucket Cloud refused the pull request (0): connect ECONNREFUSED ***');
            stubFetch([200, { values: [] }], [201, { id: 3 }]);
            expect((await bitbucket.pr?.open(openInput(credentialId)))?.error).toBe('Bitbucket Cloud refused the pull request (201): no pull request link in the response');
            stubFetch([200, { values: [] }], [500, 'Bad gateway']);
            expect((await bitbucket.pr?.open(openInput(credentialId)))?.error).toBe('Bitbucket Cloud refused the pull request (500): Bad gateway');
            expect((await bitbucket.pr?.open(openInput(credentialId, 'https://bitbucket.org/acme/api/src')))?.error).toBe(
                'https://bitbucket.org/acme/api/src is not a repository on bitbucket.org',
            );
        });

        it('g) a Generic git credential on a bitbucket.org repo names the credential to add', async () => {
            const old = await credentialsService.create({ label: 'old-bb', host: 'generic', kind: 'pat', username: 'jdoe', token: 'app-pw', scope: '', expires_at: null });
            stubFetch();
            const result = await bitbucket.pr?.open(openInput(old.id));
            expect(result?.error).toBe('old-bb is a Generic git credential; bitbucket.org is a Bitbucket Cloud repo. Pick a Bitbucket Cloud credential.');
            expect(calls).toHaveLength(0);
        });
    });

    it('h) bitbucketCi folds every state; bitbucketPrRead maps every PR state', () => {
        expect(bitbucketCi([{ state: 'SUCCESSFUL', key: 'a' }, { state: 'FAILED', key: 'b', name: 'unit', description: 'exit 1' }, { state: 'STOPPED', key: 'c' }])).toEqual({
            state: 'failure',
            failing: [
                { name: 'unit', detail: 'exit 1' },
                { name: 'c', detail: null },
            ],
        });
        expect(bitbucketCi([{ state: 'CANCELLED' }])).toEqual({ state: 'failure', failing: [{ name: 'build', detail: null }] });
        expect(bitbucketCi([{ state: 'SUCCESSFUL' }, { state: 'INPROGRESS' }])?.state).toBe('pending');
        expect(bitbucketCi([{ state: 'SUCCESSFUL' }, { state: 'UNKNOWN' }])?.state).toBe('success');
        expect(bitbucketCi([{ state: 'UNKNOWN' }])).toBeNull();
        expect(bitbucketCi([])).toBeNull();
        for (const [s, out] of [
            ['OPEN', 'open'],
            ['MERGED', 'merged'],
            ['DECLINED', 'closed'],
            ['SUPERSEDED', 'closed'],
        ] as const)
            expect(bitbucketPrRead({ state: s, source: { commit: { hash: 'abc123def456' } } }, null)?.state).toBe(out);
        expect(bitbucketPrRead({ state: 'MERGED', source: { commit: { hash: 'h' } } }, [{ state: 'FAILED' }])?.ci).toBeNull();
        expect(bitbucketPrRead({ state: 'OPEN' }, [{ state: 'SUCCESSFUL' }])).toEqual({ state: 'open', headSha: null, ci: { state: 'success', failing: [] } });
        // An undocumented state is a failed lookup, never CI to act on.
        for (const state of [undefined, 'open', 'toString', 1]) expect(bitbucketPrRead({ state }, [{ state: 'FAILED' }])).toBeNull();
    });

    it('i) ATLAS_GITHUB_HOST=bitbucket.org stops the boot', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', 'bitbucket.org');
        expect(() => assertGitHostsConfig()).toThrow('ATLAS_GITHUB_HOST and Bitbucket Cloud name the same host (bitbucket.org)');
        vi.unstubAllEnvs();
        vi.stubEnv('ATLAS_GITLAB_HOST', 'bitbucket.org');
        expect(() => assertGitHostsConfig()).toThrow('ATLAS_GITLAB_HOST and Bitbucket Cloud name the same host (bitbucket.org)');
    });

    it('k) read resolves the head commit to its full SHA and reads its build statuses only while open', async () => {
        const url = 'https://bitbucket.org/acme/api/pull-requests/5';
        const open = { state: 'OPEN', source: { commit: { hash: 'abc123def456' } } };
        stubFetch([200, open], [200, { hash: SHA }], [200, { values: [{ state: 'FAILED', name: 'unit' }] }]);
        expect(await bitbucket.pr?.read(url, 'ATCTT3-test')).toEqual({ state: 'open', headSha: SHA, ci: { state: 'failure', failing: [{ name: 'unit', detail: null }] } });
        expect(calls.map((c) => c.url)).toEqual([`${API}/pullrequests/5`, `${API}/commit/abc123def456`, `${API}/commit/${SHA}/statuses?pagelen=100`]);
        expect(calls.every((c) => c.headers.Authorization === 'Bearer ATCTT3-test' && c.redirect === 'manual')).toBe(true);
        // The commit lookup or the statuses read failing: no CI reading.
        stubFetch([200, open], [404, {}]);
        expect(await bitbucket.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: 'abc123def456', ci: null });
        // A resolved hash that is not 40 hex chars, or not this commit's, is a failed lookup.
        for (const hash of [SHA.toUpperCase(), `${SHA}0`, 'f'.repeat(40), 7]) {
            stubFetch([200, open], [200, { hash }]);
            expect(await bitbucket.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: 'abc123def456', ci: null });
            expect(calls).toHaveLength(2);
        }
        stubFetch([200, open], [200, { hash: SHA }], [500, {}]);
        expect(await bitbucket.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: null });
        // Every page is read: the red build only on page 2 fails CI; a failing page 2 is no CI reading.
        const page2 = `${API}/commit/${SHA}/statuses?pagelen=100&page=2`;
        const first: [number, unknown] = [200, { values: [{ state: 'SUCCESSFUL', name: 'lint' }], next: page2 }];
        stubFetch([200, open], [200, { hash: SHA }], first, [200, { values: [{ state: 'FAILED', name: 'e2e' }] }]);
        expect(await bitbucket.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: { state: 'failure', failing: [{ name: 'e2e', detail: null }] } });
        expect(calls.map((c) => c.url).slice(2)).toEqual([`${API}/commit/${SHA}/statuses?pagelen=100`, page2]);
        stubFetch([200, open], [200, { hash: SHA }], first, [500, {}]);
        expect(await bitbucket.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: null });
        // A next URL off the API base is refused, never fetched: the token must not go there.
        for (const next of ['https://evil.example/2.0/x?page=2', 'https://api.bitbucket.org/2.0.evil.example/x']) {
            stubFetch([200, open], [200, { hash: SHA }], [200, { values: [{ state: 'SUCCESSFUL' }], next }], [200, { values: [] }]);
            expect(await bitbucket.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: null });
            expect(calls).toHaveLength(3);
        }
        stubFetch([200, { state: 'MERGED', source: { commit: { hash: 'abc123def456' } } }]);
        expect(await bitbucket.pr?.read(url, 'tok')).toEqual({ state: 'merged', headSha: 'abc123def456', ci: null });
        expect(calls).toHaveLength(1);
        stubFetch([404, {}]);
        expect(await bitbucket.pr?.read(url, 'tok')).toBeNull();
        stubFetch([200, 'not json{']);
        expect(await bitbucket.pr?.read(url, 'tok')).toBeNull();
        expect(await bitbucket.pr?.read('https://gitlab.com/a/b/-/merge_requests/1', 'tok')).toBeNull();
        expect(await bitbucket.pr?.title(url)).toBeNull();
        expect(await bitbucket.pr?.readViaRunner('r1', url)).toBeNull();
    });
});
