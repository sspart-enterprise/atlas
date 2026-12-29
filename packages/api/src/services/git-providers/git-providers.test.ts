// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ openPullRequest: vi.fn(async () => ({ opened: true, url: 'https://github.com/o/r/pull/1', alreadyExists: false })) }));
vi.mock('../worktree-orchestrator.js', () => ({ openPullRequest: m.openPullRequest }));

import { opensOnServer, prProviderFor, providerFor, prUrlShapes, urlHost } from './index.js';
import { github } from './github.js';
import { gitlab } from './gitlab.js';
import { testApiBase } from './host-env.js';
import { assertCredentialFitsUrl, bitbucketDcHost, gitAuthHeader } from './provider-id.js';

describe('git-providers', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('a) a URL GitHub claims, and a URL with no host, are GitHub', () => {
        for (const u of ['https://github.com/acme/web.git', 'git@github.com:acme/web.git', '', '/srv/clones/web', 'file:///srv/web.git'])
            expect(providerFor(u).id).toBe('github');
    });

    it('b) urlHost lower-cases, drops default ports and reads scp-style remotes', () => {
        expect(urlHost('https://GHE.Example.com:443/a/b')).toBe('ghe.example.com');
        expect(urlHost('git@gitlab.example.com:a/b.git')).toBe('gitlab.example.com');
        expect(urlHost('ssh://git@h.example:2222/a/b')).toBe('h.example:2222');
        expect(urlHost('')).toBeNull();
    });

    it('c) prProviderFor parses a GitHub PR on the configured host only', () => {
        expect(prProviderFor('https://github.com/Acme/Web/pull/7')).toMatchObject({
            provider: { id: 'github' },
            ref: { slug: 'acme/web', path: 'Acme/Web', number: '7' },
        });
        vi.stubEnv('ATLAS_GITHUB_HOST', 'ghe.example.com');
        expect(prProviderFor('https://github.com/acme/web/pull/7')).toBeNull();
        expect(prUrlShapes()).toBe('https://ghe.example.com/<owner>/<repo>/pull/<number> or https://gitlab.com/<group>/<project>/-/merge_requests/<number> or https://bitbucket.org/<workspace>/<repo>/pull-requests/<number>');
    });

    it('d) github.pr.open passes openPullRequest its fields and the repo URL (for the credential check)', async () => {
        const opts = { worktreePath: '/w', branch: 'b', base: 'main', title: 't', body: 'x', credentialId: null, projectId: 'p', gitUrl: 'https://github.com/o/r' };
        // GitHub always has pull requests; the type allows null for push-only hosts.
        await github.pr!.open(opts);
        expect(m.openPullRequest).toHaveBeenCalledWith(opts);
    });

    it('f) an unclaimed https host is generic: push only, https repo URLs with an owner and a repo', () => {
        expect(providerFor('https://git.example.com/acme/api.git').id).toBe('generic');
        expect(providerFor('https://dev.azure.com/acme/proj/_git/api').id).toBe('generic');
        const g = providerFor('https://git.example.com/acme/api.git');
        expect(g.pr).toBeNull();
        expect(g.claims('git.example.com')).toBe(false);
        expect(g.repoSlug('https://Git.Example.com/Acme/Team/API.git')).toBe('acme/team/api');
        expect(g.repoSlug('https://github.com/acme/web')).toBeNull();
        expect(() => g.assertRepoUrl('https://git.example.com/acme/api.git')).not.toThrow();
        for (const bad of ['http://git.example.com/acme/api', 'https://u:p@git.example.com/acme/api', 'https://git.example.com/api', 'git@git.example.com:acme/api.git', 'https://github.com/acme/web'])
            expect(() => g.assertRepoUrl(bad), bad).toThrow('Use an https:// repository URL: https://<host>/<owner>/<repo>');
    });

    it('e) testApiBase keeps the GitHub message for ATLAS_GITHUB_API_BASE', () => {
        vi.stubEnv('ATLAS_GITHUB_API_BASE', 'http://evil.example');
        expect(() => testApiBase('ATLAS_GITHUB_API_BASE', 'http://127.0.0.1:6092')).toThrow(
            'ATLAS_GITHUB_API_BASE is a test-only override: it needs ATLAS_E2E=1 (not NODE_ENV=production) and a loopback URL such as http://127.0.0.1:6092',
        );
    });
    it('g) a null URL has no host; a credential on a host-less repo is named by the URL as written', () => {
        expect(urlHost(null)).toBeNull();
        expect(providerFor(null).id).toBe('github');
        expect(() => assertCredentialFitsUrl({ label: 'GL', host: 'gitlab' }, '/srv/clones/web')).toThrow(
            'GL is a GitLab credential; /srv/clones/web is a GitHub repo. Pick a GitHub credential.',
        );
        expect(() => assertCredentialFitsUrl({ label: 'GH', host: 'github' }, '/srv/clones/web')).not.toThrow();
    });
});

describe('bitbucketDcHost', () => {
    afterEach(() => vi.unstubAllEnvs());
    it('is null when unset or blank, the lower-cased host when set, and refuses a URL', () => {
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', '');
        expect(bitbucketDcHost()).toBeNull();
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', '  ');
        expect(bitbucketDcHost()).toBeNull();
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'Bitbucket.Example.com');
        expect(bitbucketDcHost()).toBe('bitbucket.example.com');
        vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'https://x');
        expect(() => bitbucketDcHost()).toThrow('must be a bare hostname');
    });
});

describe('opensOnServer', () => {
    // `pr` is non-null on the github and gitlab records.
    const ghPr = github.pr!;
    const glPr = gitlab.pr!;
    it('GitHub never, GitLab only with a credential, a CLI-less host always', () => {
        const noCli = { ...glPr, cli: null };
        expect(opensOnServer(ghPr, { credential_id: 'c' })).toBe(false);
        expect(opensOnServer(glPr, { credential_id: null })).toBe(false);
        expect(opensOnServer(glPr, { credential_id: 'c' })).toBe(true);
        expect(opensOnServer(noCli, { credential_id: null })).toBe(true);
    });
});

describe('gitAuthHeader', () => {
    it('is Bearer for Bitbucket Data Center and basic (user:token) for every other host', () => {
        expect(gitAuthHeader('bitbucket_dc', 'u', 'tok')).toBe('AUTHORIZATION: Bearer tok');
        const basic = `AUTHORIZATION: basic ${Buffer.from('u:tok').toString('base64')}`;
        for (const h of ['github', 'gitlab', 'bitbucket', 'generic'] as const) expect(gitAuthHeader(h, 'u', 'tok')).toBe(basic);
    });
});
