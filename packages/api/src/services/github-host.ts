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

export function githubApiBase(): string {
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
}

export function githubRepoSlug(gitUrl: string | null): string | null {
    const host = githubHost().replace(/[.]/g, '\\.');
    const m = new RegExp(`^(?:https://${host}/|git@${host}:)([^/]+)/([^/]+?)(?:\\.git)?/?$`, 'i').exec(gitUrl ?? '');
    return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}
