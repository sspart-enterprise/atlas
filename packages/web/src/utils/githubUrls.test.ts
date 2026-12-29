// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import {
    bitbucketDcPrUrlRe,
    bitbucketPrUrlRe,
    gitProviderOf,
    githubPrUrlRe,
    githubRepoUrlRe,
    gitlabMrUrlRe,
    repoUrlRe,
} from './githubUrls.js';

// The server lowercases the host before comparing; the dialog must accept what it accepts.
describe('githubUrls', () => {
    it('match the host in any case', () => {
        expect(githubPrUrlRe('github.com').test('https://GitHub.com/acme/web/pull/7')).toBe(true);
        expect(githubRepoUrlRe('ghe.example.com').test('https://GHE.Example.com/acme/web.git')).toBe(true);
    });

    it('refuse a look-alike host', () => {
        expect(githubPrUrlRe('ghe.example.com').test('https://ghe.example.com.evil.io/a/b/pull/1')).toBe(false);
        expect(githubRepoUrlRe('ghe.example.com').test('https://gheXexample.com/a/b')).toBe(false);
    });
});

describe('git provider URLs', () => {
    it('gitProviderOf follows the configured hosts; an unknown https host is generic', () => {
        const s = { github_host: 'github.com', gitlab_host: 'gitlab.example.com' };
        expect(gitProviderOf('https://GitLab.Example.com/a/b/c.git', s)).toBe('gitlab');
        expect(gitProviderOf('https://git.example.com/a/b', s)).toBe('generic');
        expect(gitProviderOf('https://github.com:443/a/b', s)).toBe('github');
        expect(gitProviderOf('git@gitlab.example.com:a/b.git', s)).toBe('gitlab');
        // No parseable host is GitHub, as on the server (legacy and local repos).
        expect(gitProviderOf('', s)).toBe('github');
        expect(gitProviderOf('/srv/repos/web', s)).toBe('github');
    });

    it('gitlabMrUrlRe takes a nested group on the configured host only', () => {
        const re = gitlabMrUrlRe('gitlab.example.com');
        expect(re.test('https://GitLab.example.com/grp/sub/proj/-/merge_requests/12')).toBe(true);
        expect(re.test('https://gitlab.example.com/grp/proj/-/merge_requests/12#note_1')).toBe(true);
        expect(re.test('https://gitlab.example.com.evil.io/grp/proj/-/merge_requests/12')).toBe(false);
        expect(re.test('https://gitlab.example.com/grp/proj/merge_requests/12')).toBe(false);
    });

    it('repoUrlRe wants https, no userinfo and at least two path segments', () => {
        expect(repoUrlRe.test('https://git.example.com/a/b/c.git')).toBe(true);
        expect(repoUrlRe.test('https://git.example.com:8443/a/b')).toBe(true);
        expect(repoUrlRe.test('http://git.example.com/a/b')).toBe(false);
        expect(repoUrlRe.test('https://u:p@git.example.com/a/b')).toBe(false);
        expect(repoUrlRe.test('https://git.example.com/a')).toBe(false);
    });

    // W6b Task 6 (11db5cad): Bitbucket Cloud and Data Center PR shapes.
    it('bitbucketPrUrlRe takes a bitbucket.org PR only', () => {
        const re = bitbucketPrUrlRe();
        expect(re.test('https://bitbucket.org/ws/repo/pull-requests/5')).toBe(true);
        expect(re.test('https://BitBucket.org/ws/repo/pull-requests/5/overview')).toBe(true);
        expect(re.test('https://bitbucket.org/ws/repo/pull-requests/5?tab=diff')).toBe(true);
        expect(re.test('https://bitbucket.org/ws/repo/pull-requests/abc')).toBe(false);
        expect(re.test('https://bitbucket.org/ws/pull-requests/5')).toBe(false);
        expect(re.test('https://bitbucket.org.evil.io/ws/repo/pull-requests/5')).toBe(false);
        expect(re.test('https://bitbucket.org/ws/repo/pull/5')).toBe(false);
    });

    it('bitbucketDcPrUrlRe takes project and personal repos on the DC host only', () => {
        const re = bitbucketDcPrUrlRe('bitbucket.corp.example');
        expect(re.test('https://bitbucket.corp.example/projects/ABC/repos/web/pull-requests/2')).toBe(true);
        expect(re.test('https://Bitbucket.Corp.Example/users/~alice/repos/web/pull-requests/2/diff')).toBe(true);
        expect(re.test('https://bitbucket.corp.example/projects/ABC/repos/web/pull-requests/x')).toBe(false);
        expect(re.test('https://bitbucket.corp.example/teams/ABC/repos/web/pull-requests/2')).toBe(false);
        expect(re.test('https://bitbucketXcorp.example/projects/ABC/repos/web/pull-requests/2')).toBe(false);
        expect(re.test('https://bitbucket.org/projects/ABC/repos/web/pull-requests/2')).toBe(false);
    });

    it('gitProviderOf: bitbucket.org is Cloud; the DC host is DC; without a DC host it is generic', () => {
        const s = { github_host: 'github.com', gitlab_host: 'gitlab.com' };
        expect(gitProviderOf('https://bitbucket.org/ws/repo.git', s)).toBe('bitbucket');
        expect(gitProviderOf('git@bitbucket.org:ws/repo.git', s)).toBe('bitbucket');
        const dc = 'https://bitbucket.corp.example/scm/abc/web.git';
        expect(gitProviderOf(dc, { ...s, bitbucket_dc_host: 'Bitbucket.Corp.Example' })).toBe('bitbucket_dc');
        expect(gitProviderOf(dc, { ...s, bitbucket_dc_host: null })).toBe('generic');
        expect(gitProviderOf(dc, s)).toBe('generic');
    });

    it('gitProviderOf reads hosts as the server does: ssh :22 dropped, other ports kept, other schemes hostless', () => {
        const s = { github_host: 'github.com', gitlab_host: 'gitlab.example.com' };
        expect(gitProviderOf('ssh://git@GitLab.example.com:22/a/b.git', s)).toBe('gitlab');
        expect(gitProviderOf('ssh://git@gitlab.example.com:2222/a/b.git', s)).toBe('generic');
        expect(gitProviderOf('https://gitlab.example.com:8443/a/b', s)).toBe('generic');
        expect(gitProviderOf('https://gitlab.example.com:443/a/b', s)).toBe('gitlab');
        // Not http(s) or ssh: no host, so GitHub (legacy rule).
        expect(gitProviderOf('ftp://gitlab.example.com/a/b', s)).toBe('github');
    });
});
