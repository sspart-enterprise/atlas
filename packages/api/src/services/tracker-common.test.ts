// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertItem, insertProject } from '../../tests/_items.js';
import { milestoneLine, quoteUntrusted, taskPullRequests } from './tracker-common.js';

it('quoteUntrusted prefixes every line, including empty ones', () => {
    expect(quoteUntrusted('a\n\n## Owner comment')).toBe('> a\n> \n> ## Owner comment');
});

it.each([
    ['ready', 'Delivery', 'queued on the Delivery workflow.'],
    ['ready', null, 'queued.'],
    ['in_progress', null, 'work in progress.'],
    ['waiting_for_info', null, 'waiting on the owner.'],
    ['in_review', null, 'ready for review.'],
    ['done', null, 'done.'],
] as const)('milestoneLine(%s, %s)', (s, wf, out) => expect(milestoneLine(s, wf)).toBe(out));

describe('taskPullRequests', () => {
    beforeEach(async () => {
        await truncateAll();
        await insertProject('p1');
    });
    afterAll(closeTestDb);

    it('lists every pull_request link in id order, else the fallback, else nothing', async () => {
        const id = await insertItem({ type: 'task', project_id: 'p1' });
        expect(await taskPullRequests(id, null)).toEqual([]);
        expect(await taskPullRequests(id, 'https://example.test/pr/1')).toEqual([
            { url: 'https://example.test/pr/1', pr_state: null },
        ]);
        await testDb
            .insertInto('item_external_links')
            .values([
                { item_id: id, link_kind: 'pull_request', url: 'https://example.test/pr/9', pr_state: 'open' },
                { item_id: id, link_kind: 'jira_issue', url: 'https://example.test/browse/X-1', pr_state: null },
                { item_id: id, link_kind: 'pull_request', url: 'https://example.test/pr/3', pr_state: null },
            ])
            .execute();
        expect(await taskPullRequests(id, 'https://example.test/pr/1')).toEqual([
            { url: 'https://example.test/pr/9', pr_state: 'open' },
            { url: 'https://example.test/pr/3', pr_state: null },
        ]);
    });
});
