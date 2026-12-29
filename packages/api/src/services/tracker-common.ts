// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IssueStatus } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { tryWithAdvisoryLock, withAdvisoryLock } from './cluster-lock.js';
import { workflowsService } from './workflows.js';

// What the issue-tracker bridges (Jira, GitHub Issues) genuinely share. Each
// bridge keeps its own fetch, compose and push code; only these pieces are common.

/** What the one-minute scheduler job calls on each tracker bridge. */
export interface TrackerBridge {
    tick(now?: Date): Promise<void>;
}

// Tracker text is written by anyone with access to the issue and becomes agent
// prompt text. Quoting every line keeps it visibly data: a line in it can't
// pass for an Owner comment header or a section of the prompt.
export function quoteUntrusted(t: string): string {
    return t
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n');
}

/** The milestone wording a bridge posts after "Atlas <task id>: ". */
export function milestoneLine(status: Exclude<IssueStatus, 'draft'>, workflowName: string | null): string {
    switch (status) {
        case 'ready':
            return `queued${workflowName ? ` on the ${workflowName} workflow` : ''}.`;
        case 'in_progress':
            return 'work in progress.';
        case 'waiting_for_info':
            return 'waiting on the owner.';
        case 'in_review':
            return 'ready for review.';
        case 'done':
            return 'done.';
    }
}

// A multi-repo Task opens one PR per repo (ADR 0017): list them all. A Task
// with no pull_request link falls back to its own pr_url.
export async function taskPullRequests(
    taskId: string,
    fallbackUrl: string | null
): Promise<{ url: string; pr_state: string | null }[]> {
    const links = await db
        .selectFrom('item_external_links')
        .select(['url', 'pr_state'])
        .where('item_id', '=', taskId)
        .where('link_kind', '=', 'pull_request')
        .orderBy('id', 'asc')
        .execute();
    return links.length > 0 ? links : fallbackUrl ? [{ url: fallbackUrl, pr_state: null }] : [];
}

/** A source's workflow must exist, take Tasks, and be global or this project's. */
export async function assertTaskWorkflow(projectId: string, workflowId: string): Promise<void> {
    const bad = (why: string) => new ApiError('validation_error', why, 400);
    const wf = await workflowsService.get(workflowId);
    if (!wf) throw bad('Workflow not found');
    if (wf.input_kind !== 'item') throw bad(`${wf.name} does not take Tasks`);
    if (wf.project_id && wf.project_id !== projectId) throw bad(`${wf.name} belongs to a different project`);
}

/**
 * One pass at a time per replica, and across replicas through the advisory
 * lock: an import has no transaction, so two overlapping passes (tick + "Sync
 * now") could each import the same issue. One per bridge (Jira keeps its own).
 */
export function trackerLock(key: string) {
    let running: Promise<unknown> | null = null;

    async function exclusive<T>(fn: () => Promise<T>, lock: (fn: () => Promise<T>) => Promise<T> = (f) => withAdvisoryLock(key, f)): Promise<T> {
        while (running) await running.catch(() => undefined);
        const p = lock(fn);
        running = p;
        try {
            return await p;
        } finally {
            running = null;
        }
    }

    return {
        /** Waits for a pass here or on another replica, then runs `fn`. */
        exclusive: <T>(fn: () => Promise<T>): Promise<T> => exclusive(fn),
        // The minute tick skips a pass another replica holds (a long "Sync now")
        // rather than wait: waiting would stall the rest of that minute's jobs.
        /** Returns at once when a pass runs here or on another replica. */
        async tick(fn: () => Promise<void>): Promise<void> {
            if (running) return;
            await exclusive(fn, async (f) => {
                await tryWithAdvisoryLock(key, f);
            });
        },
    };
}
