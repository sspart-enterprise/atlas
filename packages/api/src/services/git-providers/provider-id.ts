// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { GIT_PROVIDER_LABELS, type GitProviderId } from '@atlas/shared';
import { ApiError } from '../../utils/errors.js';
import { githubHost } from '../github-host.js';
import { envHost } from './host-env.js';

// Decision 1: the URL's host picks the provider. Kept apart from the records
// (index.ts) so project-repos can stamp `provider` on every row without loading
// them: project-repos sits in runner-rpc's own import graph (replica →
// runner-exec → run-repos), and a record loaded there resolves its lazy
// imports against whatever that graph holds, unmocked runner-rpc included.

const SCP_RE = /^[^@\s/]+@([^:/\s]+):/;
const DEFAULT_PORT: Record<string, string> = { 'http:': '80', 'https:': '443', 'ssh:': '22' };

/** Lower-cased `host[:port]` of an https/http/ssh/`git@host:` URL; null when there is none. Default ports dropped. */
export function urlHost(url: string | null): string | null {
    const s = (url ?? '').trim();
    const scp = SCP_RE.exec(s);
    // The group is not optional, so a match fills it.
    if (scp) return scp[1]!.toLowerCase();
    let u: URL;
    try {
        u = new URL(s);
    } catch {
        return null;
    }
    if (!(u.protocol in DEFAULT_PORT) || !u.hostname) return null;
    // `ssh:` is not a special scheme, so URL neither lower-cases its host nor drops :22.
    const host = u.hostname.toLowerCase();
    return u.port && u.port !== DEFAULT_PORT[u.protocol] ? `${host}:${u.port}` : host;
}

export function gitlabHost(): string {
    return envHost('ATLAS_GITLAB_HOST', 'gitlab.com', 'gitlab.example.com');
}

/** 400 unless `token` is free of control characters: a Bearer token is written raw on a git config
 *  line, so a newline in it would add config of its own (e.g. `core.fsmonitor`, a command). Names `label`, never the token. */
export function assertTokenClean(label: string, token: string): void {
    if (/[\x00-\x1f\x7f]/.test(token)) {
        throw new ApiError('validation_error', `The token of credential "${label}" contains a control character (such as a newline); paste it again without one.`, 400);
    }
}

/** The `http.extraheader` value git sends to `host`'s repos: Bearer for Bitbucket Data Center, basic for every other host.
 *  Throws (assertTokenClean) on a token with a control character; `label` names the credential in that error. */
export function gitAuthHeader(host: GitProviderId, username: string, token: string, label = 'this credential'): string {
    assertTokenClean(label, token);
    return host === 'bitbucket_dc'
        ? `AUTHORIZATION: Bearer ${token}`
        : `AUTHORIZATION: basic ${Buffer.from(`${username}:${token}`, 'utf8').toString('base64')}`;
}

export const BITBUCKET_CLOUD_HOST = 'bitbucket.org';

/** The Data Center host from ATLAS_BITBUCKET_DC_HOST; null when unset or blank. */
export function bitbucketDcHost(): string | null {
    if (!(process.env['ATLAS_BITBUCKET_DC_HOST'] ?? '').trim()) return null;
    return envHost('ATLAS_BITBUCKET_DC_HOST', '', 'bitbucket.example.com');
}

// The one host rule: each record's `claims` asks this table, so `providerFor`
// and `claims` cannot disagree. A provider absent here (generic) owns no host,
// nor does Data Center while ATLAS_BITBUCKET_DC_HOST is unset (its entry reads null).
const OWNED_HOSTS: [GitProviderId, () => string | null][] = [
    ['github', githubHost],
    ['gitlab', gitlabHost],
    ['bitbucket', () => BITBUCKET_CLOUD_HOST],
    ['bitbucket_dc', bitbucketDcHost],
];

/** Whether `id` is a provider that owns a host (all but generic), configured or not. */
export function ownsHost(id: GitProviderId): boolean {
    return OWNED_HOSTS.some(([owner]) => owner === id);
}

/** The host `id` owns; null for a provider that owns none (generic) or whose host is unset (Data Center). */
export function ownedHost(id: GitProviderId): string | null {
    return OWNED_HOSTS.find(([owner]) => owner === id)?.[1]() ?? null;
}

/** The provider that owns `host` (lower-cased `host[:port]`); null for any other host. */
export function ownerOf(host: string | null): GitProviderId | null {
    // An unset host (null) owns nothing, so a null `host` never matches it.
    return host === null ? null : (OWNED_HOSTS.find(([, owned]) => owned() === host)?.[0] ?? null);
}

export function providerIdFor(gitUrl: string | null): GitProviderId {
    // No parseable host ('', a local path, file://) is GitHub: what those repos did before providers.
    // Any other host is generic: push only.
    const host = urlHost(gitUrl);
    return host === null ? 'github' : (ownerOf(host) ?? 'generic');
}

/**
 * A credential of one provider attached to another provider's repo. A 400 when
 * a route throws it; at run time it stops the token before it reaches the
 * wrong host (a pair stored before the gate, or a host env changed since).
 */
export class CredentialMismatchError extends ApiError {
    constructor(message: string) {
        super('validation_error', message, 400);
        this.name = 'CredentialMismatchError';
    }
}

/** Throws unless the credential's provider is the one that owns `gitUrl`. */
export function assertCredentialFitsUrl(cred: { label: string; host: GitProviderId }, gitUrl: string): void {
    const repo = providerIdFor(gitUrl);
    if (cred.host === repo) return;
    const want = GIT_PROVIDER_LABELS[repo];
    if (cred.host === 'bitbucket_dc' && repo === 'generic') {
        throw new CredentialMismatchError(
            `${cred.label} is a ${GIT_PROVIDER_LABELS[cred.host]} credential; ${urlHost(gitUrl) ?? gitUrl} is a Generic git repo. ATLAS_BITBUCKET_DC_HOST must be set again for Bitbucket Data Center repos.`,
        );
    }
    throw new CredentialMismatchError(
        `${cred.label} is a ${GIT_PROVIDER_LABELS[cred.host]} credential; ${urlHost(gitUrl) ?? gitUrl} is a ${want} repo. Pick a ${want} credential.`,
    );
}
