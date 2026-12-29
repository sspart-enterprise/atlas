// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { GIT_PROVIDER_LABELS, type ExternalPrState, type IExternalCiCheck, type ILocalRpcResult } from '@atlas/shared';
import { ApiError } from '../../utils/errors.js';
import type { CiResult } from '../ci-routing.js';
import { credentialsService } from '../credentials.js';
import { githubHost } from '../github-host.js';
import { callRunner } from '../runner-rpc.js';
import type { OpenPullRequestResult } from '../worktree-orchestrator.js';
import { testApiBase } from './host-env.js';
import type { GitProvider, PrRead, PrRef } from './index.js';
import { listings, REPO_LIST_CAP, repoListing } from './repo-list.js';
import { BITBUCKET_CLOUD_HOST, bitbucketDcHost, CredentialMismatchError, gitlabHost, ownerOf, urlHost } from './provider-id.js';

// GitLab (gitlab.com or one self-managed host per install, ATLAS_GITLAB_HOST)
// over REST v4. A token is only ever sent to gitlabApiBase(): every path below
// is built from a project path, never from a host a user supplied.

// gitlabHost lives in provider-id.ts (the host rule, loaded without the records).
export { gitlabHost };

export function gitlabApiBase(): string {
    return testApiBase('ATLAS_GITLAB_API_BASE', 'http://127.0.0.1:6093') ?? `https://${gitlabHost()}/api/v4`;
}

/** Boot: gitlabHost() and bitbucketDcHost() parse, and the GitHub, GitLab, Bitbucket Cloud and Data Center hosts all differ. */
export function assertGitHostsConfig(): void {
    const host = gitlabHost();
    if (host === githubHost()) throw new Error(`ATLAS_GITLAB_HOST and ATLAS_GITHUB_HOST name the same host (${host})`);
    for (const [name, h] of [
        ['ATLAS_GITHUB_HOST', githubHost()],
        ['ATLAS_GITLAB_HOST', host],
    ] as const) {
        if (h === BITBUCKET_CLOUD_HOST) throw new Error(`${name} and Bitbucket Cloud name the same host (${h})`);
    }
    const dc = bitbucketDcHost();
    for (const [other, h] of [
        ['ATLAS_GITHUB_HOST', githubHost()],
        ['ATLAS_GITLAB_HOST', host],
        ['Bitbucket Cloud', BITBUCKET_CLOUD_HOST],
    ] as const) {
        if (dc === h) throw new Error(`ATLAS_BITBUCKET_DC_HOST and ${other} name the same host (${h})`);
    }
}

/** One REST v4 call at gitlabApiBase(). Throws on a network error, the 10 s timeout or any redirect; other statuses are returned.
 *  Generic (any method, raw Response) so the GitLab Issues client maps statuses on top of it. */
export async function glSend(method: string, path: string, token: string, body?: unknown): Promise<Response> {
    const r = await fetch(`${gitlabApiBase()}${path}`, {
        method,
        // Never followed: fetch strips only Authorization on a cross-origin
        // redirect, so following one would hand PRIVATE-TOKEN (and a POST body)
        // to whatever host Location names.
        redirect: 'manual',
        headers: {
            'PRIVATE-TOKEN': token,
            Accept: 'application/json',
            'User-Agent': 'atlas/git-providers',
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
    });
    if (r.status >= 300 && r.status < 400) {
        await r.text().catch(() => '');
        throw new Error(`the GitLab API at ${new URL(gitlabApiBase()).host} answered ${r.status}: redirect refused. A moved or renamed project redirects there: point the repo URL at its new path`);
    }
    return r;
}

/** GET as JSON; null on any failure (non-2xx, network, timeout, bad JSON). */
async function glGet<T>(path: string, token: string): Promise<T | null> {
    try {
        const r = await glSend('GET', path, token);
        if (!r.ok) {
            // Drain so undici releases the socket.
            await r.text().catch(() => '');
            return null;
        }
        return (await r.json()) as T;
    } catch {
        return null;
    }
}

/** `group[/subgroup…]/project` as written: ≥2 segments, none `-`, `.` or `..` (the `/-/` marks a page, not a project). */
function projectPath(raw: string): string | null {
    const segments = raw.split('/');
    return segments.length >= 2 && segments.every((s) => s && !/[\s?#]/.test(s) && s !== '-' && s !== '.' && s !== '..') ? raw : null;
}

const SCP_PATH_RE = /^[^@\s/]+@[^:/\s]+:(.*)$/;

/**
 * Case-preserving project path of a repo URL on gitlabHost(); null otherwise.
 * The host comes from `urlHost`, the same parse `providerFor` uses, so every URL
 * it calls GitLab (`:443`, `ssh://`, `git@host:`) yields the same path.
 */
function repoPath(gitUrl: string | null): string | null {
    const s = (gitUrl ?? '').trim();
    if (urlHost(s) !== gitlabHost()) return null;
    // urlHost found a host, so this is either scp-style or a URL that parses.
    const raw = SCP_PATH_RE.exec(s)?.[1] ?? new URL(s).pathname;
    return projectPath(raw.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, ''));
}

// The host group excludes `@`, so userinfo can't smuggle one in; the path is
// segments without `?`, `#` or whitespace, and the first `/-/merge_requests/` wins.
const MR_RE = /^https?:\/\/([^/@?#\s]+)\/([^?#\s]+?)\/-\/merge_requests\/(\d+)(?:[/?#].*)?$/;

function parseMrUrl(url: string): PrRef | null {
    const m = MR_RE.exec(url.trim());
    // The three groups are not optional, so a match fills every one.
    if (!m || m[1]!.toLowerCase() !== gitlabHost()) return null;
    const path = projectPath(m[2]!);
    return path ? { slug: path.toLowerCase(), path, number: m[3]! } : null;
}

export interface GlMr {
    state?: unknown;
    sha?: unknown;
    web_url?: unknown;
    head_pipeline?: { id?: unknown; status?: unknown } | null;
}
export interface GlJob {
    name?: unknown;
    stage?: unknown;
    failure_reason?: unknown;
    allow_failure?: unknown;
}

const PENDING = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled', 'waiting_for_callback']);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);

const MR_STATES: Record<string, ExternalPrState> = { opened: 'open', locked: 'open', merged: 'merged', closed: 'closed' };

/**
 * Decision 7. Pure: the REST and the runner path both end here. `failedJobs` null = that read failed.
 * Null for an MR state GitLab does not document: a malformed payload is a failed lookup, never CI to act on.
 */
export function gitlabPrRead(mr: GlMr, failedJobs: GlJob[] | null): PrRead | null {
    const state = typeof mr.state === 'string' && Object.hasOwn(MR_STATES, mr.state) ? MR_STATES[mr.state] : undefined;
    if (!state) return null;
    const headSha = typeof mr.sha === 'string' ? mr.sha : null;
    // CI only matters while the MR is open, as for a GitHub PR.
    if (state !== 'open') return { state, headSha, ci: null };
    const status = mr.head_pipeline?.status;
    let ci: CiResult | null = null;
    if (status === 'success') ci = { state: 'success', failing: [] };
    else if (status === 'canceled') ci = { state: 'failure', failing: [] };
    else if (typeof status === 'string' && PENDING.has(status)) ci = { state: 'pending', failing: [] };
    else if (status === 'failed' && failedJobs) {
        // A job allowed to fail did not fail the pipeline; it is not why CI is red.
        const failing: IExternalCiCheck[] = failedJobs
            .filter((j) => j.allow_failure !== true)
            .map((j) => ({ name: str(j.name) ?? 'job', detail: [str(j.stage), str(j.failure_reason)].filter(Boolean).join(': ') || null }));
        ci = { state: 'failure', failing };
    }
    // manual, skipped, no pipeline, or a failed pipeline whose jobs could not be read: no CI reading.
    return { state, headSha, ci };
}

const projectId = (path: string) => encodeURIComponent(path);

const failed = (error: string): OpenPullRequestResult => ({ opened: false, url: null, alreadyExists: false, error });

async function openMr(input: { gitUrl: string; branch: string; base: string; title: string; body: string; credentialId: string | null }): Promise<OpenPullRequestResult> {
    const { gitUrl, branch, base, title, body, credentialId } = input;
    // The same texts as openPullRequest, so a missing credential reads the same on either host.
    if (!credentialId) return failed('project credential_id is not configured — set it in Project Settings and re-run');
    let token: string | null;
    try {
        token = await credentialsService.getToken(credentialId, gitUrl);
    } catch (err) {
        if (err instanceof CredentialMismatchError) return failed(err.message);
        token = null;
    }
    if (!token) return failed(`project credential ${credentialId} not found or token unreadable — re-attach it in Project Settings`);
    const path = repoPath(gitUrl);
    if (!path) return failed(`${gitUrl} is not a project on ${gitlabHost()}`);
    const id = projectId(path);
    const scrub = (s: string) => s.split(token).join('***');
    try {
        const r = await glSend('POST', `/projects/${id}/merge_requests`, token, { source_branch: branch, target_branch: base, title, description: body });
        const json = (await r.json().catch(() => ({}))) as { web_url?: unknown; message?: unknown };
        if (r.status === 201 && typeof json.web_url === 'string') return { opened: true, url: json.web_url, alreadyExists: false };
        if (r.status === 409) {
            const open = await glGet<{ iid?: unknown; web_url?: unknown }[]>(
                `/projects/${id}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}`,
                token,
            );
            const mr = Array.isArray(open) ? open[0] : undefined;
            if (mr && typeof mr.iid === 'number' && typeof mr.web_url === 'string') {
                // Best-effort, as `gh pr edit` is: the MR exists either way.
                const put = await glSend('PUT', `/projects/${id}/merge_requests/${mr.iid}`, token, { title, description: body }).catch(() => null);
                await put?.text().catch(() => '');
                return { opened: false, url: mr.web_url, alreadyExists: true };
            }
        }
        const message = typeof json.message === 'string' ? json.message : JSON.stringify(json.message ?? json);
        return failed(`GitLab refused the merge request (${r.status}): ${scrub(message).slice(0, 500)}`);
    } catch (err) {
        return failed(`GitLab request failed: ${scrub((err as Error).message)}`);
    }
}

export const gitlab: GitProvider = {
    id: 'gitlab',
    label: GIT_PROVIDER_LABELS.gitlab,
    claims: (host) => ownerOf(host) === 'gitlab',
    assertRepoUrl(url) {
        let u: URL | null = null;
        try {
            u = new URL(url);
        } catch {
            u = null;
        }
        // The path is repoPath's, so a URL accepted here has the slug repoSlug gives it.
        if (u?.protocol !== 'https:' || u.username || u.password || !repoPath(url)) {
            throw new ApiError('validation_error', `Use an https:// repository URL: https://${gitlabHost()}/<group>/<project>`, 400);
        }
    },
    repoSlug: (gitUrl) => repoPath(gitUrl)?.toLowerCase() ?? null,
    pr: {
        noun: 'merge request',
        urlShape: () => `https://${gitlabHost()}/<group>/<project>/-/merge_requests/<number>`,
        parseUrl: parseMrUrl,
        // Decision 8: no title read at link time.
        title: async () => null,
        async read(url, token) {
            const ref = parseMrUrl(url);
            if (!ref) return null;
            const id = projectId(ref.path);
            const mr = await glGet<GlMr>(`/projects/${id}/merge_requests/${ref.number}`, token);
            if (!mr) return null;
            const pid = mr.head_pipeline?.id;
            // Which jobs failed is only asked of an open MR's failed pipeline.
            const jobs =
                mr.head_pipeline?.status === 'failed' && typeof pid === 'number' && gitlabPrRead(mr, null)?.state === 'open'
                    ? await glGet<GlJob[]>(`/projects/${id}/pipelines/${pid}/jobs?scope[]=failed&per_page=100`, token)
                    : null;
            return gitlabPrRead(mr, Array.isArray(jobs) ? jobs : null);
        },
        async readViaRunner(runnerId, url) {
            if (!parseMrUrl(url)) return null;
            try {
                const res = await callRunner<ILocalRpcResult>(runnerId, 'local.rpc', { op: 'gh.prView', provider: 'gitlab', url, fields: [] }, { timeoutMs: 60_000 });
                const { mr, failed_jobs } = JSON.parse((res as { json: string }).json) as { mr: GlMr; failed_jobs: GlJob[] | null };
                return gitlabPrRead(mr, Array.isArray(failed_jobs) ? failed_jobs : null);
            } catch {
                return null;
            }
        },
        open: openMr,
        runnerWire: { provider: 'gitlab' },
        cli: 'glab',
        serverOpensWithCredential: true,
    },
    // GitLab filters by name itself, so two pages reach the cap.
    async listRepos(_cred, token, q) {
        const search = q ? `&search=${encodeURIComponent(q)}` : '';
        const out = [];
        for (let page = 1; page <= REPO_LIST_CAP / 100; page++) {
            const rows = await glGet<unknown[]>(`/projects?membership=true&simple=true&order_by=path&sort=asc&per_page=100&page=${page}${search}`, token);
            if (!Array.isArray(rows)) return null;
            out.push(...listings(rows, glListing));
            if (rows.length < 100) break;
        }
        return out.slice(0, REPO_LIST_CAP);
    },
};

interface GlProject {
    path?: unknown;
    path_with_namespace?: unknown;
    namespace?: { full_path?: unknown };
    http_url_to_repo?: unknown;
    default_branch?: unknown;
    visibility?: unknown;
}

const glListing = (p: GlProject) =>
    repoListing({
        owner: p.namespace?.full_path,
        name: p.path,
        full_name: p.path_with_namespace,
        clone_url: p.http_url_to_repo,
        default_branch: p.default_branch,
        private: p.visibility !== 'public',
    });
