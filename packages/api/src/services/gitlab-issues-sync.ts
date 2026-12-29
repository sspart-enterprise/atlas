// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { ApiError } from '../utils/errors.js';
import { gitlabHost } from './git-providers/gitlab.js';
import { providerFor } from './git-providers/index.js';
import { type GlIssue, accessLevel, closeIssue, listIssues, listNotes, postNote, probeIssues } from './gitlab-issues-api.js';
import { composeImported, createIssueBridge } from './issue-bridge.js';
import type { TrackerBridge } from './tracker-common.js';

// GitLab Issues bridge (Wave 6a, ADR 0042) on the shared issue-bridge engine:
// GitHub's rules with GitLab's REST calls. Trust is the author's role on the
// project: Reporter (20) is the lowest role that can label an issue, so the
// label is the approval.

const REPORTER = 20;

// GitLab reads `labels=None` / `labels=Any` as "no label" / "any label", and
// splits the list on commas: either would let an unlabelled issue through.
function checkLabels(labels: string[]): void {
    if (labels.some((l) => /^(none|any)$/i.test(l) || l.includes(','))) {
        throw new ApiError('validation_error', 'A GitLab label cannot be None or Any, or contain a comma', 400);
    }
}

export const gitlabIssuesSync = createIssueBridge<GlIssue>({
    host: 'GitLab',
    prNoun: 'Merge request',
    kind: 'gitlab',
    keys: { repo: 'gitlab_project', n: 'iid' },
    // F20: the GitLab tracker reads GitLab repos only, whatever slug another provider would give.
    slug: (gitUrl) => {
        const p = providerFor(gitUrl ?? '');
        return p.id === 'gitlab' ? p.repoSlug(gitUrl ?? '') : null;
    },
    checkLabels,
    probe: probeIssues,
    probeRefused: (slug) => `GitLab refused ${slug} with this repo's credential. It needs the api scope and the Reporter role or higher.`,
    list: listIssues,
    reader(token, slug, { repoName, labels }) {
        // One lookup per author per pass.
        const levels = new Map<number, Promise<number>>();
        const isTrusted = async (author: { id: number } | null) => {
            if (!author) return false;
            if (!levels.has(author.id)) levels.set(author.id, accessLevel(token, slug, author.id));
            return ((await levels.get(author.id)) ?? 0) >= REPORTER;
        };
        return {
            async view(issue) {
                // The list was asked for these labels; checked again so a filter GitLab read loosely never imports.
                const carried = new Set(issue.labels.map((l) => l.toLowerCase()));
                if (!labels.every((l) => carried.has(l.toLowerCase()))) return null;
                return {
                    n: issue.iid,
                    title: issue.title,
                    url: issue.web_url,
                    state: issue.state === 'opened' ? 'open' : 'closed',
                    labels: issue.labels,
                    trusted: () => isTrusted(issue.author),
                };
            },
            async describe(issue, posted) {
                const mine = new Set(posted.map(String));
                const notes = issue.user_notes_count <= 0 ? [] : await listNotes(token, slug, issue.iid);
                const shown = [];
                for (const n of notes) {
                    if (n.system || mine.has(String(n.id)) || !(await isTrusted(n.author))) continue;
                    shown.push({ author: n.author?.username ?? null, created_at: n.created_at, body: n.body });
                }
                return composeImported({
                    host: 'GitLab',
                    ref: `${slug}#${issue.iid}`,
                    url: issue.web_url,
                    repoName,
                    author: issue.author?.username ?? null,
                    labels: issue.labels,
                    body: issue.description,
                    comments: shown,
                });
            },
        };
    },
    post: postNote,
    close: closeIssue,
    ownPrPrefix: (slug) => `https://${gitlabHost()}/${slug}/-/merge_requests/`,
}) satisfies TrackerBridge & Record<string, unknown>;
