// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../runner-rpc.js', async (importOriginal) => ({ ...(await importOriginal<typeof RunnerRpc>()), callRunner: vi.fn() }));

import type * as RunnerRpc from '../runner-rpc.js';
import { callRunner } from '../runner-rpc.js';
import { assertGitHostsConfig, gitlab, gitlabApiBase, gitlabHost, gitlabPrRead } from './gitlab.js';
import { github } from './github.js';
import { prProviderFor, providerFor, urlHost } from './index.js';
import { credentialsService } from '../credentials.js';
import { closeTestDb, truncateAll } from '../../../tests/_pg-db.js';

interface Call {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string | undefined;
}

let calls: Call[];
function stubFetch(...responses: [number, unknown][]) {
    calls = [];
    const queue = [...responses];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit = {}) => {
            calls.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined });
            const [status, body] = queue.shift() ?? [500, {}];
            return new Response(JSON.stringify(body), { status });
        }),
    );
}

const openInput = (credentialId: string | null) => ({
    worktreePath: '/w',
    branch: 'atlas/wf/T-1',
    base: 'main',
    title: '[T-1] x',
    body: 'body',
    credentialId,
    projectId: 'p',
    gitUrl: 'https://gitlab.com/Acme/API.git',
});

describe('git-providers/gitlab', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });
    afterAll(async () => {
        await closeTestDb();
    });

    it('a) gitlabHost defaults to gitlab.com, takes a bare host, and refuses a URL or the GitHub host', () => {
        expect(gitlabHost()).toBe('gitlab.com');
        expect(() => assertGitHostsConfig()).not.toThrow();
        vi.stubEnv('ATLAS_GITLAB_HOST', ' GitLab.Example.com ');
        expect(gitlabHost()).toBe('gitlab.example.com');
        vi.stubEnv('ATLAS_GITLAB_HOST', 'https://gitlab.example.com');
        expect(() => gitlabHost()).toThrow('ATLAS_GITLAB_HOST must be a bare hostname, for example gitlab.example.com');
        vi.stubEnv('ATLAS_GITLAB_HOST', 'github.com');
        expect(() => assertGitHostsConfig()).toThrow('ATLAS_GITLAB_HOST and ATLAS_GITHUB_HOST name the same host (github.com)');
    });

    it('a2) ATLAS_GITLAB_API_BASE is honoured only on a test run, never in production, and only on loopback', () => {
        expect(gitlabApiBase()).toBe('https://gitlab.com/api/v4');
        vi.stubEnv('ATLAS_GITLAB_HOST', 'gitlab.example.com');
        expect(gitlabApiBase()).toBe('https://gitlab.example.com/api/v4');
        vi.stubEnv('ATLAS_GITLAB_API_BASE', 'http://127.0.0.1:6093/');
        expect(gitlabApiBase()).toBe('http://127.0.0.1:6093');
        const refused =
            'ATLAS_GITLAB_API_BASE is a test-only override: it needs ATLAS_E2E=1 (not NODE_ENV=production) and a loopback URL such as http://127.0.0.1:6093';
        for (const bad of ['http://gitlab.evil.example', 'http://user:pw@127.0.0.1:6093']) {
            vi.stubEnv('ATLAS_GITLAB_API_BASE', bad);
            expect(() => gitlabApiBase()).toThrow(refused);
        }
        vi.stubEnv('ATLAS_GITLAB_API_BASE', 'http://127.0.0.1:6093');
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('ATLAS_E2E', '1');
        expect(() => gitlabApiBase()).toThrow(refused);
    });

    it('a3) one host rule: providerFor agrees with every record’s claims', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', 'ghe.example.com');
        vi.stubEnv('ATLAS_GITLAB_HOST', 'gitlab.example.com');
        const records = [github, gitlab];
        for (const [url, id] of [
            ['https://ghe.example.com/a/b.git', 'github'],
            ['https://gitlab.example.com/a/b.git', 'gitlab'],
            ['https://gitlab.com/a/b.git', null],
            ['https://github.com/a/b.git', null],
            ['https://unknown.example/a/b.git', null],
        ] as const) {
            const host = urlHost(url) ?? '';
            expect(records.filter((r) => r.claims(host)).map((r) => r.id)).toEqual(id ? [id] : []);
            if (id) expect(providerFor(url).id).toBe(id);
        }
        vi.unstubAllEnvs();
        expect(github.claims('github.com')).toBe(true);
        expect(gitlab.claims('gitlab.com')).toBe(true);
        expect(providerFor('git@gitlab.com:acme/api.git').id).toBe('gitlab');
        expect(gitlab.claims('github.com')).toBe(false);
    });

    it('b) repo URLs: nested groups and .git pass, /-/ and another host do not', () => {
        expect(providerFor('https://gitlab.com/Acme/Platform/API.git').id).toBe('gitlab');
        expect(gitlab.repoSlug('https://gitlab.com/Acme/Platform/API.git')).toBe('acme/platform/api');
        expect(gitlab.repoSlug('git@gitlab.com:acme/api.git')).toBe('acme/api');
        // Every URL providerFor calls GitLab gets the same slug.
        for (const same of ['https://gitlab.com:443/Acme/API', 'ssh://git@gitlab.com/acme/api.git', 'ssh://git@gitlab.com:22/acme/api/']) {
            expect(providerFor(same).id).toBe('gitlab');
            expect(gitlab.repoSlug(same)).toBe('acme/api');
        }
        expect(() => gitlab.assertRepoUrl('https://gitlab.com:443/acme/api')).not.toThrow();
        expect(gitlab.repoSlug('ssh://git@gitlab.com:2222/acme/api.git')).toBeNull();
        for (const bad of ['https://gitlab.com/acme', 'https://gitlab.com/acme/api/-/tree/main', 'https://github.com/acme/api', null])
            expect(gitlab.repoSlug(bad)).toBeNull();
        expect(() => gitlab.assertRepoUrl('https://gitlab.com/acme/platform/api.git')).not.toThrow();
        for (const bad of ['https://gitlab.com/acme/api/-/tree/main', 'http://gitlab.com/acme/api', 'https://gitlab.example.com/acme/api', 'https://gitlab.com/acme'])
            expect(() => gitlab.assertRepoUrl(bad)).toThrow('Use an https:// repository URL: https://gitlab.com/<group>/<project>');
    });

    it('c) MR URLs parse with a tail and only on the configured host', () => {
        expect(prProviderFor('https://gitlab.com/acme/platform/api/-/merge_requests/5/diffs?tab=pipelines')?.ref).toEqual({
            slug: 'acme/platform/api',
            path: 'acme/platform/api',
            number: '5',
        });
        expect(prProviderFor('https://gitlab.com/Acme/API/-/merge_requests/5')).toMatchObject({ provider: { id: 'gitlab' }, ref: { slug: 'acme/api', path: 'Acme/API' } });
        for (const bad of [
            'https://gitlab.example.com/acme/api/-/merge_requests/5',
            'https://gitlab.com/api/-/merge_requests/5',
            'https://gitlab.com/acme/../api/-/merge_requests/5',
            'https://evil.example@gitlab.com/acme/api/-/merge_requests/5',
            'https://gitlab.com/acme/api/merge_requests/5',
            'https://gitlab.com/acme/a pi/-/merge_requests/5',
            'https://gitlab.com.evil.com/acme/api/-/merge_requests/5',
            'https://gitlab.com:1234/acme/api/-/merge_requests/5',
            'https://user@gitlab.com/acme/api/-/merge_requests/5',
            'https://user:pw@gitlab.com/acme/api/-/merge_requests/5',
            'https://evil.com/gitlab.com/acme/-/merge_requests/5',
        ])
            expect(prProviderFor(bad)).toBeNull();
        expect(gitlab.pr?.urlShape()).toBe('https://gitlab.com/<group>/<project>/-/merge_requests/<number>');
    });

    describe('opening a merge request', () => {
        let credentialId: string;
        beforeEach(async () => {
            await truncateAll();
            const cred = await credentialsService.create({
                label: 'GL',
                host: 'gitlab',
                kind: 'pat',
                username: 'oauth2',
                token: 'glpat-test',
                scope: 'api',
                expires_at: null,
            });
            credentialId = cred.id;
        });

        it('d) open POSTs the MR with PRIVATE-TOKEN to the API base and returns web_url', async () => {
            stubFetch([201, { web_url: 'https://gitlab.com/acme/api/-/merge_requests/3' }]);
            expect(await gitlab.pr?.open(openInput(credentialId))).toEqual({
                opened: true,
                url: 'https://gitlab.com/acme/api/-/merge_requests/3',
                alreadyExists: false,
            });
            const [call] = calls;
            expect(call?.url).toBe('https://gitlab.com/api/v4/projects/Acme%2FAPI/merge_requests');
            expect(call?.method).toBe('POST');
            expect(call?.headers['PRIVATE-TOKEN']).toBe('glpat-test');
            expect(call?.headers).not.toHaveProperty('Authorization');
            expect(JSON.parse(call?.body ?? '')).toEqual({ source_branch: 'atlas/wf/T-1', target_branch: 'main', title: '[T-1] x', description: 'body' });
        });

        it('e) open on 409 finds the open MR, PUTs title and description, and returns alreadyExists', async () => {
            stubFetch([409, { message: ['Another open merge request already exists'] }], [200, [{ iid: 7, web_url: 'https://gitlab.com/acme/api/-/merge_requests/7' }]], [200, {}]);
            expect(await gitlab.pr?.open(openInput(credentialId))).toEqual({
                opened: false,
                url: 'https://gitlab.com/acme/api/-/merge_requests/7',
                alreadyExists: true,
            });
            expect(calls[1]?.url).toBe('https://gitlab.com/api/v4/projects/Acme%2FAPI/merge_requests?state=opened&source_branch=atlas%2Fwf%2FT-1');
            expect(calls[2]?.method).toBe('PUT');
            expect(calls[2]?.url).toBe('https://gitlab.com/api/v4/projects/Acme%2FAPI/merge_requests/7');
            expect(JSON.parse(calls[2]?.body ?? '')).toEqual({ title: '[T-1] x', description: 'body' });
        });

        it('e3) a redirect is never followed: the token stays with the configured API', async () => {
            vi.unstubAllGlobals();
            const seen: http.IncomingHttpHeaders[] = [];
            const other = http.createServer((req, res) => {
                seen.push(req.headers);
                res.end('{}');
            });
            await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
            const otherPort = (other.address() as AddressInfo).port;
            const api = http.createServer((req, res) => {
                res.writeHead(307, { Location: `http://127.0.0.1:${otherPort}${req.url}` }).end();
            });
            await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
            const apiPort = (api.address() as AddressInfo).port;
            try {
                vi.stubEnv('ATLAS_GITLAB_API_BASE', `http://127.0.0.1:${apiPort}`);
                expect(await gitlab.pr?.open(openInput(credentialId))).toEqual({
                    opened: false,
                    url: null,
                    alreadyExists: false,
                    error: `GitLab request failed: the GitLab API at 127.0.0.1:${apiPort} answered 307: redirect refused. A moved or renamed project redirects there: point the repo URL at its new path`,
                });
                expect(await gitlab.pr?.read('https://gitlab.com/acme/api/-/merge_requests/5', 'glpat-test')).toBeNull();
                expect(seen).toEqual([]);
            } finally {
                await new Promise((r) => api.close(r));
                await new Promise((r) => other.close(r));
            }
        });

        it('e2) another status, no credential or an unreadable one: an error that never carries the token', async () => {
            stubFetch([403, { message: 'glpat-test is forbidden' }]);
            const refused = await gitlab.pr?.open(openInput(credentialId));
            expect(refused).toEqual({ opened: false, url: null, alreadyExists: false, error: 'GitLab refused the merge request (403): *** is forbidden' });
            expect(await gitlab.pr?.open(openInput(null))).toEqual({
                opened: false,
                url: null,
                alreadyExists: false,
                error: 'project credential_id is not configured — set it in Project Settings and re-run',
            });
            expect((await gitlab.pr?.open(openInput('missing')))?.error).toBe(
                'project credential missing not found or token unreadable — re-attach it in Project Settings',
            );
        });

        it('e4) a credential of another provider, a URL with no project path, and a 409 with no open MR each fail clearly', async () => {
            expect((await gitlab.pr?.open({ ...openInput(credentialId), gitUrl: 'https://github.com/acme/api' }))?.error).toBe(
                'GL is a GitLab credential; github.com is a GitHub repo. Pick a GitHub credential.',
            );
            expect((await gitlab.pr?.open({ ...openInput(credentialId), gitUrl: 'https://gitlab.com/acme' }))?.error).toBe(
                'https://gitlab.com/acme is not a project on gitlab.com',
            );
            stubFetch([409, { error: 'conflict' }], [200, []]);
            expect((await gitlab.pr?.open(openInput(credentialId)))?.error).toBe('GitLab refused the merge request (409): {"error":"conflict"}');
        });
    });

    it('f) gitlabPrRead maps every pipeline status and lists failed jobs that may not fail', () => {
        expect(
            gitlabPrRead({ state: 'opened', sha: 's', head_pipeline: { status: 'failed' } }, [
                { name: 'test', stage: 'test', failure_reason: 'script_failure', allow_failure: false },
                { name: 'lint', stage: 'test', failure_reason: 'script_failure', allow_failure: true },
            ]),
        ).toEqual({ state: 'open', headSha: 's', ci: { state: 'failure', failing: [{ name: 'test', detail: 'test: script_failure' }] } });
        for (const [s, ci] of [
            ['success', 'success'],
            ['canceled', 'failure'],
            ['running', 'pending'],
            ['manual', null],
            ['skipped', null],
        ] as const)
            expect(gitlabPrRead({ state: 'opened', sha: 's', head_pipeline: { status: s } }, [])?.ci?.state ?? null).toBe(ci);
        expect(gitlabPrRead({ state: 'merged', sha: 's', head_pipeline: { status: 'failed' } }, null)).toEqual({ state: 'merged', headSha: 's', ci: null });
        expect(gitlabPrRead({ state: 'closed', head_pipeline: null }, null)).toEqual({ state: 'closed', headSha: null, ci: null });
        expect(gitlabPrRead({ state: 'opened', sha: 's', head_pipeline: { status: 'failed' } }, null)?.ci).toBeNull();
        // An undocumented or missing state is a failed lookup, so it can never drive CI follow-through.
        for (const state of [undefined, null, 'reopened', 'OPENED', 'toString', 1])
            expect(gitlabPrRead({ state, sha: 's', head_pipeline: { status: 'failed' } }, [{ name: 'test' }])).toBeNull();
    });

    it('f4) a failed job with no name, stage or reason still counts, as "job"', async () => {
        expect(gitlabPrRead({ state: 'opened', sha: 's', head_pipeline: { status: 'failed' } }, [{ name: '  ', stage: 7 }])?.ci).toEqual({
            state: 'failure',
            failing: [{ name: 'job', detail: null }],
        });
        expect(await gitlab.pr?.readViaRunner('r1', 'https://gitlab.com/acme/api/pull/5')).toBeNull();
    });

    it('f2) read fetches the MR, and the failed jobs only for a failed pipeline, at the API base', async () => {
        const url = 'https://gitlab.com/acme/api/-/merge_requests/5';
        stubFetch(
            [200, { state: 'opened', sha: 's', head_pipeline: { id: 9, status: 'failed' } }],
            [200, [{ name: 'unit', stage: 'test', failure_reason: 'script_failure' }]],
        );
        expect(await gitlab.pr?.read(url, 'glpat-test')).toEqual({ state: 'open', headSha: 's', ci: { state: 'failure', failing: [{ name: 'unit', detail: 'test: script_failure' }] } });
        expect(calls.map((c) => c.url)).toEqual([
            'https://gitlab.com/api/v4/projects/acme%2Fapi/merge_requests/5',
            'https://gitlab.com/api/v4/projects/acme%2Fapi/pipelines/9/jobs?scope[]=failed&per_page=100',
        ]);
        stubFetch([200, { state: 'opened', sha: 's', head_pipeline: { id: 9, status: 'failed' } }], [502, {}]);
        expect((await gitlab.pr?.read(url, 'glpat-test'))?.ci).toBeNull();
        stubFetch([404, {}]);
        expect(await gitlab.pr?.read(url, 'glpat-test')).toBeNull();
        expect(await gitlab.pr?.read('https://github.com/a/b/pull/1', 'glpat-test')).toBeNull();
        expect(await gitlab.pr?.title(url)).toBeNull();
    });

    it('f3) readViaRunner asks the runner’s glab and folds the same shape', async () => {
        const url = 'https://gitlab.com/acme/api/-/merge_requests/5';
        vi.mocked(callRunner).mockResolvedValueOnce({ json: JSON.stringify({ mr: { state: 'merged', sha: 's' }, failed_jobs: null }) });
        expect(await gitlab.pr?.readViaRunner('r1', url)).toEqual({ state: 'merged', headSha: 's', ci: null });
        expect(callRunner).toHaveBeenCalledWith('r1', 'local.rpc', { op: 'gh.prView', provider: 'gitlab', url, fields: [] }, { timeoutMs: 60_000 });
        vi.mocked(callRunner).mockRejectedValueOnce(new Error('offline'));
        expect(await gitlab.pr?.readViaRunner('r1', url)).toBeNull();
    });
});
