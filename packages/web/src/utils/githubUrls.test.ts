import { describe, expect, it } from 'vitest';
import { githubPrUrlRe, githubRepoUrlRe } from './githubUrls.js';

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
