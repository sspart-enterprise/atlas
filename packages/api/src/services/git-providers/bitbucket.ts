// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { GIT_PROVIDER_LABELS, type ExternalPrState } from '@atlas/shared';
import { ApiError } from '../../utils/errors.js';
import { bbAllValues, bbOpen, bbRequest, bitbucketCi, type BbPage, type BbResult, type BbStatus } from './bitbucket-common.js';
import { listings, REPO_LIST_CAP, repoListing } from './repo-list.js';
import { testApiBase } from './host-env.js';
import type { GitProvider, PrRead, PrRef } from './index.js';
import { BITBUCKET_CLOUD_HOST, ownerOf, urlHost } from './provider-id.js';

// Bitbucket Cloud (bitbucket.org) over REST 2.0 with a repository, project or
// workspace access token (Bearer). There is no Bitbucket CLI: the server opens
// and reads every PR. A token is only ever sent to bitbucketApiBase(): every
// path below is built from a workspace/repo pair, never from a user's host.

export function bitbucketApiBase(): string {
    return testApiBase('ATLAS_BITBUCKET_API_BASE', 'http://127.0.0.1:6095') ?? 'https://api.bitbucket.org/2.0';
}

const okSegment = (s: string | undefined): s is string => !!s && !/[\s?#]/.test(s) && s !== '.' && s !== '..';
const SCP_PATH_RE = /^[^@\s/]+@[^:/\s]+:(.*)$/;

/** Case-preserving `<workspace>/<repo>` of a repo URL on bitbucket.org (exactly two segments); null otherwise. */
function repoPath(gitUrl: string | null): string | null {
    const s = (gitUrl ?? '').trim();
    if (urlHost(s) !== BITBUCKET_CLOUD_HOST) return null;
    // urlHost found a host, so this is either scp-style or a URL that parses.
    const raw = SCP_PATH_RE.exec(s)?.[1] ?? new URL(s).pathname;
    const segments = raw.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '').split('/');
    return segments.length === 2 && segments.every(okSegment) ? segments.join('/') : null;
}

// The host group excludes `@`, so userinfo can't smuggle one in.
const PR_RE = /^https?:\/\/([^/@?#\s]+)\/([^/?#\s]+)\/([^/?#\s]+)\/pull-requests\/(\d+)(?:[/?#].*)?$/;

function parsePrUrl(url: string): PrRef | null {
    const m = PR_RE.exec(url.trim());
    // The four groups are not optional, so a match fills every one.
    if (!m || m[1]!.toLowerCase() !== BITBUCKET_CLOUD_HOST || !okSegment(m[2]) || !okSegment(m[3])) return null;
    const path = `${m[2]}/${m[3]}`;
    return { slug: path.toLowerCase(), path, number: m[4]! };
}

/** `/repositories/{ws}/{slug}` with each part encoded. */
const repoApi = (path: string) => `/repositories/${path.split('/').map(encodeURIComponent).join('/')}`;

export interface BbPr {
    state?: unknown;
    source?: { commit?: { hash?: unknown } };
    links?: { html?: { href?: unknown } };
}

const PR_STATES: Record<string, ExternalPrState> = { OPEN: 'open', MERGED: 'merged', DECLINED: 'closed', SUPERSEDED: 'closed' };

/**
 * Pure: Decision 6, and CI only while open. `statuses` null = that read failed.
 * Null for a state Bitbucket does not document: a malformed payload is a failed lookup, never CI to act on.
 */
export function bitbucketPrRead(pr: BbPr, statuses: BbStatus[] | null): PrRead | null {
    const state = typeof pr.state === 'string' && Object.hasOwn(PR_STATES, pr.state) ? PR_STATES[pr.state] : undefined;
    if (!state) return null;
    const hash = pr.source?.commit?.hash;
    const headSha = typeof hash === 'string' ? hash : null;
    return { state, headSha, ci: state === 'open' && statuses ? bitbucketCi(statuses) : null };
}

const failed = (error: string) => ({ opened: false, url: null, alreadyExists: false, error });

export const bitbucket: GitProvider = {
    id: 'bitbucket',
    label: GIT_PROVIDER_LABELS.bitbucket,
    claims: (host) => ownerOf(host) === 'bitbucket',
    assertRepoUrl(url) {
        let u: URL | null = null;
        try {
            u = new URL(url);
        } catch {
            u = null;
        }
        // The path is repoPath's, so a URL accepted here has the slug repoSlug gives it.
        if (u?.protocol !== 'https:' || u.username || u.password || !repoPath(url)) {
            throw new ApiError('validation_error', `Use an https:// repository URL: https://${BITBUCKET_CLOUD_HOST}/<workspace>/<repo>`, 400);
        }
    },
    repoSlug: (gitUrl) => repoPath(gitUrl)?.toLowerCase() ?? null,
    pr: {
        noun: 'pull request',
        urlShape: () => `https://${BITBUCKET_CLOUD_HOST}/<workspace>/<repo>/pull-requests/<number>`,
        parseUrl: parsePrUrl,
        // Decision 8: no CLI and no token here, so no title at link time.
        title: async () => null,
        async read(url, token) {
            const ref = parsePrUrl(url);
            if (!ref) return null;
            const base = bitbucketApiBase();
            const repo = repoApi(ref.path);
            const pr = await bbRequest<BbPr>(base, 'GET', `${repo}/pullrequests/${ref.number}`, token);
            if (!pr.ok) return null;
            const read = bitbucketPrRead(pr.body, null);
            // Build statuses are only asked of an open PR.
            if (read?.state !== 'open' || !read.headSha) return read;
            // The PR carries a 12-character hash; statuses are read, and CI is
            // handled, on the full SHA (commit/{hash} resolves the short form).
            const commit = await bbRequest<{ hash?: unknown }>(base, 'GET', `${repo}/commit/${encodeURIComponent(read.headSha)}`, token);
            const sha = commit.ok ? commit.body.hash : undefined;
            // Only this commit's full SHA: anything else is a failed lookup, never CI to act on.
            if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha) || !sha.startsWith(read.headSha)) return read;
            // A next URL off bitbucketApiBase() is refused: the token must never go elsewhere.
            const values = await bbAllValues(base, `${repo}/commit/${encodeURIComponent(sha)}/statuses?pagelen=100`, token, (b) =>
                typeof b.next !== 'string' ? null : b.next.startsWith(`${base}/`) && b.next.slice(base.length),
            );
            return bitbucketPrRead({ ...pr.body, source: { commit: { hash: sha } } }, values);
        },
        // No CLI: a runner never reads a Bitbucket PR.
        readViaRunner: async () => null,
        async open(input) {
            const path = repoPath(input.gitUrl);
            if (!path) return failed(`${input.gitUrl} is not a repository on ${BITBUCKET_CLOUD_HOST}`);
            const base = bitbucketApiBase();
            const repo = repoApi(path);
            const { branch, title, body } = input;
            return bbOpen(input, bitbucket, {
                async findOpen(token) {
                    // git allows `"` and `\` in a branch name; inside a BBQL string both must be backslash-escaped.
                    const q = encodeURIComponent(`source.branch.name="${branch.replace(/["\\]/g, '\\$&')}"`);
                    const r = await bbRequest<{ values?: unknown }>(base, 'GET', `${repo}/pullrequests?state=OPEN&q=${q}`, token);
                    const pr = (r.ok && Array.isArray(r.body.values) ? r.body.values[0] : undefined) as (BbPr & { id?: unknown }) | undefined;
                    const url = pr?.links?.html?.href;
                    if (typeof pr?.id !== 'number' || typeof url !== 'string') return null;
                    const prApi = `${repo}/pullrequests/${pr.id}`;
                    return {
                        url,
                        update: async (t) => {
                            // The PUT replaces the reviewer list, and the list response above omits it:
                            // read the full PR and send its reviewers back. Unreadable → leave them out, as before.
                            const full = await bbRequest<{ reviewers?: unknown }>(base, 'GET', prApi, t);
                            const reviewers =
                                full.ok && Array.isArray(full.body.reviewers)
                                    ? (full.body.reviewers as { uuid?: unknown }[]).flatMap((v) => (typeof v.uuid === 'string' ? [{ uuid: v.uuid }] : []))
                                    : undefined;
                            return (await bbRequest(base, 'PUT', prApi, t, { title, description: body, ...(reviewers ? { reviewers } : {}) })).ok;
                        },
                        comment: async (t) => {
                            // Best-effort: the PR exists either way.
                            await bbRequest(base, 'POST', `${prApi}/comments`, t, { content: { raw: body } });
                        },
                    };
                },
                async create(token) {
                    const r = await bbRequest<BbPr>(base, 'POST', `${repo}/pullrequests`, token, {
                        title,
                        description: body,
                        source: { branch: { name: branch } },
                        destination: { branch: { name: input.base } },
                        close_source_branch: false,
                    });
                    if (!r.ok) return r;
                    const url = r.body.links?.html?.href;
                    return typeof url === 'string' ? { ok: true, status: r.status, body: { url } } : { ok: false, status: r.status, message: 'no pull request link in the response' };
                },
            });
        },
        // Never sent: opensOnServer is always true for a host with no CLI.
        runnerWire: {},
        cli: null,
        serverOpensWithCredential: true,
    },    async listRepos(_cred, token, q) {
        const base = bitbucketApiBase();
        // Bitbucket's query language quotes the term; a quote or backslash in it would end the string.
        const filter = q ? `&q=${encodeURIComponent(`full_name ~ "${q.replace(/["\\]/g, '')}"`)}` : '';
        let at: string | null = `/repositories?role=member&pagelen=100&sort=full_name${filter}`;
        const out = [];
        for (let page = 0; at && page < REPO_LIST_CAP / 100; page++) {
            const r: BbResult<BbPage> = await bbRequest<BbPage>(base, 'GET', at, token);
            if (!r.ok) return null;
            out.push(...listings(r.body.values, bbListing));
            // A next URL off bitbucketApiBase() is dropped: the token must never go elsewhere.
            at = typeof r.body.next === 'string' && r.body.next.startsWith(`${base}/`) ? r.body.next.slice(base.length) : null;
        }
        return out.slice(0, REPO_LIST_CAP);
    },
};

interface BbRepo {
    slug?: unknown;
    full_name?: unknown;
    workspace?: { slug?: unknown };
    mainbranch?: { name?: unknown } | null;
    is_private?: unknown;
}

// The clone link carries the token owner's name as userinfo, so the URL is built from the full name.
const bbListing = (r: BbRepo) =>
    repoListing({
        owner: r.workspace?.slug,
        name: r.slug,
        full_name: r.full_name,
        clone_url: typeof r.full_name === 'string' ? `https://${BITBUCKET_CLOUD_HOST}/${r.full_name}.git` : null,
        default_branch: r.mainbranch?.name,
        private: r.is_private,
    });
