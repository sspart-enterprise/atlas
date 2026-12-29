// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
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

    it('e) ATLAS_GITHUB_API_BASE is honoured only on a test run, never in production, and only on loopback', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', '');
        vi.stubEnv('ATLAS_E2E', '1');
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('ATLAS_GITHUB_API_BASE', 'http://127.0.0.1:6092/');
        expect(githubApiBase()).toBe('http://127.0.0.1:6092');
        vi.stubEnv('ATLAS_GITHUB_API_BASE', 'http://[::1]:6092');
        expect(githubApiBase()).toBe('http://[::1]:6092');
        for (const bad of ['https://evil.example', 'http://127.0.0.1.evil.io:6092', 'http://user:pw@127.0.0.1:6092', 'file:///etc/passwd', 'not a url']) {
            vi.stubEnv('ATLAS_GITHUB_API_BASE', bad);
            expect(() => githubApiBase()).toThrow('ATLAS_GITHUB_API_BASE is a test-only override');
        }
        vi.stubEnv('ATLAS_GITHUB_API_BASE', 'http://127.0.0.1:6092');
        vi.stubEnv('NODE_ENV', 'production');
        expect(() => githubApiBase()).toThrow('ATLAS_GITHUB_API_BASE is a test-only override');
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('ATLAS_E2E', '');
        expect(() => githubApiBase()).toThrow('ATLAS_GITHUB_API_BASE is a test-only override');
        vi.stubEnv('NODE_ENV', 'test');
        expect(githubApiBase()).toBe('http://127.0.0.1:6092');
        vi.stubEnv('ATLAS_GITHUB_API_BASE', '');
        expect(githubApiBase()).toBe('https://api.github.com');
    });

    it('g) assertGithubUrl refuses a path that is not exactly owner/repo', () => {
        vi.stubEnv('ATLAS_GITHUB_HOST', '');
        expect(() => assertGithubUrl('https://github.com/acme/web/tree/main')).toThrow('Use an https:// repository URL: https://github.com/<owner>/<repo>');
    });
});
