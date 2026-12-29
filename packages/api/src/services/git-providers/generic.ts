// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { GIT_PROVIDER_LABELS } from '@atlas/shared';
import { ApiError } from '../../utils/errors.js';
import type { GitProvider } from './index.js';
import { ownerOf, urlHost } from './provider-id.js';

// Any host no other provider claims (Gitea, Forgejo, Azure Repos, a plain git
// server): clone, commit and push over https, no pull requests. SSH remotes
// are out: there is no SSH credential to authenticate them with.

const REPO_PATH_RE = /^\/[^/]+(?:\/[^/]+)+?(?:\.git)?\/?$/;

/** The https URL on an unclaimed host with ≥2 path segments; null otherwise. */
function repoUrl(gitUrl: string | null): URL | null {
    let u: URL;
    try {
        u = new URL((gitUrl ?? '').trim());
    } catch {
        return null;
    }
    if (u.protocol !== 'https:' || u.username || u.password || ownerOf(urlHost(u.href)) !== null) return null;
    return REPO_PATH_RE.test(u.pathname) ? u : null;
}

export const generic: GitProvider = {
    id: 'generic',
    label: GIT_PROVIDER_LABELS.generic,
    claims: () => false,
    assertRepoUrl(url) {
        if (!repoUrl(url)) throw new ApiError('validation_error', 'Use an https:// repository URL: https://<host>/<owner>/<repo>', 400);
    },
    repoSlug(gitUrl) {
        const u = repoUrl(gitUrl);
        return u ? u.pathname.replace(/^\/|\/$/g, '').replace(/\.git$/, '').toLowerCase() : null;
    },
    pr: null,
};
