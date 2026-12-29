// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { GitProviderId, IOrgSettings } from '@atlas/shared';

// The configured GitHub host (`github_host` from GET /api/settings) escaped
// into the same URL checks the server runs.
const esc = (host: string) => host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function githubPrUrlRe(host: string): RegExp {
    return new RegExp(`^https?:\\/\\/${esc(host)}\\/[^/]+\\/[^/]+\\/pull\\/\\d+(?:[/?#].*)?$`, 'i');
}

export function githubRepoUrlRe(host: string): RegExp {
    return new RegExp(`^https:\\/\\/${esc(host)}\\/([^/]+)\\/([^/]+?)(?:\\.git)?\\/?$`, 'i');
}

/** A merge request on the configured GitLab host (`gitlab_host`), nested groups included. */
export function gitlabMrUrlRe(host: string): RegExp {
    return new RegExp(
        `^https?:\\/\\/${esc(host)}\\/[^?#\\s]+?\\/-\\/merge_requests\\/\\d+(?:[/?#].*)?$`,
        'i'
    );
}

/** A pull request on Bitbucket Cloud (bitbucket.org). */
export function bitbucketPrUrlRe(): RegExp {
    return /^https?:\/\/bitbucket\.org\/[^/?#\s]+\/[^/?#\s]+\/pull-requests\/\d+(?:[/?#].*)?$/i;
}

/** A pull request on the configured Bitbucket Data Center host (`bitbucket_dc_host`), project or personal. */
export function bitbucketDcPrUrlRe(host: string): RegExp {
    return new RegExp(
        `^https?:\\/\\/${esc(host)}\\/(?:projects|users)\\/[^/?#\\s]+\\/repos\\/[^/?#\\s]+\\/pull-requests\\/\\d+(?:[/?#].*)?$`,
        'i'
    );
}

/** Any https repo URL: no userinfo, at least `<owner>/<repo>`. The provider's own path rules stay on the server. */
export const repoUrlRe = /^https:\/\/[^/@?#\s]+(?:\/[^/?#\s]+){2,}\/?$/i;

const SCP_RE = /^[^@\s/]+@([^:/\s]+):/;

// The server's `urlHost`: lower-cased host[:port], default ports dropped.
function urlHost(url: string): string | null {
    const s = url.trim();
    const scp = SCP_RE.exec(s)?.[1];
    if (scp) return scp.toLowerCase();
    let u: URL;
    try {
        u = new URL(s);
    } catch {
        return null;
    }
    if (!['http:', 'https:', 'ssh:'].includes(u.protocol) || !u.hostname) return null;
    // `ssh:` is not a special scheme, so URL neither lower-cases its host nor drops :22.
    const host = u.hostname.toLowerCase();
    return u.port && !(u.protocol === 'ssh:' && u.port === '22') ? `${host}:${u.port}` : host;
}

/**
 * The server's Decision 1 rule: the URL's host picks the provider. No host
 * ('', a local path) is GitHub, as legacy repos were; any other host is generic.
 */
export function gitProviderOf(
    url: string,
    hosts: Pick<IOrgSettings, 'github_host' | 'gitlab_host'> &
        Partial<Pick<IOrgSettings, 'bitbucket_dc_host'>>
): GitProviderId {
    const host = urlHost(url);
    if (host === null || host === hosts.github_host.toLowerCase()) return 'github';
    if (host === hosts.gitlab_host.toLowerCase()) return 'gitlab';
    if (host === 'bitbucket.org') return 'bitbucket';
    return hosts.bitbucket_dc_host && host === hosts.bitbucket_dc_host.toLowerCase()
        ? 'bitbucket_dc'
        : 'generic';
}
