// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitbucketDc, bitbucketDcApiBase, bitbucketDcHost, bitbucketDcPrRead } from './bitbucket-dc.js';
import { assertGitHostsConfig } from './gitlab.js';
import { prProviderFor, providerFor, prUrlShapes } from './index.js';
import { assertCredentialFitsUrl, gitAuthHeader, ownerOf } from './provider-id.js';
import { credentialsService } from '../credentials.js';
import { buildGitAuth, cleanupGitConfig } from '../git-credentials.js';
import { closeTestDb, truncateAll } from '../../../tests/_pg-db.js';

interface Call {
    url: string;
    method: string;
    redirect: RequestRedirect | undefined;
    headers: Record<string, string>;
    body: string | undefined;
}

let calls: Call[];
/** Each response is [status, body]. */
function stubFetch(...responses: [number, unknown][]) {
    calls = [];
    const queue = [...responses];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit = {}) => {
            calls.push({ url, method: init.method ?? 'GET', redirect: init.redirect, headers: init.headers as Record<string, string>, body: init.body as string | undefined });
            const [status, body] = queue.shift() ?? [500, {}];
            return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
        }),
    );
}

const openInput = (credentialId: string | null, gitUrl = 'https://bitbucket.example.com/scm/proj/api.git') => ({
    worktreePath: '/w',
    branch: 'atlas/wf/T-1',
    base: 'main',
    title: '[T-1] x',
    body: 'body',
    credentialId,
    projectId: 'p',
    gitUrl,
});

const R = 'https://bitbucket.example.com/rest/api/1.0/projects/PROJ/repos/api';
const PR_HREF = 'https://bitbucket.example.com/projects/PROJ/repos/api/pull-requests/3';
const SHA = 'abc123def4567890abc123def4567890abc123de';

describe('git-providers/bitbucket-dc', () => {
    beforeEach(() => {
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'bitbucket.example.com');
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });
    afterAll(async () => {
        await closeTestDb();
    });

    it('a) unset host means no Data Center: its URLs are generic and the settings value is null', () => {
        expect(providerFor('https://bitbucket.example.com/scm/proj/api.git').id).toBe('bitbucket_dc');
        expect(prUrlShapes()).toContain('https://bitbucket.example.com/projects/<KEY>/repos/<repo>/pull-requests/<number>');
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', '');
        expect(bitbucketDcHost()).toBeNull();
        expect(providerFor('https://bitbucket.example.com/scm/proj/api.git').id).toBe('generic');
        expect(prUrlShapes()).not.toContain('/projects/<KEY>/');
        expect(bitbucketDc.claims('bitbucket.example.com')).toBe(false);
        expect(ownerOf(null)).toBeNull();
        expect(bitbucketDc.repoSlug('https://bitbucket.example.com/scm/proj/api.git')).toBeNull();
        expect(prProviderFor('https://bitbucket.example.com/projects/PROJ/repos/api/pull-requests/4')).toBeNull();
        expect(() => bitbucketDcApiBase()).toThrow('ATLAS_BITBUCKET_DC_HOST is not set');
    });

    it('a2) the API base is the host, or the loopback, test-run-only override', () => {
        expect(bitbucketDcApiBase()).toBe('https://bitbucket.example.com');
        vi.stubEnv('ATLAS_BITBUCKET_DC_API_BASE', 'http://127.0.0.1:6096/');
        expect(bitbucketDcApiBase()).toBe('http://127.0.0.1:6096');
        vi.stubEnv('ATLAS_BITBUCKET_DC_API_BASE', 'http://evil.example');
        expect(() => bitbucketDcApiBase()).toThrow(
            'ATLAS_BITBUCKET_DC_API_BASE is a test-only override: it needs ATLAS_E2E=1 (not NODE_ENV=production) and a loopback URL such as http://127.0.0.1:6096',
        );
    });

    it('b) clone, browse and personal URLs key the same repo as their PR URLs', () => {
        expect(bitbucketDc.claims('bitbucket.example.com')).toBe(true);
        expect(bitbucketDc.repoSlug('https://bitbucket.example.com/scm/proj/api.git')).toBe('proj/api');
        expect(bitbucketDc.repoSlug('https://Bitbucket.Example.com:443/scm/PROJ/api')).toBe('proj/api');
        expect(bitbucketDc.repoSlug('https://bitbucket.example.com/projects/PROJ/repos/api/browse')).toBe('proj/api');
        expect(bitbucketDc.repoSlug('https://bitbucket.example.com/projects/PROJ/repos/api/')).toBe('proj/api');
        expect(bitbucketDc.repoSlug('https://bitbucket.example.com/scm/~jdoe/tools.git')).toBe('~jdoe/tools');
        expect(bitbucketDc.repoSlug('https://bitbucket.example.com/users/jdoe/repos/tools/browse')).toBe('~jdoe/tools');
        for (const bad of [
            'https://bitbucket.example.com/bitbucket/scm/proj/api.git',
            'https://bitbucket.example.com/scm/proj',
            'https://bitbucket.example.com/projects/PROJ/repos/api/browse/src',
            'https://bitbucket.example.com/scm/proj/..',
            'https://bitbucket.example.com/scm//api.git',
            'https://other.example.com/scm/proj/api.git',
            'git@bitbucket.example.com:proj/api.git',
            'not a url',
            null,
        ])
            expect(bitbucketDc.repoSlug(bad), String(bad)).toBeNull();
        expect(prProviderFor('https://bitbucket.example.com/projects/PROJ/repos/api/pull-requests/4/overview')?.ref).toEqual({ slug: 'proj/api', path: 'PROJ/api', number: '4' });
        expect(prProviderFor('https://bitbucket.example.com/projects/proj/repos/api/pull-requests/4?x=1')?.ref).toEqual({ slug: 'proj/api', path: 'PROJ/api', number: '4' });
        expect(prProviderFor('https://bitbucket.example.com/users/jdoe/repos/tools/pull-requests/2')?.ref).toEqual({ slug: '~jdoe/tools', path: '~jdoe/tools', number: '2' });
        for (const bad of [
            'https://other.example.com/projects/PROJ/repos/api/pull-requests/4',
            'https://u@bitbucket.example.com/projects/PROJ/repos/api/pull-requests/4',
            'https://bitbucket.example.com/projects/PROJ/repos/../pull-requests/4',
            'https://bitbucket.example.com/projects/PROJ/repos/api/pull-requests/x',
        ])
            expect(prProviderFor(bad), bad).toBeNull();
        expect(bitbucketDc.pr?.urlShape()).toBe('https://bitbucket.example.com/projects/<KEY>/repos/<repo>/pull-requests/<number>');
        expect(bitbucketDc.pr?.cli).toBeNull();
    });

    it('c) a context path, userinfo or another host is refused with the expected shape', () => {
        for (const ok of ['https://bitbucket.example.com/scm/proj/api.git', 'https://bitbucket.example.com/scm/~jdoe/tools.git', 'https://bitbucket.example.com/scm/PROJ/api'])
            expect(() => bitbucketDc.assertRepoUrl(ok), ok).not.toThrow();
        for (const bad of [
            'https://bitbucket.example.com/bitbucket/scm/proj/api.git',
            'https://u@bitbucket.example.com/scm/proj/api.git',
            'https://bitbucket.example.com/projects/PROJ/repos/api/browse',
            'https://bitbucket.example.com/users/jdoe/repos/tools',
            'http://bitbucket.example.com/scm/proj/api.git',
            'https://other.example.com/scm/proj/api.git',
            'https://bitbucket.example.com/scm/proj/api.git?x=1',
            'https://bitbucket.example.com/scm/proj/api.git#y',
            'not a url',
        ])
            expect(() => bitbucketDc.assertRepoUrl(bad), bad).toThrow('Use an https:// repository URL: https://bitbucket.example.com/scm/<project>/<repo>.git');
    });

    describe('with a Data Center credential', () => {
        let credentialId: string;
        beforeEach(async () => {
            await truncateAll();
            const cred = await credentialsService.create({
                label: 'DC',
                host: 'bitbucket_dc',
                kind: 'pat',
                username: 'x-access-token',
                token: 'MDM3-test',
                scope: '',
                expires_at: null,
            });
            credentialId = cred.id;
        });

        it('d) open sends Bearer to the DC API root with both refs', async () => {
            stubFetch([200, { values: [] }], [201, { id: 3, links: { self: [{ href: PR_HREF }] } }]);
            const result = await bitbucketDc.pr?.open(openInput(credentialId));
            expect(calls[0]?.url).toBe(`${R}/pull-requests?state=OPEN&direction=OUTGOING&at=${encodeURIComponent('refs/heads/atlas/wf/T-1')}&limit=25`);
            const post = calls[1]!;
            expect(post.method).toBe('POST');
            expect(post.url).toBe('https://bitbucket.example.com/rest/api/1.0/projects/PROJ/repos/api/pull-requests');
            expect(post.headers.Authorization).toBe('Bearer MDM3-test');
            expect(post.redirect).toBe('manual');
            expect(JSON.parse(post.body ?? '')).toEqual({
                title: '[T-1] x',
                description: 'body',
                fromRef: { id: 'refs/heads/atlas/wf/T-1', repository: { slug: 'api', project: { key: 'PROJ' } } },
                toRef: { id: 'refs/heads/main', repository: { slug: 'api', project: { key: 'PROJ' } } },
            });
            expect(result).toEqual({ opened: true, url: PR_HREF, alreadyExists: false });
            // A personal repo's project key is ~user.
            stubFetch([200, { values: [] }], [201, { links: { self: [{ href: 'x' }] } }]);
            await bitbucketDc.pr?.open(openInput(credentialId, 'https://bitbucket.example.com/scm/~jdoe/tools.git'));
            expect(calls[1]?.url).toBe('https://bitbucket.example.com/rest/api/1.0/projects/~jdoe/repos/tools/pull-requests');
            expect(JSON.parse(calls[1]?.body ?? '').fromRef.repository).toEqual({ slug: 'tools', project: { key: '~jdoe' } });
        });

        it('e) an open PR is updated with its version; a 409 posts the description as a comment instead', async () => {
            const open = { values: [{ id: 3, version: 7, links: { self: [{ href: PR_HREF }] } }] };
            stubFetch([200, open], [200, {}]);
            expect(await bitbucketDc.pr?.open(openInput(credentialId))).toEqual({ opened: false, url: PR_HREF, alreadyExists: true });
            expect(calls.map((c) => [c.method, c.url])).toEqual([
                ['GET', `${R}/pull-requests?state=OPEN&direction=OUTGOING&at=${encodeURIComponent('refs/heads/atlas/wf/T-1')}&limit=25`],
                ['PUT', `${R}/pull-requests/3`],
            ]);
            // Wave 6b final fix (e3545d2a, I1): the PUT echoes the listed reviewers; none → [].
            expect(JSON.parse(calls[1]?.body ?? '')).toEqual({ version: 7, title: '[T-1] x', description: 'body', reviewers: [] });
            const withReviewers = { values: [{ ...open.values[0], reviewers: [{ user: { name: 'ada' }, approved: true }, { user: {} }, {}] }] };
            stubFetch([200, withReviewers], [200, {}]);
            await bitbucketDc.pr?.open(openInput(credentialId));
            expect(JSON.parse(calls[1]?.body ?? '').reviewers).toEqual([{ user: { name: 'ada' } }]);
            stubFetch([200, open], [409, { errors: [{ message: 'stale version' }] }], [201, {}]);
            expect(await bitbucketDc.pr?.open(openInput(credentialId))).toEqual({ opened: false, url: PR_HREF, alreadyExists: true });
            expect([calls[2]?.method, calls[2]?.url]).toEqual(['POST', `${R}/pull-requests/3/comments`]);
            expect(JSON.parse(calls[2]?.body ?? '')).toEqual({ text: 'body' });
        });

        it('e2) a refused create reads DC errors[].message, scrubbed; a malformed find or create is a failure', async () => {
            stubFetch([200, { values: [] }], [409, { errors: [{ message: 'MDM3-test: a PR already exists' }] }]);
            expect((await bitbucketDc.pr?.open(openInput(credentialId)))?.error).toBe('Bitbucket Data Center refused the pull request (409): ***: a PR already exists');
            // A listed PR without an id or a link is no PR: Atlas creates one.
            stubFetch([200, { values: [{ id: 3, links: { self: [] } }] }], [201, { links: {} }]);
            expect((await bitbucketDc.pr?.open(openInput(credentialId)))?.error).toBe('Bitbucket Data Center refused the pull request (201): no pull request link in the response');
            expect(calls).toHaveLength(2);
            stubFetch([200, {}], [500, 'down']);
            expect((await bitbucketDc.pr?.open(openInput(credentialId)))?.error).toBe('Bitbucket Data Center refused the pull request (500): down');
            expect((await bitbucketDc.pr?.open(openInput(credentialId, 'https://bitbucket.example.com/scm/proj')))?.error).toBe(
                'https://bitbucket.example.com/scm/proj is not a repository on bitbucket.example.com',
            );
        });

        it('g2) with the DC host unset, git auth with no repo URL is refused, never an unscoped [http] header', async () => {
            vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', '');
            await expect(buildGitAuth(credentialId)).rejects.toThrow(
                'DC is a Bitbucket Data Center credential, but its host is not configured (ATLAS_BITBUCKET_DC_HOST), so its token has nowhere to go.',
            );
        });

        it('g3) a stored token with a newline is refused by git auth, naming the credential', async () => {
            const bad = await credentialsService.create({ label: 'DC-nl', host: 'bitbucket_dc', kind: 'pat', username: 'x', token: 'MDM3-x\n[core]\n\tfsmonitor = touch /tmp/pwn', scope: '', expires_at: null });
            const err = await buildGitAuth(bad.id).catch((e: Error) => e);
            expect((err as Error).message).toBe('The token of credential "DC-nl" contains a control character (such as a newline); paste it again without one.');
        });

        it('g) git auth for a DC credential is a Bearer extraheader', async () => {
            const auth = await buildGitAuth(credentialId);
            try {
                const config = readFileSync(auth!.configPath, 'utf8');
                expect(config).toContain('extraheader = AUTHORIZATION: Bearer MDM3-test');
                // No repo URL (a standalone terminal): still only its own host, no redirect.
                expect(config).toContain('[http "https://bitbucket.example.com/"]\n\tfollowRedirects = false\n');
                expect(config).not.toContain('[http]\n');
            } finally {
                cleanupGitConfig(auth?.configDir ?? null);
            }
        });
    });

    it('f) read: OPEN with a FAILED build → failure naming it; DECLINED → closed with no build read', async () => {
        const url = 'https://bitbucket.example.com/projects/PROJ/repos/api/pull-requests/5/overview';
        const open = { id: 5, state: 'OPEN', fromRef: { latestCommit: SHA } };
        stubFetch([200, open], [200, { values: [{ state: 'FAILED', key: 'ci', name: 'unit', description: 'exit 1' }] }]);
        expect(await bitbucketDc.pr?.read(url, 'MDM3-test')).toEqual({ state: 'open', headSha: SHA, ci: { state: 'failure', failing: [{ name: 'unit', detail: 'exit 1' }] } });
        expect(calls.map((c) => c.url)).toEqual([`${R}/pull-requests/5`, `https://bitbucket.example.com/rest/build-status/1.0/commits/${SHA}?limit=100`]);
        expect(calls.every((c) => c.headers.Authorization === 'Bearer MDM3-test' && c.redirect === 'manual')).toBe(true);
        stubFetch([200, { state: 'DECLINED', fromRef: { latestCommit: SHA } }]);
        expect(await bitbucketDc.pr?.read(url, 'tok')).toEqual({ state: 'closed', headSha: SHA, ci: null });
        expect(calls).toHaveLength(1);
        // The statuses read failing: no CI reading. A head that is not a full SHA: no statuses read.
        stubFetch([200, open], [500, {}]);
        expect(await bitbucketDc.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: null });
        // Every page is read by start: the red build only on page 2 fails CI; a failing page 2 is no CI reading.
        const S = `https://bitbucket.example.com/rest/build-status/1.0/commits/${SHA}?limit=100`;
        const first: [number, unknown] = [200, { values: [{ state: 'SUCCESSFUL', key: 'lint' }], isLastPage: false, nextPageStart: 100 }];
        stubFetch([200, open], first, [200, { values: [{ state: 'FAILED', key: 'e2e' }], isLastPage: true }]);
        expect(await bitbucketDc.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: { state: 'failure', failing: [{ name: 'e2e', detail: null }] } });
        expect(calls.map((c) => c.url).slice(1)).toEqual([S, `${S}&start=100`]);
        stubFetch([200, open], first, [500, {}]);
        expect(await bitbucketDc.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: null });
        // Not the last page but no start for the next: half a picture, so no CI reading.
        stubFetch([200, open], [200, { values: [{ state: 'SUCCESSFUL' }], isLastPage: false }]);
        expect(await bitbucketDc.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: null });
        // A server whose pages never end: given up after 50 pages.
        stubFetch([200, open], ...Array.from({ length: 60 }, () => first));
        expect(await bitbucketDc.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: SHA, ci: null });
        expect(calls).toHaveLength(51);
        stubFetch([200, { state: 'OPEN', fromRef: { latestCommit: 'abc123' } }]);
        expect(await bitbucketDc.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: 'abc123', ci: null });
        expect(calls).toHaveLength(1);
        stubFetch([200, { state: 'OPEN' }]);
        expect(await bitbucketDc.pr?.read(url, 'tok')).toEqual({ state: 'open', headSha: null, ci: null });
        expect(calls).toHaveLength(1);
        stubFetch([404, {}]);
        expect(await bitbucketDc.pr?.read(url, 'tok')).toBeNull();
        expect(await bitbucketDc.pr?.read('https://bitbucket.org/a/b/pull-requests/1', 'tok')).toBeNull();
        expect(await bitbucketDc.pr?.title(url)).toBeNull();
        expect(await bitbucketDc.pr?.readViaRunner('r1', url)).toBeNull();
        // Pure: every documented state, and null for any other.
        expect(bitbucketDcPrRead({ state: 'MERGED' }, [{ state: 'FAILED' }])).toEqual({ state: 'merged', headSha: null, ci: null });
        for (const state of [undefined, 'SUPERSEDED', 'toString', 1]) expect(bitbucketDcPrRead({ state }, [{ state: 'FAILED' }])).toBeNull();
    });

    it('j) a token with a control character never reaches a git header; the error names the credential, not the token', () => {
        for (const host of ['bitbucket_dc', 'github'] as const)
            for (const bad of ['tok\nen-x', 'tok\ren', 'tok\u0000', 'tok\u007f', 'tok\ten']) {
                let message = '';
                try {
                    gitAuthHeader(host, 'u', bad, 'DC prod');
                } catch (err) {
                    message = (err as Error).message;
                }
                expect(message).toBe('The token of credential "DC prod" contains a control character (such as a newline); paste it again without one.');
            }
        expect(() => gitAuthHeader('bitbucket_dc', 'u', 'x\n[core]')).toThrow('The token of credential "this credential" contains a control character');
        expect(gitAuthHeader('bitbucket_dc', 'u', 'MDM3-ok~', 'DC')).toBe('AUTHORIZATION: Bearer MDM3-ok~');
    });

    it('j2) a DC credential on a repo that went generic (host unset) says to set ATLAS_BITBUCKET_DC_HOST again', () => {
        const dc = { label: 'DC prod', host: 'bitbucket_dc' as const };
        const url = 'https://bitbucket.example.com/scm/proj/api.git';
        expect(() => assertCredentialFitsUrl(dc, url)).not.toThrow();
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', '');
        expect(() => assertCredentialFitsUrl(dc, url)).toThrow(
            'DC prod is a Bitbucket Data Center credential; bitbucket.example.com is a Generic git repo. ATLAS_BITBUCKET_DC_HOST must be set again for Bitbucket Data Center repos.',
        );
        expect(() => assertCredentialFitsUrl(dc, 'https://github.com/a/b.git')).toThrow('DC prod is a Bitbucket Data Center credential; github.com is a GitHub repo. Pick a GitHub credential.');
    });

    it("h) the DC host may not equal another provider's host", () => {
        expect(() => assertGitHostsConfig()).not.toThrow();
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'bitbucket.org');
        expect(() => assertGitHostsConfig()).toThrow('ATLAS_BITBUCKET_DC_HOST and Bitbucket Cloud name the same host (bitbucket.org)');
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'github.com');
        expect(() => assertGitHostsConfig()).toThrow('ATLAS_BITBUCKET_DC_HOST and ATLAS_GITHUB_HOST name the same host (github.com)');
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'gitlab.com');
        expect(() => assertGitHostsConfig()).toThrow('ATLAS_BITBUCKET_DC_HOST and ATLAS_GITLAB_HOST name the same host (gitlab.com)');
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'https://x');
        expect(() => assertGitHostsConfig()).toThrow('ATLAS_BITBUCKET_DC_HOST must be a bare hostname');
    });
});
