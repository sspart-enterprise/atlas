import { describe, expect, it } from 'vitest';
import { gitProviderOf, githubPrUrlRe, githubRepoUrlRe, gitlabMrUrlRe, repoUrlRe } from './githubUrls.js';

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
});
