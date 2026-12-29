// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { ApiError } from '../utils/errors.js';
import { envHost, testApiBase } from './git-providers/host-env.js';

// ADR 0036 — one GitHub host per install, from ATLAS_GITHUB_HOST (github.com or
// one GitHub Enterprise Server). The single source of the host and API base:
// a token is only ever sent to githubApiBase(), never to a URL a user supplied.
// The env parsing and the loopback test override live in git-providers/host-env.ts.

export function githubHost(): string {
    return envHost('ATLAS_GITHUB_HOST', 'github.com', 'github.example.com');
}

export function githubApiBase(): string {
    const override = testApiBase('ATLAS_GITHUB_API_BASE', 'http://127.0.0.1:6092');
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

// Parses a GitHub PR URL into its constituents. Returns null for any URL that
// doesn't match the GitHub pull-request shape on the configured host
// (ATLAS_GITHUB_HOST) — the REST route uses this to 400 a 'pull_request' link
// with a non-PR URL. The host group excludes `@`, so userinfo can't smuggle one.
// Lives here, not in external-links.ts, so git-providers/github.ts reads it
// without a static import cycle (external-links imports git-providers).
const GITHUB_PR_RE = /^https?:\/\/([^/@?#\s]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/;

export function parseGithubPrUrl(
    url: string,
): { owner: string; repo: string; number: string } | null {
    const m = GITHUB_PR_RE.exec(url.trim());
    // The four groups are not optional, so a match fills every one.
    if (!m || m[1]!.toLowerCase() !== githubHost()) return null;
    return { owner: m[2]!, repo: m[3]!, number: m[4]! };
}
