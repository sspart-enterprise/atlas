import { ApiError } from '../utils/errors.js';

// ADR 0036 — one GitHub host per install, from ATLAS_GITHUB_HOST (github.com or
// one GitHub Enterprise Server). The single source of the host and API base:
// a token is only ever sent to githubApiBase(), never to a URL a user supplied.

const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;

export function githubHost(): string {
    const host = (process.env['ATLAS_GITHUB_HOST'] ?? '').trim().toLowerCase() || 'github.com';
    if (!HOST_RE.test(host)) {
        throw new Error('ATLAS_GITHUB_HOST must be a bare hostname, for example github.example.com');
    }
    // URL drops the default port, so `host:443` compares equal to a parsed repo URL's host.
    return new URL(`https://${host}`).host;
}

// Test-only: the e2e stack points the GitHub API at a fake on loopback
// (e2e/flows/github-issues-bridge.spec.ts). Honoured only on a test run
// (ATLAS_E2E=1 or NODE_ENV=test), never under NODE_ENV=production, and only
// for a loopback URL, so no setting of it can send a token to another host.
// Set anywhere else it stops every GitHub call rather than being ignored.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

function testApiBase(): string | null {
    const raw = (process.env['ATLAS_GITHUB_API_BASE'] ?? '').trim();
    if (!raw) return null;
    const testRun = (process.env['ATLAS_E2E'] === '1' || process.env['NODE_ENV'] === 'test') && process.env['NODE_ENV'] !== 'production';
    let u: URL | null = null;
    try {
        u = new URL(raw);
    } catch {
        u = null;
    }
    if (!testRun || !u || (u.protocol !== 'http:' && u.protocol !== 'https:') || !LOOPBACK.has(u.hostname) || u.username || u.password) {
        throw new Error('ATLAS_GITHUB_API_BASE is a test-only override: it needs ATLAS_E2E=1 (not NODE_ENV=production) and a loopback URL such as http://127.0.0.1:6092');
    }
    return raw.replace(/\/+$/, '');
}

export function githubApiBase(): string {
    const override = testApiBase();
    if (override) return override;
    const host = githubHost();
    return host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`;
}

export function assertGithubUrl(url: string): void {
    let u: URL | null = null;
    try {
        u = new URL(url);
    } catch {
        u = null;
    }
    if (u?.protocol !== 'https:' || u.host !== githubHost()) {
        throw new ApiError('validation_error', `Only https://${githubHost()} URLs are supported`, 400);
    }
    // The shared schema takes nested paths for other providers; GitHub is exactly
    // owner/repo. Checked on the parsed pathname, which has already dropped `:443`.
    if (!/^\/[^/]+\/[^/]+?(?:\.git)?\/?$/.test(u.pathname)) {
        throw new ApiError('validation_error', `Use an https:// repository URL: https://${githubHost()}/<owner>/<repo>`, 400);
    }
}

export function githubRepoSlug(gitUrl: string | null): string | null {
    const host = githubHost().replace(/[.]/g, '\\.');
    const m = new RegExp(`^(?:https://${host}/|git@${host}:)([^/]+)/([^/]+?)(?:\\.git)?/?$`, 'i').exec(gitUrl ?? '');
    return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}
