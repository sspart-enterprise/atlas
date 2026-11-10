import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertGithubUrl, githubApiBase, githubHost, githubRepoSlug } from './github-host.js';

describe('github-host', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('a) defaults to github.com and its API', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', '');
        expect(githubHost()).toBe('github.com');
        expect(githubApiBase()).toBe('https://api.github.com');
    });

    it('b) a GHES host uses /api/v3; anything but a bare hostname stops with the variable’s name', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', ' GHE.Example.com ');
        expect(githubHost()).toBe('ghe.example.com');
        expect(githubApiBase()).toBe('https://ghe.example.com/api/v3');
        for (const bad of ['https://ghe.example.com', 'ghe.example.com/x', 'ghe.example.com@evil.io', 'a b']) {
            vi.stubEnv('ATLAS_GITHUB_HOST', bad);
            expect(() => githubHost()).toThrow('ATLAS_GITHUB_HOST must be a bare hostname');
        }
    });

    it('b2) the default :443 is dropped, so a repo URL on that host still matches', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', 'ghe.example.com:443');
        expect(githubHost()).toBe('ghe.example.com');
        expect(githubApiBase()).toBe('https://ghe.example.com/api/v3');
        expect(() => assertGithubUrl('https://ghe.example.com/acme/web.git')).not.toThrow();
        expect(() => assertGithubUrl('https://ghe.example.com:443/acme/web.git')).not.toThrow();
        vi.stubEnv('ATLAS_GITHUB_HOST', 'ghe.example.com:8443');
        expect(githubHost()).toBe('ghe.example.com:8443');
        expect(() => assertGithubUrl('https://ghe.example.com:8443/acme/web.git')).not.toThrow();
    });

    it('c) assertGithubUrl accepts only https on the configured host', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', 'ghe.example.com');
        expect(() => assertGithubUrl('https://ghe.example.com/acme/web.git')).not.toThrow();
        for (const bad of [
            'https://github.com/acme/web',
            'https://ghe.example.com.evil.io/acme/web',
            'http://ghe.example.com/acme/web',
            'not a url',
        ]) {
            expect(() => assertGithubUrl(bad)).toThrow('Only https://ghe.example.com URLs are supported');
        }
    });

    it('d) githubRepoSlug reads owner/repo only from the configured host', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', 'ghe.example.com');
        expect(githubRepoSlug('https://ghe.example.com/Acme/Web.git')).toBe('acme/web');
        expect(githubRepoSlug('git@ghe.example.com:Acme/Web.git')).toBe('acme/web');
        expect(githubRepoSlug('https://github.com/acme/web')).toBeNull();
        expect(githubRepoSlug('https://ghe.example.com.evil.io/acme/web')).toBeNull();
        expect(githubRepoSlug(null)).toBeNull();
    });
});
