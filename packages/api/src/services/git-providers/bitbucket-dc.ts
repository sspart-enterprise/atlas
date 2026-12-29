// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { GIT_PROVIDER_LABELS, type ExternalPrState } from '@atlas/shared';
import { ApiError } from '../../utils/errors.js';
import { bbAllValues, bbOpen, bbRequest, bitbucketCi, type BbPage, type BbResult, type BbStatus } from './bitbucket-common.js';
import { listings, REPO_LIST_CAP, repoListing } from './repo-list.js';
import { testApiBase } from './host-env.js';
import type { GitProvider, PrRead, PrRef } from './index.js';
import { bitbucketDcHost, ownerOf, urlHost } from './provider-id.js';

// Bitbucket Data Center (one host per install, ATLAS_BITBUCKET_DC_HOST; unset =
// no Data Center, its URLs are generic) over REST 1.0 with an HTTP access token
// (Bearer, for REST and git alike). No CLI: the server opens and reads every PR.
// A token is only ever sent to bitbucketDcApiBase(): every path below is built
// from a project key and repo slug, never from a user's host.

// The host lives in provider-id.ts (the host rule, loaded without the records).
export { bitbucketDcHost };

export function bitbucketDcApiBase(): string {
    const override = testApiBase('ATLAS_BITBUCKET_DC_API_BASE', 'http://127.0.0.1:6096');
    if (override) return override;
    const host = bitbucketDcHost();
    if (!host) throw new Error('ATLAS_BITBUCKET_DC_HOST is not set');
    return `https://${host}`;
}

const okSegment = (s: string | undefined): s is string => !!s && !/[\s?#]/.test(s) && s !== '.' && s !== '..';

/** A DC repo: `key` as the API wants it (a project key upper-cased, or `~user`), `scm` = a clonable `/scm/` URL. */
interface DcRepo {
    key: string;
    repo: string;
    scm: boolean;
}

const apiKey = (key: string, personal: boolean) => (personal ? `~${key}` : key.startsWith('~') ? key : key.toUpperCase());

/** Decision 10's forms on the DC host: `/scm/<KEY|~user>/<repo>[.git]`, `/projects/<KEY>/repos/<repo>[/browse]`, `/users/<user>/repos/<repo>[/browse]`. No context path. */
function parseRepo(gitUrl: string | null): DcRepo | null {
    const s = (gitUrl ?? '').trim();
    const host = bitbucketDcHost();
    if (!host || urlHost(s) !== host) return null;
    let path: string;
    try {
        path = new URL(s).pathname;
    } catch {
        // scp-style: DC serves ssh on its own port, so no scp form names the repo.
        return null;
    }
    const seg = path.replace(/^\/+/, '').replace(/\/+$/, '').split('/');
    if (seg.length === 3 && seg[0] === 'scm') {
        const repo = seg[2]!.replace(/\.git$/i, '');
        return okSegment(seg[1]) && okSegment(repo) ? { key: apiKey(seg[1], false), repo, scm: true } : null;
    }
    const browse = seg.length === 4 || (seg.length === 5 && seg[4] === 'browse');
    if (browse && (seg[0] === 'projects' || seg[0] === 'users') && seg[2] === 'repos' && okSegment(seg[1]) && okSegment(seg[3])) {
        return { key: apiKey(seg[1], seg[0] === 'users'), repo: seg[3], scm: false };
    }
    return null;
}

const slugOf = (r: DcRepo) => `${r.key}/${r.repo}`.toLowerCase();

// The host group excludes `@`, so userinfo can't smuggle one in.
const PR_RE = /^https?:\/\/([^/@?#\s]+)\/(projects|users)\/([^/?#\s]+)\/repos\/([^/?#\s]+)\/pull-requests\/(\d+)(?:[/?#].*)?$/;

function parsePrUrl(url: string): PrRef | null {
    const m = PR_RE.exec(url.trim());
    // The five groups are not optional, so a match fills every one.
    if (!m || m[1]!.toLowerCase() !== bitbucketDcHost() || !okSegment(m[3]) || !okSegment(m[4])) return null;
    const repo: DcRepo = { key: apiKey(m[3], m[2] === 'users'), repo: m[4], scm: false };
    return { slug: slugOf(repo), path: `${repo.key}/${repo.repo}`, number: m[5]! };
}

/** `/rest/api/1.0/projects/{key}/repos/{slug}` with each part encoded. */
const repoApi = (key: string, repo: string) => `/rest/api/1.0/projects/${encodeURIComponent(key)}/repos/${encodeURIComponent(repo)}`;

export interface DcPr {
    id?: unknown;
    version?: unknown;
    state?: unknown;
    fromRef?: { latestCommit?: unknown };
    reviewers?: { user?: { name?: unknown } }[];
    links?: { self?: { href?: unknown }[] };
}

const PR_STATES: Record<string, ExternalPrState> = { OPEN: 'open', MERGED: 'merged', DECLINED: 'closed' };

/**
 * Pure: Decision 6, and CI only while open. `statuses` null = that read failed.
 * Null for a state Data Center does not document: a malformed payload is a failed lookup, never CI to act on.
 */
export function bitbucketDcPrRead(pr: DcPr, statuses: BbStatus[] | null): PrRead | null {
    const state = typeof pr.state === 'string' && Object.hasOwn(PR_STATES, pr.state) ? PR_STATES[pr.state] : undefined;
    if (!state) return null;
    const sha = pr.fromRef?.latestCommit;
    const headSha = typeof sha === 'string' ? sha : null;
    return { state, headSha, ci: state === 'open' && statuses ? bitbucketCi(statuses) : null };
}

const selfHref = (pr: DcPr | undefined) => {
    const href = Array.isArray(pr?.links?.self) ? pr.links.self[0]?.href : undefined;
    return typeof href === 'string' ? href : null;
};

const failed = (error: string) => ({ opened: false, url: null, alreadyExists: false, error });

export const bitbucketDc: GitProvider = {
    id: 'bitbucket_dc',
    label: GIT_PROVIDER_LABELS.bitbucket_dc,
    claims: (host) => ownerOf(host) === 'bitbucket_dc',
    assertRepoUrl(url) {
        let u: URL | null = null;
        try {
            u = new URL(url);
        } catch {
            u = null;
        }
        // Only the /scm/ form: the repo URL is what the server clones, and git cannot clone a browse page.
        if (u?.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !parseRepo(url)?.scm) {
            throw new ApiError('validation_error', `Use an https:// repository URL: https://${bitbucketDcHost()}/scm/<project>/<repo>.git`, 400);
        }
    },
    repoSlug: (gitUrl) => {
        const r = parseRepo(gitUrl);
        return r ? slugOf(r) : null;
    },
    pr: {
        noun: 'pull request',
        urlShape: () => `https://${bitbucketDcHost()}/projects/<KEY>/repos/<repo>/pull-requests/<number>`,
        parseUrl: parsePrUrl,
        // Decision 8: no CLI and no token here, so no title at link time.
        title: async () => null,
        async read(url, token) {
            const ref = parsePrUrl(url);
            if (!ref) return null;
            const base = bitbucketDcApiBase();
            const [key, repo] = ref.path.split('/') as [string, string];
            const pr = await bbRequest<DcPr>(base, 'GET', `${repoApi(key, repo)}/pull-requests/${ref.number}`, token);
            if (!pr.ok) return null;
            const read = bitbucketDcPrRead(pr.body, null);
            // Build statuses are only asked of an open PR, and only on a full SHA.
            if (read?.state !== 'open' || !read.headSha || !/^[0-9a-f]{40}$/.test(read.headSha)) return read;
            const path = `/rest/build-status/1.0/commits/${read.headSha}?limit=100`;
            const values = await bbAllValues(base, path, token, (b) =>
                b.isLastPage !== false ? null : typeof b.nextPageStart === 'number' && `${path}&start=${b.nextPageStart}`,
            );
            return bitbucketDcPrRead(pr.body, values);
        },
        // No CLI: a runner never reads a Bitbucket PR.
        readViaRunner: async () => null,
        async open(input) {
            const r = parseRepo(input.gitUrl);
            if (!r) return failed(`${input.gitUrl} is not a repository on ${bitbucketDcHost()}`);
            const base = bitbucketDcApiBase();
            const api = repoApi(r.key, r.repo);
            const { branch, title, body } = input;
            const ref = (name: string) => ({ id: `refs/heads/${name}`, repository: { slug: r.repo, project: { key: r.key } } });
            return bbOpen(input, bitbucketDc, {
                async findOpen(token) {
                    const at = encodeURIComponent(`refs/heads/${branch}`);
                    const res = await bbRequest<{ values?: unknown }>(base, 'GET', `${api}/pull-requests?state=OPEN&direction=OUTGOING&at=${at}&limit=25`, token);
                    const pr = (res.ok && Array.isArray(res.body.values) ? res.body.values[0] : undefined) as DcPr | undefined;
                    const url = selfHref(pr);
                    if (typeof pr?.id !== 'number' || !url) return null;
                    const prApi = `${api}/pull-requests/${pr.id}`;
                    // The PUT replaces the reviewer list when it is omitted, which also drops approvals: send them back.
                    const reviewers = (Array.isArray(pr.reviewers) ? pr.reviewers : []).flatMap((r) => (typeof r.user?.name === 'string' ? [{ user: { name: r.user.name } }] : []));
                    return {
                        url,
                        // `version` guards against a concurrent edit: a stale one is refused (409) and the description goes in as a comment.
                        update: async (t) => (await bbRequest(base, 'PUT', prApi, t, { version: pr.version, title, description: body, reviewers })).ok,
                        comment: async (t) => {
                            // Best-effort: the PR exists either way.
                            await bbRequest(base, 'POST', `${prApi}/comments`, t, { text: body });
                        },
                    };
                },
                async create(token) {
                    const res = await bbRequest<DcPr>(base, 'POST', `${api}/pull-requests`, token, { title, description: body, fromRef: ref(branch), toRef: ref(input.base) });
                    if (!res.ok) return res;
                    const url = selfHref(res.body);
                    return url ? { ok: true, status: res.status, body: { url } } : { ok: false, status: res.status, message: 'no pull request link in the response' };
                },
            });
        },
        // Never sent: opensOnServer is always true for a host with no CLI.
        runnerWire: {},
        cli: null,
        serverOpensWithCredential: true,
    },    async listRepos(_cred, token, q) {
        const base = bitbucketDcApiBase();
        const path = `/rest/api/1.0/repos?limit=100${q ? `&name=${encodeURIComponent(q)}` : ''}`;
        let at: string | null = path;
        const out = [];
        for (let page = 0; at && page < REPO_LIST_CAP / 100; page++) {
            const r: BbResult<BbPage> = await bbRequest<BbPage>(base, 'GET', at, token);
            if (!r.ok) return null;
            out.push(...listings(r.body.values, dcListing));
            at = r.body.isLastPage === false && typeof r.body.nextPageStart === 'number' ? `${path}&start=${r.body.nextPageStart}` : null;
        }
        return out.slice(0, REPO_LIST_CAP);
    },
};

interface DcListedRepo {
    slug?: unknown;
    project?: { key?: unknown };
    public?: unknown;
    links?: { clone?: { name?: unknown; href?: unknown }[] };
}

// Data Center's list carries no default branch; the picker falls back to main.
const dcListing = (r: DcListedRepo) =>
    repoListing({
        owner: r.project?.key,
        name: r.slug,
        full_name: typeof r.project?.key === 'string' && typeof r.slug === 'string' ? `${r.project.key}/${r.slug}` : null,
        clone_url: Array.isArray(r.links?.clone) ? r.links.clone.find((l) => l?.name === 'http')?.href : null,
        default_branch: null,
        private: r.public !== true,
    });
