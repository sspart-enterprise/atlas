// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { type GhComment, type GhIssue, closeIssue, ghRequest, listComments, listIssues, postComment } from './github-issues-api.js';
import { githubHost, githubRepoSlug } from './github-host.js';
import { ISSUE_POLL_MINUTES, composeImported, createIssueBridge } from './issue-bridge.js';
import type { TrackerBridge } from './tracker-common.js';

// GitHub Issues bridge (Wave 4b, ADR 0039) on the shared issue-bridge engine.
// What is GitHub's own: the REST calls, the issue shape, and trust by
// author_association.

export const GITHUB_POLL_MINUTES = ISSUE_POLL_MINUTES;
const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const trusted = (association: string) => TRUSTED.includes(association);

/** The Task description for an issue. Every piece of GitHub text is quoted. */
export function composeIssueDescription(issue: GhIssue, comments: GhComment[], repo: string, repoName: string): string {
    return composeImported({
        host: 'GitHub',
        ref: `${repo}#${issue.number}`,
        url: issue.html_url,
        repoName,
        author: issue.user?.login ?? null,
        labels: issue.labels.map((l) => l.name),
        body: issue.body,
        comments: comments.filter((c) => trusted(c.author_association)).map((c) => ({ author: c.user?.login ?? null, created_at: c.created_at, body: c.body })),
    });
}

export const githubIssuesSync = createIssueBridge<GhIssue>({
    host: 'GitHub',
    prNoun: 'Pull request',
    kind: 'github',
    keys: { repo: 'github_repo', n: 'number' },
    slug: githubRepoSlug,
    probe: async (token, slug) => {
        await ghRequest(token, 'GET', `/repos/${slug}/issues?per_page=1`);
    },
    probeRefused: (slug) => `GitHub refused ${slug} with this repo's credential. It needs read and write access to Issues.`,
    list: listIssues,
    reader: (token, slug, { repoName }) => ({
        view: async (issue) =>
            issue.pull_request
                ? null
                : {
                      n: issue.number,
                      title: issue.title,
                      url: issue.html_url,
                      state: issue.state,
                      labels: issue.labels.map((l) => l.name),
                      trusted: () => Promise.resolve(trusted(issue.author_association)),
                  },
        // Comments the bridge did not post itself. Fetched only when the issue has any.
        async describe(issue, posted) {
            const mine = new Set(posted.map(String));
            const comments = issue.comments <= 0 ? [] : (await listComments(token, slug, issue.number)).filter((x) => !mine.has(String(x.id)));
            return composeIssueDescription(issue, comments, slug, repoName);
        },
    }),
    post: postComment,
    close: closeIssue,
    ownPrPrefix: (slug) => `https://${githubHost()}/${slug}/pull/`,
}) satisfies TrackerBridge & Record<string, unknown>;
