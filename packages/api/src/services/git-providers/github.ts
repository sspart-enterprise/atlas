// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { GIT_PROVIDER_LABELS } from '@atlas/shared';
import { assertGithubUrl, githubHost, githubRepoSlug, parseGithubPrUrl } from '../github-host.js';
import { openPullRequest } from '../worktree-orchestrator.js';
import { ownerOf } from './provider-id.js';
import type { GitProvider } from './index.js';
import { listings, REPO_LIST_CAP, REPO_LIST_PAGES, repoListing } from './repo-list.js';

interface GhRepo {
    name?: unknown;
    full_name?: unknown;
    owner?: { login?: unknown };
    clone_url?: unknown;
    default_branch?: unknown;
    private?: unknown;
}

const ghListing = (r: GhRepo) =>
    repoListing({ owner: r.owner?.login, name: r.name, full_name: r.full_name, clone_url: r.clone_url, default_branch: r.default_branch, private: r.private });

// GitHub's functions stay where they were; this record only routes to them.
// The PR fetchers are imported dynamically: external-links imports this
// directory, and tests mock `fetchGithubPrTitle` on the external-links module.
const links = () => import('../external-links.js');

export const github: GitProvider = {
    id: 'github',
    label: GIT_PROVIDER_LABELS.github,
    claims: (host) => ownerOf(host) === 'github',
    assertRepoUrl: assertGithubUrl,
    repoSlug: githubRepoSlug,
    pr: {
        noun: 'pull request',
        urlShape: () => `https://${githubHost()}/<owner>/<repo>/pull/<number>`,
        parseUrl(url) {
            const pr = parseGithubPrUrl(url);
            if (!pr) return null;
            const path = `${pr.owner}/${pr.repo}`;
            return { slug: path.toLowerCase(), path, number: pr.number };
        },
        title: async (url) => (await links()).fetchGithubPrTitle(url),
        async read(url, token) {
            const { fetchGithubPr, fetchGithubCi } = await links();
            const rest = await fetchGithubPr(url, token);
            // CI only matters while the PR is open: a merged or closed PR's last
            // CI reading stays as it was.
            return rest && { ...rest, ci: rest.state === 'open' && rest.headSha ? await fetchGithubCi(url, rest.headSha, token) : null };
        },
        readViaRunner: async (runnerId, url, identity) => (await links()).fetchGithubPrViaRunner(runnerId, url, identity),
        open: (opts) => openPullRequest(opts),
        runnerWire: {},
        cli: 'gh',
        serverOpensWithCredential: false,
    },
    // GitHub has no name filter on either list, so `q` filters each page here.
    async listRepos(cred, token, q) {
        const { githubPage } = await links();
        const app = cred.kind === 'github_app';
        let next: string | null = app
            ? '/installation/repositories?per_page=100'
            : '/user/repos?per_page=100&sort=full_name&affiliation=owner,collaborator,organization_member';
        const out = [];
        for (let page = 0; next && page < REPO_LIST_PAGES && out.length < REPO_LIST_CAP; page++) {
            const r: Awaited<ReturnType<typeof githubPage>> = await githubPage(next, token);
            if (!r) return null;
            out.push(...listings(app ? (r.body as { repositories?: unknown } | null)?.repositories : r.body, ghListing, q));
            next = r.next;
        }
        return out.slice(0, REPO_LIST_CAP);
    },
};
