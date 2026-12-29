// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';

const creds = vi.hoisted(() => ({ host: 'github' as string, kind: 'pat' as string }));
vi.mock('../credentials.js', () => ({
    credentialsService: {
        get: vi.fn(async (id: string) => (id === 'missing' ? null : { id, label: 'Bot', host: creds.host, kind: creds.kind, username: 'u' })),
        getToken: vi.fn(async () => 'tok'),
    },
}));

import { github } from './github.js';
import { gitlab } from './gitlab.js';
import { bitbucket } from './bitbucket.js';
import { bitbucketDc } from './bitbucket-dc.js';
import { listCredentialRepos } from './index.js';

let urls: string[];
function stubFetch(...pages: { body: unknown; status?: number; link?: string }[]) {
    urls = [];
    const queue = [...pages];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
            urls.push(url);
            const page = queue.shift() ?? { body: {}, status: 500 };
            return new Response(JSON.stringify(page.body), { status: page.status ?? 200, headers: page.link ? { link: page.link } : {} });
        }),
    );
}

const ghRepo = (full: string, extra: Record<string, unknown> = {}) => ({
    name: full.split('/')[1],
    full_name: full,
    owner: { login: full.split('/')[0] },
    clone_url: `https://github.com/${full}.git`,
    default_branch: 'main',
    private: true,
    ...extra,
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    creds.host = 'github';
    creds.kind = 'pat';
});

describe('GitHub listRepos', () => {
    it('PAT: pages /user/repos (owner, collaborator, org member) and filters by q on the full name', async () => {
        stubFetch(
            { body: [ghRepo('acme/web'), ghRepo('acme/api')], link: '<https://api.github.com/user/repos?page=2>; rel="next"' },
            { body: [ghRepo('Zeta/Web-UI', { private: false, default_branch: 'trunk' }), { full_name: 'broken' }] },
        );
        const repos = await github.listRepos!({ kind: 'pat' }, 'tok', 'WEB');
        expect(urls[0]).toBe('https://api.github.com/user/repos?per_page=100&sort=full_name&affiliation=owner,collaborator,organization_member');
        expect(urls[1]).toBe('https://api.github.com/user/repos?page=2');
        expect(repos).toEqual([
            { owner: 'acme', name: 'web', full_name: 'acme/web', clone_url: 'https://github.com/acme/web.git', default_branch: 'main', private: true },
            { owner: 'Zeta', name: 'Web-UI', full_name: 'Zeta/Web-UI', clone_url: 'https://github.com/Zeta/Web-UI.git', default_branch: 'trunk', private: false },
        ]);
    });

    it('App: reads the installation repositories', async () => {
        stubFetch({ body: { repositories: [ghRepo('acme/web')] } });
        const repos = await github.listRepos!({ kind: 'github_app' }, 'tok', '');
        expect(urls[0]).toBe('https://api.github.com/installation/repositories?per_page=100');
        expect(repos?.map((r) => r.full_name)).toEqual(['acme/web']);
    });

    it('stops at the cap and returns null on a failed page', async () => {
        const many = Array.from({ length: 100 }, (_, i) => ghRepo(`acme/r${i}`));
        stubFetch({ body: many, link: '<https://api.github.com/x?page=2>; rel="next"' }, { body: many, link: '<https://api.github.com/x?page=3>; rel="next"' });
        expect(await github.listRepos!({ kind: 'pat' }, 'tok', '')).toHaveLength(200);
        expect(urls).toHaveLength(2);
        stubFetch({ body: { message: 'Bad credentials' }, status: 401 });
        expect(await github.listRepos!({ kind: 'pat' }, 'tok', '')).toBeNull();
    });
});

describe('GitLab listRepos', () => {
    const glProject = (path: string, extra: Record<string, unknown> = {}) => ({
        path: path.split('/').pop(),
        path_with_namespace: path,
        namespace: { full_path: path.split('/').slice(0, -1).join('/') },
        http_url_to_repo: `https://gitlab.com/${path}.git`,
        default_branch: 'main',
        visibility: 'private',
        ...extra,
    });

    it('asks GitLab to search the projects the token is a member of', async () => {
        stubFetch({ body: [glProject('grp/sub/api'), glProject('grp/web', { visibility: 'public', default_branch: null })] });
        const repos = await gitlab.listRepos!({ kind: 'pat' }, 'tok', 'a b');
        expect(urls).toEqual(['https://gitlab.com/api/v4/projects?membership=true&simple=true&order_by=path&sort=asc&per_page=100&page=1&search=a%20b']);
        expect(repos).toEqual([
            { owner: 'grp/sub', name: 'api', full_name: 'grp/sub/api', clone_url: 'https://gitlab.com/grp/sub/api.git', default_branch: 'main', private: true },
            { owner: 'grp', name: 'web', full_name: 'grp/web', clone_url: 'https://gitlab.com/grp/web.git', default_branch: null, private: false },
        ]);
    });

    it('reads a second page only when the first is full, and null on a failure', async () => {
        const full = Array.from({ length: 100 }, (_, i) => glProject(`grp/r${i}`));
        stubFetch({ body: full }, { body: [glProject('grp/last')] });
        expect(await gitlab.listRepos!({ kind: 'pat' }, 'tok', '')).toHaveLength(101);
        expect(urls[1]).toContain('&page=2');
        stubFetch({ body: { message: '401 Unauthorized' }, status: 401 });
        expect(await gitlab.listRepos!({ kind: 'pat' }, 'tok', '')).toBeNull();
    });
});

describe('Bitbucket Cloud listRepos', () => {
    const bbRepo = (full: string, extra: Record<string, unknown> = {}) => ({
        slug: full.split('/')[1],
        full_name: full,
        workspace: { slug: full.split('/')[0] },
        mainbranch: { name: 'main' },
        is_private: true,
        ...extra,
    });

    it('lists the repos the token is a member of, quoting the search and building the clone URL from the full name', async () => {
        stubFetch(
            { body: { values: [bbRepo('acme/web'), { slug: 'x' }], next: 'https://api.bitbucket.org/2.0/repositories?page=2' } },
            { body: { values: [bbRepo('acme/web-ui', { mainbranch: null, is_private: false })], next: 'https://evil.example/2.0/steal' } },
        );
        const repos = await bitbucket.listRepos!({ kind: 'pat' }, 'tok', 'we"b\\');
        expect(urls).toEqual([
            `https://api.bitbucket.org/2.0/repositories?role=member&pagelen=100&sort=full_name&q=${encodeURIComponent('full_name ~ "web"')}`,
            // A next link off the API base is never followed: the token would go with it.
            'https://api.bitbucket.org/2.0/repositories?page=2',
        ]);
        expect(repos).toEqual([
            { owner: 'acme', name: 'web', full_name: 'acme/web', clone_url: 'https://bitbucket.org/acme/web.git', default_branch: 'main', private: true },
            { owner: 'acme', name: 'web-ui', full_name: 'acme/web-ui', clone_url: 'https://bitbucket.org/acme/web-ui.git', default_branch: null, private: false },
        ]);
    });

    it('lists without a filter, and null on a refused page', async () => {
        stubFetch({ body: { values: [] } });
        expect(await bitbucket.listRepos!({ kind: 'pat' }, 'tok', '')).toEqual([]);
        expect(urls).toEqual(['https://api.bitbucket.org/2.0/repositories?role=member&pagelen=100&sort=full_name']);
        stubFetch({ body: {}, status: 401 });
        expect(await bitbucket.listRepos!({ kind: 'pat' }, 'tok', '')).toBeNull();
    });
});

describe('Bitbucket Data Center listRepos', () => {
    const dcRepo = (key: string, slug: string, extra: Record<string, unknown> = {}) => ({
        slug,
        project: { key },
        public: false,
        links: { clone: [{ name: 'ssh', href: `ssh://git@bb.example.com/${key}/${slug}.git` }, { name: 'http', href: `https://bb.example.com/scm/${key}/${slug}.git` }] },
        ...extra,
    });

    it('pages by nextPageStart, names repos KEY/slug and takes the http clone link', async () => {
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'bb.example.com');
        stubFetch(
            { body: { values: [dcRepo('ACME', 'web'), dcRepo('ACME', 'nolinks', { links: {} }), { slug: 1 }], isLastPage: false, nextPageStart: 100 } },
            { body: { values: [dcRepo('OPS', 'web-ops', { public: true })], isLastPage: true } },
        );
        const repos = await bitbucketDc.listRepos!({ kind: 'pat' }, 'tok', 'web');
        expect(urls).toEqual(['https://bb.example.com/rest/api/1.0/repos?limit=100&name=web', 'https://bb.example.com/rest/api/1.0/repos?limit=100&name=web&start=100']);
        expect(repos).toEqual([
            { owner: 'ACME', name: 'web', full_name: 'ACME/web', clone_url: 'https://bb.example.com/scm/ACME/web.git', default_branch: null, private: true },
            { owner: 'OPS', name: 'web-ops', full_name: 'OPS/web-ops', clone_url: 'https://bb.example.com/scm/OPS/web-ops.git', default_branch: null, private: false },
        ]);
    });

    it('lists without a filter, and null on a refused page', async () => {
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'bb.example.com');
        stubFetch({ body: { values: [], isLastPage: true } });
        expect(await bitbucketDc.listRepos!({ kind: 'pat' }, 'tok', '')).toEqual([]);
        expect(urls).toEqual(['https://bb.example.com/rest/api/1.0/repos?limit=100']);
        stubFetch({ body: {}, status: 403 });
        expect(await bitbucketDc.listRepos!({ kind: 'pat' }, 'tok', '')).toBeNull();
    });
});

describe('listCredentialRepos', () => {
    it('routes on the credential host; generic git has no list', async () => {
        creds.host = 'generic';
        expect(await listCredentialRepos('c1', '')).toEqual({ supported: false, repos: [] });
    });

    it('502s when the host refuses the token, 404s an unknown credential', async () => {
        stubFetch({ body: {}, status: 401 });
        await expect(listCredentialRepos('c1', '')).rejects.toMatchObject({ status: 502, kind: 'credentials_invalid' });
        await expect(listCredentialRepos('missing', '')).rejects.toMatchObject({ status: 404 });
    });
});
