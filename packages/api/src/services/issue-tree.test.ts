// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterAll, vi } from 'vitest';
import { sql } from 'kysely';

vi.mock('../routes/events.js', () => ({ broadcastSSE: vi.fn() }));

import { buildIssueTree } from './issue-tree.js';
import { DONE_LIST_CAP } from './tasks.js';
import { testDb, truncateAll, closeTestDb } from '../../tests/_pg-db.js';
import { seedFullTree, insertProject, insertAgent, insertItem } from '../../tests/_items.js';

beforeEach(async () => {
    await truncateAll();
});

afterAll(async () => {
    await closeTestDb();
});

describe('buildIssueTree', () => {
    it('returns empty tree with no data', async () => {
        const r = await buildIssueTree();
        expect(r.tree).toEqual([]);
        expect(r.projects).toEqual([]);
        // ADR 0031: agents are no longer part of the tree response.
        expect(r).not.toHaveProperty('agents');
    });

    it('builds tasks as roots with their sub-tasks as children', async () => {
        await seedFullTree();
        const r = await buildIssueTree();
        expect(r.projects).toHaveLength(1);
        expect(r.tasks.map((t) => t.id)).toEqual(['ATL-1']);
        expect(r.tree).toHaveLength(1);
        const task = r.tree[0]!;
        expect(task).toMatchObject({ id: 'ATL-1', kind: 'task', task_id: null, task_title: null, project_name: 'Project p1' });
        expect(task.children.map((c) => c.id).sort()).toEqual(['ATL-2', 'ATL-3']);
        expect(task.children[0]).toMatchObject({ kind: 'sub_task', task_id: 'ATL-1', task_title: 'Task One', children: [] });
    });

    it('scopes to one project when projectId provided', async () => {
        await seedFullTree();
        await insertProject('p2', 'BBB');
        await insertItem({ id: 'BBB-1', type: 'task', project_id: 'p2', title: 'Other task' });

        const all = await buildIssueTree();
        expect(all.tree.map((n) => n.id).sort()).toEqual(['ATL-1', 'BBB-1']);
        const p1Only = await buildIssueTree({ projectId: 'p1' });
        expect(p1Only.tree.map((n) => n.id)).toEqual(['ATL-1']);
        expect(p1Only.tasks.map((t) => t.id)).toEqual(['ATL-1']);
        expect(all.projects.map((p) => p.id).sort()).toEqual(['p1', 'p2']);
        expect(p1Only.projects.map((p) => p.id)).toEqual(['p1']);
    });

    // A sub-task whose task is archived drops out of the tree with it.
    it('leaves out old done Tasks and their sub-tasks', async () => {
        await insertProject('p1', 'ATL');
        await insertAgent();
        // Plant an old `done` task (older than 7 days) with a live sub-task.
        await sql`
            ALTER TABLE items DISABLE TRIGGER items_set_updated_at;
            INSERT INTO items (id, type, project_id, title, status, priority, updated_at, created_at)
            VALUES ('old-done', 'task', 'p1', 'old done', 'done', 'normal', '2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z');
            INSERT INTO items (id, type, project_id, parent_id, title, status, priority)
            VALUES ('old-sub', 'sub_task', 'p1', 'old-done', 'live sub', 'draft', 'normal');
            ALTER TABLE items ENABLE TRIGGER items_set_updated_at;
        `.execute(testDb);
        const filtered = await buildIssueTree();
        expect(filtered.tree).toEqual([]);
        expect(filtered.tasks).toEqual([]);
    });

    it('caps done Tasks to the most recently done, with their sub-tasks, inside the project and visibility scope', async () => {
        expect(DONE_LIST_CAP).toBe(500);
        await insertProject('p1', 'ATL');
        await insertProject('p2', 'BBB');
        await insertAgent();
        // d0..d2 in p1 and d3 in p2 done 4..1 hours ago (d3 most recent); each has a sub-task.
        await sql`
            ALTER TABLE items DISABLE TRIGGER items_set_updated_at;
            INSERT INTO items (id, type, project_id, title, status, priority, updated_at, created_at) VALUES
                ('open', 'task', 'p1', 'open', 'draft', 'normal', NOW() - INTERVAL '30 days', NOW() - INTERVAL '30 days'),
                ('d0', 'task', 'p1', 'd0', 'done', 'normal', NOW() - INTERVAL '4 hours', NOW()),
                ('d1', 'task', 'p1', 'd1', 'done', 'normal', NOW() - INTERVAL '3 hours', NOW()),
                ('d2', 'task', 'p1', 'd2', 'done', 'normal', NOW() - INTERVAL '2 hours', NOW()),
                ('d3', 'task', 'p2', 'd3', 'done', 'normal', NOW() - INTERVAL '1 hour', NOW());
            INSERT INTO items (id, type, project_id, parent_id, title, status, priority) VALUES
                ('s-open', 'sub_task', 'p1', 'open', 's', 'done', 'normal'),
                ('s0', 'sub_task', 'p1', 'd0', 's', 'done', 'normal'),
                ('s2', 'sub_task', 'p1', 'd2', 's', 'draft', 'normal'),
                ('s3', 'sub_task', 'p2', 'd3', 's', 'done', 'normal');
            ALTER TABLE items ENABLE TRIGGER items_set_updated_at;
        `.execute(testDb);
        const tree = async (o: Parameters<typeof buildIssueTree>[0]) => {
            const r = await buildIssueTree(o);
            expect(r.tasks.map((t) => t.id).sort()).toEqual(r.tree.map((n) => n.id).sort());
            return Object.fromEntries(r.tree.map((n) => [n.id, n.children.map((c) => c.id)]));
        };

        expect(await tree({})).toEqual({ open: ['s-open'], d0: ['s0'], d1: [], d2: ['s2'], d3: ['s3'] });
        expect(await tree({ doneCap: 2 })).toEqual({ open: ['s-open'], d2: ['s2'], d3: ['s3'] });
        expect(await tree({ projectId: 'p1', doneCap: 2 })).toEqual({ open: ['s-open'], d1: [], d2: ['s2'] });
        expect(await tree({ visible: ['p1'], doneCap: 1 })).toEqual({ open: ['s-open'], d2: ['s2'] });
    });

    it('top level sorted by updated_at desc', async () => {
        await insertProject('p1', 'ATL');
        await insertAgent();
        // Use raw SQL with the trigger disabled to plant deterministic
        // updated_at values for the sort assertion.
        await sql`
            ALTER TABLE items DISABLE TRIGGER items_set_updated_at;
            INSERT INTO items (id, type, project_id, title, status, priority, updated_at, created_at)
            VALUES
                ('t-old', 'task', 'p1', 'old', 'draft', 'normal', '2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z'),
                ('t-new', 'task', 'p1', 'new', 'draft', 'normal', '2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z');
            ALTER TABLE items ENABLE TRIGGER items_set_updated_at;
        `.execute(testDb);
        const r = await buildIssueTree();
        expect(r.tree[0]!.id).toBe('t-new');
        expect(r.tree[1]!.id).toBe('t-old');
    });
});
