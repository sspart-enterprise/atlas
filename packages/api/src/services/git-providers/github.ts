import { GIT_PROVIDER_LABELS } from '@atlas/shared';
import { assertGithubUrl, githubHost, githubRepoSlug, parseGithubPrUrl } from '../github-host.js';
import { openPullRequest } from '../worktree-orchestrator.js';
import { ownerOf } from './provider-id.js';
import type { GitProvider } from './index.js';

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
        readViaRunner: async (runnerId, url) => (await links()).fetchGithubPrViaRunner(runnerId, url),
        open: ({ gitUrl: _gitUrl, ...opts }) => openPullRequest(opts),
        runnerWire: {},
        cli: 'gh',
        serverOpensWithCredential: false,
    },
};
