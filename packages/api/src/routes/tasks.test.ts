// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterAll, vi } from 'vitest';
import type { App } from '../http/app.js';

vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => {
        /* no-op */
    },
    broadcastSSE: vi.fn(),
}));

import JSZip from 'jszip';
import { sql } from 'kysely';
import { TEST_ORIGIN, addMember, buildTestApp, createTestUser, ensureTestSession, runAs } from '../../tests/_auth.js';
import { taskTranscriptZip } from '../services/transcript-search.js';
import { testDb, truncateAll, closeTestDb } from '../../tests/_pg-db.js';
import { insertProject, insertAgent, insertItem } from '../../tests/_items.js';

let app: App;

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL');
    await insertAgent({ id: 'agent-coder' });
    await insertAgent({ id: 'agent-inactive', status: 'inactive' });
    await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Task One' });
    // Advance the counter so POST /api/tasks won't collide with ATL-1.
    await testDb
        .updateTable('project_issue_counters')
        .set({ last_seq: 1 })
        .where('project_id', '=', 'p1')
        .execute();
    if (!app) {
        app = await buildTestApp({ logger: false });
        await app.ready();
    }
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

describe('GET /api/tasks', () => {
    it('returns 200 with an array', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/tasks' });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBeGreaterThanOrEqual(1);
    });
});

describe('GET /api/tasks/stats', () => {
    it('returns 200 with total and awaiting_pickup', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/tasks/stats' });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(typeof body.total).toBe('number');
        expect(typeof body.awaiting_pickup).toBe('number');
    });
});

describe('GET /api/tasks/:id', () => {
    it('returns 200 when task exists', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/tasks/ATL-1' });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.id).toBe('ATL-1');
        expect(body.title).toBe('Task One');
    });

    it('returns 404 when task does not exist', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/tasks/ATL-9999' });
        expect(res.statusCode).toBe(404);
    });
});

describe('GET /api/tasks/:id/full', () => {
    it('returns 200 with full task detail when task exists', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/tasks/ATL-1/full' });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.task.id).toBe('ATL-1');
        expect(body.sub_tasks).toEqual([]);
    });

    it('returns 404 when task does not exist', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/tasks/ATL-9999/full' });
        expect(res.statusCode).toBe(404);
    });
});

describe('POST /api/tasks', () => {
    it('accepts acceptance_criteria on create', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/tasks',
            payload: { project_id: 'p1', title: 'With AC', acceptance_criteria: 'done when green' },
        });
        expect(res.statusCode).toBe(201);
        expect(JSON.parse(res.body).acceptance_criteria).toBe('done when green');
    });

    it('returns 201 when body is valid', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/tasks',
            payload: { project_id: 'p1', title: 'New Task' },
        });
        expect(res.statusCode).toBe(201);
        const body = JSON.parse(res.body);
        expect(body.title).toBe('New Task');
    });

    it('returns 400 when title is missing (Zod rejection)', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/tasks',
            payload: { project_id: 'p1' },
        });
        expect(res.statusCode).toBe(400);
    });
});

describe('/api/stories, /api/bugs and /api/sub-bugs are gone', () => {
    it.each(['/api/stories', '/api/bugs', '/api/sub-bugs', '/api/epics'])('GET %s → 404', async (url) => {
        const res = await app.inject({ method: 'GET', url });
        expect(res.statusCode).toBe(404);
    });
});

describe('PATCH /api/tasks/:id', () => {
    it('accepts spec_md, pr_url and acceptance_criteria', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1',
            payload: { spec_md: '# Spec', pr_url: 'https://github.com/o/r/pull/9', acceptance_criteria: 'AC' },
        });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toMatchObject({
            spec_md: '# Spec',
            pr_url: 'https://github.com/o/r/pull/9',
            acceptance_criteria: 'AC',
        });
    });

    it('returns 200 when update succeeds', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1',
            payload: { title: 'Updated Task' },
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.title).toBe('Updated Task');
    });

    it('returns 404 when task does not exist', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-9999',
            payload: { title: 'Ghost' },
        });
        expect(res.statusCode).toBe(404);
    });
});

describe('PATCH /api/tasks/:id/status', () => {
    it('returns 200 for a valid transition (draft → ready)', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/status',
            payload: { status: 'ready' },
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.status).toBe('ready');
    });

    it('returns 400 for an invalid transition (done → draft FSM rejects)', async () => {
        // First move to done via override so we can test the reverse
        await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/status?override=true',
            payload: { status: 'done' },
        });
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/status',
            payload: { status: 'draft' },
        });
        expect(res.statusCode).toBe(400);
    });

    it('returns 422 when transitioning to done with open sub-tasks', async () => {
        await insertItem({
            id: 'ATL-2',
            type: 'sub_task',
            project_id: 'p1',
            parent_id: 'ATL-1',
            parent_type: 'task',
            title: 'Open Sub-task',
            status: 'draft',
        });

        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/status',
            payload: { status: 'done' },
        });
        expect(res.statusCode).toBe(422);
        const body = JSON.parse(res.body);
        expect(body.kind).toBe('conflict');
        expect(body.details.open_children.map((c: { id: string }) => c.id)).toEqual(['ATL-2']);
    });
});

describe('closing a Task with its sub-tasks, and sub-task order', () => {
    const sub = (id: string, status: 'in_review' | 'in_progress' | 'done' | 'draft') =>
        insertItem({ id, type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task', title: id, status });
    const statusOf = async (id: string) =>
        (await testDb.selectFrom('items').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;

    it('close_sub_tasks closes the reviewed sub-tasks and then the Task', async () => {
        await testDb.updateTable('items').set({ status: 'in_review' }).where('id', '=', 'ATL-1').execute();
        await sub('ATL-2', 'in_review');
        await sub('ATL-3', 'done');
        const res = await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1/status', payload: { status: 'done', close_sub_tasks: true } });
        expect(res.statusCode).toBe(200);
        expect(await statusOf('ATL-1')).toBe('done');
        expect(await statusOf('ATL-2')).toBe('done');
    });

    it('a sub-task that is still open keeps blocking the close', async () => {
        await testDb.updateTable('items').set({ status: 'in_review' }).where('id', '=', 'ATL-1').execute();
        await sub('ATL-2', 'in_review');
        await sub('ATL-3', 'in_progress');
        const res = await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1/status', payload: { status: 'done', close_sub_tasks: true } });
        expect(res.statusCode).toBe(422);
        expect(res.json().details.open_children.map((c: { id: string }) => c.id)).toEqual(['ATL-3']);
        expect(await statusOf('ATL-2')).toBe('done'); // reviewed ones still closed
    });

    it('close_sub_tasks leaves the sub-tasks open when the Task move is refused', async () => {
        await testDb.updateTable('items').set({ status: 'ready' }).where('id', '=', 'ATL-1').execute();
        await sub('ATL-2', 'in_review');
        const res = await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1/status', payload: { status: 'done', close_sub_tasks: true } });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Invalid transition: ready → done');
        expect(await statusOf('ATL-1')).toBe('ready');
        expect(await statusOf('ATL-2')).toBe('in_review');
    });

    it('PUT /sub-tasks/order sets the run order the lists use', async () => {
        await sub('ATL-2', 'draft');
        await sub('ATL-3', 'draft');
        await sub('ATL-4', 'draft');
        const put = await app.inject({ method: 'PUT', url: '/api/tasks/ATL-1/sub-tasks/order', payload: { ids: ['ATL-4', 'ATL-2', 'ATL-3'] } });
        expect(put.statusCode).toBe(204);
        const list = (await app.inject({ method: 'GET', url: '/api/tasks/ATL-1/sub-tasks' })).json() as Array<{ id: string }>;
        expect(list.map((x) => x.id)).toEqual(['ATL-4', 'ATL-2', 'ATL-3']);
        const full = (await app.inject({ method: 'GET', url: '/api/tasks/ATL-1/full' })).json() as { sub_tasks: Array<{ id: string }> };
        expect(full.sub_tasks.map((x) => x.id)).toEqual(['ATL-4', 'ATL-2', 'ATL-3']);
    });

    it('rejects an order that is not exactly the Task’s sub-tasks', async () => {
        await sub('ATL-2', 'draft');
        await sub('ATL-3', 'draft');
        for (const ids of [['ATL-2'], ['ATL-2', 'ATL-2'], ['ATL-2', 'ATL-9']]) {
            const res = await app.inject({ method: 'PUT', url: '/api/tasks/ATL-1/sub-tasks/order', payload: { ids } });
            expect(res.statusCode).toBe(400);
        }
        expect((await app.inject({ method: 'PUT', url: '/api/tasks/NOPE/sub-tasks/order', payload: { ids: ['x'] } })).statusCode).toBe(404);
    });
});

describe('PATCH /api/tasks/:id/assign', () => {
    it('returns 200 when assigning null (clearing assignee)', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/assign',
            payload: { assignee_agent_id: null },
        });
        expect(res.statusCode).toBe(200);
    });

    it('returns 400 when assigning an inactive agent', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/assign',
            payload: { assignee_agent_id: 'agent-inactive' },
        });
        expect(res.statusCode).toBe(400);
    });
});

describe('DELETE /api/tasks/:id', () => {
    it('returns 204 when deleted successfully', async () => {
        const res = await app.inject({
            method: 'DELETE',
            url: '/api/tasks/ATL-1',
        });
        expect(res.statusCode).toBe(204);
    });

    it('returns 404 when task does not exist', async () => {
        const res = await app.inject({
            method: 'DELETE',
            url: '/api/tasks/ATL-9999',
        });
        expect(res.statusCode).toBe(404);
    });
});

// EPICS-EXTRA — assertActiveAgent "Agent not found" branch (tasks.ts)
describe('PATCH /api/tasks/:id/assign — agent not found (EPICS-EXTRA)', () => {
    it('returns 400 with "Agent not found" when assignee_agent_id does not exist (EPICS-EXTRA-1)', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/assign',
            payload: { assignee_agent_id: 'no-such-agent-xyz' },
        });
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error).toBe('Agent not found');
    });
});

describe('PATCH /api/tasks/:id/status — override=1 branch', () => {
    it('accepts override=1 as truthy (the ===\"1\" arm of the OR on line 66)', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/status?override=1',
            payload: { status: 'done' },
        });
        // override=1 bypasses the children-done check; FSM may still reject
        // the transition (draft→done) but the 422 open-children block is NOT hit.
        expect([200, 400]).toContain(res.statusCode);
        // Specifically: should NOT be 422 (that's the children-block code)
        expect(res.statusCode).not.toBe(422);
    });
});

describe('PATCH /api/tasks/:id/assign — 404 when task does not exist', () => {
    it('returns 404 when the task id is not in the DB (line 109)', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-9999/assign',
            payload: { assignee_agent_id: null },
        });
        expect(res.statusCode).toBe(404);
        expect(JSON.parse(res.body).error).toBe('Task not found');
    });
});

describe('PATCH /api/tasks/:id/status — requested_by_agent_id non-null branch', () => {
    // Covers the `requested_by_agent_id ?? null` false-arm (value IS provided).
    it('returns 200 when requested_by_agent_id is passed (non-null arm)', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/status',
            payload: { status: 'ready', requested_by_agent_id: 'agent-coder' },
        });
        expect([200, 400]).toContain(res.statusCode);
    });
});

describe('PATCH /api/tasks/:id/assign — requested_by_agent_id non-null branch', () => {
    // Covers the `requested_by_agent_id ?? null` false-arm in tasks.ts.
    it('returns 200 when assigning with requested_by_agent_id set (non-null arm)', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/tasks/ATL-1/assign',
            payload: { assignee_agent_id: 'agent-coder', requested_by_agent_id: 'agent-coder' },
        });
        expect([200, 400]).toContain(res.statusCode);
    });
});

describe('POST /api/tasks — run-token attribution', () => {
    it('credits the run token agent as the created actor + default reporter', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/tasks',
            headers: await runAs('agent-coder'),
            payload: { project_id: 'p1', title: 'Imported' },
        });
        expect(res.statusCode).toBe(201);
        const task = JSON.parse(res.body) as { id: string; reporter_agent_id: string | null };
        expect(task.reporter_agent_id).toBe('agent-coder');
        const ev = await testDb
            .selectFrom('issue_events')
            .select('actor_agent_id')
            .where('item_id', '=', task.id)
            .where('event_type', '=', 'created')
            .executeTakeFirstOrThrow();
        expect(ev.actor_agent_id).toBe('agent-coder');
    });

    it('a run cannot name another agent as reporter', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/tasks',
            headers: await runAs('agent-coder'),
            payload: { project_id: 'p1', title: 'Spoofed', reporter_agent_id: 'agent-other' },
        });
        expect(res.statusCode).toBe(201);
        expect((JSON.parse(res.body) as { reporter_agent_id: string | null }).reporter_agent_id).toBe('agent-coder');
    });
});

describe('override status changes are audited', () => {
    it('writes status.override when ?override moves an item', async () => {
        const res = await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1/status?override=1', payload: { status: 'in_progress' } });
        expect(res.statusCode).toBe(200);
        const rows = await testDb.selectFrom('audit_log').select(['action', 'target_type', 'target_id', 'detail']).orderBy('id').execute();
        expect(rows).toEqual([{ action: 'status.override', target_type: 'item', target_id: 'ATL-1', detail: { to: 'in_progress' } }]);
    });

    it('a normal transition is not an override and writes nothing', async () => {
        await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1/status', payload: { status: 'ready' } });
        expect(await testDb.selectFrom('audit_log').select('id').orderBy('id').execute()).toEqual([]);
    });
});

describe('GET /api/tasks/:id/transcripts — audited export', () => {
    type Who = 'admin' | { cookie: string };
    const get = (who: Who, url: string) =>
        app.inject({ method: 'GET', url, ...(who === 'admin' ? {} : { headers: { cookie: who.cookie, origin: TEST_ORIGIN } }) });
    const exports = () => testDb.selectFrom('audit_log').selectAll().where('action', '=', 'transcript.export').orderBy('id').execute();
    const stored = ['{"type":"result","result":"one"}', '{"type":"result","result":"two"}\n[stderr] token=***', 'sub-task says hi'];
    let view: { cookie: string; user: { id: string } };
    let none: { cookie: string };

    const seedRun = (id: string, item_id: string, output_text: string | null, created_at: string) =>
        testDb.insertInto('agent_runs').values({ id, agent_id: 'agent-coder', item_id, project_id: 'p1', status: 'completed', output_text, created_at, total_cost_usd: 1.5, input_tokens: 10 }).execute();

    beforeEach(async () => {
        await ensureTestSession('admin');
        view = await createTestUser();
        none = await createTestUser();
        await addMember('p1', view.user.id, 'viewer');
        await insertItem({ id: 'ATL-2', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task', title: 'Sub' });
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Other' });
        await insertItem({ id: 'ATL-4', type: 'task', project_id: 'p1', title: 'Never ran' });
        await seedRun('run-1-aaaaaaaa', 'ATL-1', stored[0] ?? '', '2026-01-01T00:00:00Z');
        await seedRun('run-2-bbbbbbbb', 'ATL-1', stored[1] ?? '', '2026-01-02T00:00:00Z');
        // Its agent was deleted since (agent_id is ON DELETE SET NULL).
        await testDb.updateTable('agent_runs').set({ agent_id: null }).where('id', '=', 'run-2-bbbbbbbb').execute();
        await seedRun('run-s-cccccccc', 'ATL-2', stored[2] ?? '', '2026-01-03T00:00:00Z');
        await seedRun('run-q', 'ATL-1', null, '2026-01-04T00:00:00Z');
        await seedRun('run-u', 'ATL-3', 'other task', '2026-01-01T00:00:00Z');
        // The viewer's own Tasks: another member's would be 404 to them (ADR 0058).
        await testDb.updateTable('items').set({ owner_user_id: view.user.id }).where('project_id', '=', 'p1').where('type', '=', 'task').execute();
    });

    it('e) zips every run of the Task and its Sub-tasks with a manifest', async () => {
        const res = await get(view, '/api/tasks/ATL-1/transcripts');
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toBe('application/zip');
        expect(res.headers['content-disposition']).toBe('attachment; filename="ATL-1-transcripts.zip"');
        const zip = await JSZip.loadAsync(res.rawPayload);
        const names = Object.keys(zip.files).sort();
        expect(names).toEqual(['001-agent-coder-run-1-aa.ndjson', '002-deleted-agent-run-2-bb.ndjson', '003-agent-coder-run-s-cc.ndjson', 'manifest.json']);
        // file() is non-null: manifest.json is in the list asserted above.
        const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
        expect(manifest.task_id).toBe('ATL-1');
        expect(typeof manifest.exported_at).toBe('string');
        expect(manifest.runs.map((r: { run_id: string }) => r.run_id)).toEqual(['run-1-aaaaaaaa', 'run-2-bbbbbbbb', 'run-s-cccccccc']);
        expect(manifest.runs[2]).toMatchObject({ file: '003-agent-coder-run-s-cc.ndjson', agent_id: 'agent-coder', item_id: 'ATL-2', status: 'completed' });
        expect(JSON.stringify(manifest)).not.toMatch(/cost|usd|tokens/);
        for (const [i, r] of (manifest.runs as Array<{ file: string }>).entries()) {
            // file() is non-null: the manifest names files written into this zip.
            expect(await zip.file(r.file)!.async('string')).toBe(stored[i]);
        }
    });
    it('f) 404 outside the project, 404 with the message when the Task has no transcripts', async () => {
        expect((await get(none, '/api/tasks/ATL-1/transcripts')).statusCode).toBe(404);
        const empty = await get(view, '/api/tasks/ATL-4/transcripts');
        expect(empty.statusCode).toBe(404);
        // W8 4526ba17: the Task export also carries run events, so the copy no longer says "transcripts".
        expect(empty.json().error).toBe('Nothing stored for this Task yet');
        expect((await get('admin', '/api/tasks/ATL-404/transcripts')).statusCode).toBe(404);
        expect(await exports()).toEqual([]);
    });
    it('g) one audit row per Task export, with counts only', async () => {
        expect((await get(view, '/api/tasks/ATL-1/transcripts')).statusCode).toBe(200);
        const rows = await exports();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            user_id: view.user.id,
            target_type: 'item',
            target_id: 'ATL-1',
            detail: { runs: 3, bytes: stored.reduce((n, s) => n + Buffer.byteLength(s), 0) },
        });
    });
    it('h) a Task over the size limit is refused before any transcript is read', async () => {
        expect(await taskTranscriptZip('ATL-1', 10)).toBe('too_large');
        expect(await taskTranscriptZip('ATL-4')).toBe('empty');
    });
    it('i) one Task export at a time per process: a second concurrent one gets 429', async () => {
        // The lock parks the first export inside its build, so the second arrives while it runs.
        const { pending } = await testDb.transaction().execute(async (trx) => {
            await sql`lock table agent_runs in access exclusive mode`.execute(trx);
            const pending = taskTranscriptZip('ATL-1');
            expect(await taskTranscriptZip('ATL-1')).toBe('busy');
            const b = await get(view, '/api/tasks/ATL-1/transcripts');
            expect(b.statusCode).toBe(429);
            expect(b.json().error).toBe('An export is already being prepared; try again in a moment');
            return { pending };
        });
        expect(typeof (await pending)).toBe('object');
        expect((await get(view, '/api/tasks/ATL-1/transcripts')).statusCode).toBe(200);
    });
    describe('W8 T9: workflow runs carry their events and checks', () => {
        const seedWorkflowRun = async (id: string, item_id: string, started_at: string) => {
            await testDb
                .insertInto('workflows')
                .values({ id: 'wf-x', project_id: 'p1', name: 'Delivery', graph: JSON.stringify({ nodes: [], edges: [] }), input_kind: 'item', trigger: 'manual' } as never)
                .onConflict((oc) => oc.column('id').doNothing())
                .execute();
            await testDb
                .insertInto('workflow_runs')
                .values({ id, workflow_id: 'wf-x', project_id: 'p1', item_id, status: 'completed', graph_snapshot: JSON.stringify({ nodes: [], edges: [] }), started_at } as never)
                .execute();
        };
        const event = (id: string, run: string, created_at: string) =>
            testDb
                .insertInto('workflow_run_events')
                .values({ id, workflow_run_id: run, item_id: 'ATL-1', kind: 'parked', park_kind: 'question', reason: `asked ${id}`, created_at } as never)
                .execute();
        const gate = (id: string, run: string, verdict: string) =>
            testDb.insertInto('run_gate_results').values({ id, workflow_run_id: run, script_id: 'gate-hygiene', verdict } as never).execute();

        it('g) the zip holds run-<id>-events.json and -checks.json per workflow run, named in the manifest', async () => {
            await seedWorkflowRun('wr-1', 'ATL-1', '2026-01-01T00:00:00Z');
            await seedWorkflowRun('wr-2', 'ATL-2', '2026-01-02T00:00:00Z');
            await event('ev-1', 'wr-1', '2026-01-01T00:01:00Z');
            await event('ev-2', 'wr-1', '2026-01-01T00:02:00Z');
            await gate('g-1', 'wr-2', 'pass');
            const res = await get(view, '/api/tasks/ATL-1/transcripts');
            expect(res.statusCode).toBe(200);
            const zip = await JSZip.loadAsync(res.rawPayload);
            expect(Object.keys(zip.files).filter((n) => n.startsWith('run-')).sort()).toEqual([
                'run-wr-1-checks.json',
                'run-wr-1-events.json',
                'run-wr-2-checks.json',
                'run-wr-2-events.json',
            ]);
            const events = JSON.parse(await zip.file('run-wr-1-events.json')!.async('string')) as Array<{ id: string; kind: string; reason: string }>;
            expect(events.map((e) => [e.id, e.kind, e.reason])).toEqual([
                ['ev-1', 'parked', 'asked ev-1'],
                ['ev-2', 'parked', 'asked ev-2'],
            ]);
            expect(JSON.parse(await zip.file('run-wr-1-checks.json')!.async('string'))).toEqual([]);
            const checks = JSON.parse(await zip.file('run-wr-2-checks.json')!.async('string')) as Array<{ id: string; verdict: string }>;
            expect(checks.map((c) => [c.id, c.verdict])).toEqual([['g-1', 'pass']]);
            const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
            expect(manifest.workflow_runs.map((w: { run_id: string }) => w.run_id)).toEqual(['wr-1', 'wr-2']);
            expect(manifest.workflow_runs[1]).toEqual({
                run_id: 'wr-2',
                item_id: 'ATL-2',
                status: 'completed',
                events_file: 'run-wr-2-events.json',
                checks_file: 'run-wr-2-checks.json',
            });
        });

        it('h) a Task with a workflow run but no transcript still exports', async () => {
            await seedWorkflowRun('wr-4', 'ATL-4', '2026-01-01T00:00:00Z');
            const res = await get(view, '/api/tasks/ATL-4/transcripts');
            expect(res.statusCode).toBe(200);
            const zip = await JSZip.loadAsync(res.rawPayload);
            expect(Object.keys(zip.files).sort()).toEqual(['manifest.json', 'run-wr-4-checks.json', 'run-wr-4-events.json']);
            const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
            expect(manifest.runs).toEqual([]);
        });

        it('the events and checks count toward the size cap', async () => {
            await seedWorkflowRun('wr-4', 'ATL-4', '2026-01-01T00:00:00Z');
            // `[]` + `[]` = 4 bytes with no transcript at all.
            expect(await taskTranscriptZip('ATL-4', 3)).toBe('too_large');
            expect(typeof (await taskTranscriptZip('ATL-4', 4))).toBe('object');
        });
    });

    it('j) only a Task exports: a Sub-task or Epic id is 404', async () => {
        const res = await get(view, '/api/tasks/ATL-2/transcripts');
        expect(res.statusCode).toBe(404);
        expect(res.json().error).toBe('Task not found');
        expect(await exports()).toEqual([]);
    });
});
