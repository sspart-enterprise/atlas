// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { CredentialKind, GitProviderId, ExternalPrState, IRepoListing, IRepoListResult } from '@atlas/shared';
import { ApiError } from '../../utils/errors.js';
import { credentialsService } from '../credentials.js';
import type { CiResult } from '../ci-routing.js';
import type { openPullRequest, OpenPullRequestResult } from '../worktree-orchestrator.js';
import { bitbucket } from './bitbucket.js';
import { bitbucketDc } from './bitbucket-dc.js';
import { generic } from './generic.js';
import { github } from './github.js';
import { gitlab } from './gitlab.js';
import { ownedHost, providerIdFor, urlHost } from './provider-id.js';

// Every "how do I talk to this git host" decision goes through one record,
// chosen from the URL's host. Nothing about the provider is stored on a repo.

export interface PrRead {
    state: ExternalPrState;
    headSha: string | null;
    ci: CiResult | null;
}
/** `slug` is lower-cased (a map key); `path` keeps the host's case (an API path). */
export interface PrRef {
    slug: string;
    path: string;
    number: string;
}
type OpenPrInput = Parameters<typeof openPullRequest>[0] & { gitUrl: string };

export interface PullRequests {
    /** 'pull request' | 'merge request' */
    noun: string;
    /** For a 400: `https://<host>/<owner>/<repo>/pull/<number>`. */
    urlShape(): string;
    parseUrl(url: string): PrRef | null;
    /** Best-effort title at link time; null on any failure. */
    title(url: string): Promise<string | null>;
    /** With a server credential's token. Null on any failure. */
    read(url: string, token: string): Promise<PrRead | null>;
    /** Through a runner's own CLI login. Null on any failure. */
    readViaRunner(runnerId: string, url: string, identity?: string | null): Promise<PrRead | null>;
    /** On the server: local mode, or runner mode when `serverOpensWithCredential` and the repo has a credential. */
    open(input: OpenPrInput): Promise<OpenPullRequestResult>;
    /** Spread into `git.op openPr` / `local.rpc gh.prView`: `{}` for GitHub, `{ provider: 'gitlab' }`. */
    runnerWire: { provider?: 'gitlab' };
    /** The CLI a runner must be logged into to open this host's PRs itself; null when the host has none (PRs only on the server, credential required). */
    cli: 'gh' | 'glab' | null;
    serverOpensWithCredential: boolean;
}

/** Whether the server (not the runner's CLI) opens this repo's PRs: a CLI-less host always, else when the provider opens with the repo's credential. */
export function opensOnServer(pr: PullRequests, repo: { credential_id: string | null }): boolean {
    return pr.cli === null || (pr.serverOpensWithCredential && !!repo.credential_id);
}

export interface GitProvider {
    id: GitProviderId;
    label: string;
    /** True for a host this provider owns. Generic owns none. */
    claims(host: string): boolean;
    /** 400 validation_error unless this provider accepts `url` as a repo URL. */
    assertRepoUrl(url: string): void;
    /** Lower-cased repo path for an https or `git@host:` URL on this provider's host; null otherwise. */
    repoSlug(gitUrl: string | null): string | null;
    /** Null: the host has no pull-request support in Atlas. */
    pr: PullRequests | null;
    /** The repos `token` can see whose full name contains `q`, at most REPO_LIST_CAP; null on any failure.
     *  Absent: the host has no repo list (generic git), so the picker falls back to a pasted URL. */
    listRepos?: (cred: { kind: CredentialKind }, token: string, q: string) => Promise<IRepoListing[] | null>;
}

// Data Center is listed always; with ATLAS_BITBUCKET_DC_HOST unset it owns no
// host, so providerIdFor never returns it and its parseUrl matches nothing.
const PROVIDERS: Record<GitProviderId, GitProvider> = { github, gitlab, bitbucket, bitbucket_dc: bitbucketDc, generic };

export { urlHost };

/** GET /api/credentials/:id/repos: what the credential's own provider lists (Add repo picker). */
export async function listCredentialRepos(credentialId: string, q: string): Promise<IRepoListResult> {
    const cred = await credentialsService.get(credentialId);
    if (!cred) throw new ApiError('not_found', 'Credential not found', 404);
    const provider = PROVIDERS[cred.host];
    if (!provider.listRepos) return { supported: false, repos: [] };
    const repos = await provider.listRepos(cred, await credentialsService.getToken(credentialId), q);
    if (!repos) {
        throw new ApiError('credentials_invalid', `${provider.label} did not list repositories for ${cred.label}: check the token is valid and can read repositories.`, 502);
    }
    return { supported: true, repos };
}

/** The GitHub repos a person's own OAuth connection can see (browsing only; linking still uses an org credential). */
export async function listGithubReposWithToken(token: string, q: string): Promise<IRepoListResult> {
    const repos = await github.listRepos!({ kind: 'pat' }, token, q);
    if (!repos) throw new ApiError('credentials_invalid', 'GitHub did not list your repositories. Reconnect GitHub in Settings → Connections.', 502);
    return { supported: true, repos };
}

export function providerFor(gitUrl: string | null): GitProvider {
    return PROVIDERS[providerIdFor(gitUrl)];
}

/** The provider whose `pr.parseUrl` accepts `url`, with the parsed ref. */
export function prProviderFor(url: string): { provider: GitProvider & { pr: PullRequests }; ref: PrRef } | null {
    for (const provider of Object.values(PROVIDERS)) {
        const ref = provider.pr?.parseUrl(url);
        // A parsed ref means `provider.pr` is set; TS cannot carry that through `?.`.
        if (ref) return { provider: provider as GitProvider & { pr: PullRequests }, ref };
    }
    return null;
}

/** Every provider's URL shape, for the comments route's 400. A provider that owns no host (Data Center unset) has none. */
export function prUrlShapes(): string {
    return Object.values(PROVIDERS).flatMap((p) => (p.pr && ownedHost(p.id) ? [p.pr.urlShape()] : [])).join(' or ');
}
