// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { visibleProjectIds, workScope } from '../services/authz.js';
import type { App } from '../http/app.js';
import { auditFrom } from '../services/audit.js';
import { safeFileName, taskTranscriptZip } from '../services/transcript-search.js';
import { DONE_LIST_CAP, tasksService } from '../services/tasks.js';
import { issueFullService } from '../services/issue-full.js';
import {
    CreateTaskSchema,
    UpdateTaskSchema,
    TransitionStatusSchema,
    ReorderSubTasksSchema,
    AssignSchema,
    assertChildrenDone,
    ChildrenNotDoneError,
    isValidTransition,
} from '@atlas/shared';
import type { IssueStatus } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { principalAgentId } from '../services/principal.js';

export async function tasksRoutes(app: App) {
    app.get('/api/tasks', async (req, reply) => {
        const { project_id } = req.query as { project_id?: string };
        return reply.send(await tasksService.list(project_id, await visibleProjectIds(req), DONE_LIST_CAP, await workScope(req)));
    });

    app.get('/api/tasks/stats', async (req, reply) => {
        const visible = await visibleProjectIds(req);
        const work = await workScope(req);
        return reply.send({
            total: await tasksService.count(visible, work),
            awaiting_pickup: await tasksService.awaitingPickupCount(visible, work),
        });
    });

    app.get('/api/tasks/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const task = await tasksService.get(id);
        if (!task) return reply.status(404).send({ error: 'Task not found' });
        return reply.send(task);
    });

    app.get('/api/tasks/:id/transcripts', async (req, reply) => {
        const { id } = req.params as { id: string };
        const out = await taskTranscriptZip(id);
        if (out === 'not_task') return reply.status(404).send({ error: 'Task not found' });
        if (out === 'busy') return reply.status(429).send({ error: 'An export is already being prepared; try again in a moment' });
        if (out === 'empty') return reply.status(404).send({ error: 'Nothing stored for this Task yet' });
        if (out === 'too_large') {
            return reply.status(413).send({ error: 'Too large to export in one file: download runs one at a time from their run pages' });
        }
        await auditFrom(req, 'transcript.export', { type: 'item', id }, { runs: out.runs, bytes: out.bytes });
        return reply
            .header('content-type', 'application/zip')
            .header('content-disposition', `attachment; filename="${safeFileName(id)}-transcripts.zip"`)
            .send(out.zip);
    });

    app.get('/api/tasks/:id/full', async (req, reply) => {
        const { id } = req.params as { id: string };
        const full = await issueFullService.task(id);
        if (!full) return reply.status(404).send({ error: 'Task not found' });
        return reply.send(full);
    });

    app.post('/api/tasks', async (req, reply) => {
        const actor = principalAgentId(req);
        // A run's agent is the reporter, whatever its body says; a person picks one.
        const body = CreateTaskSchema.parse({ ...(req.body as object), ...(actor ? { reporter_agent_id: actor } : {}) });
        return reply.status(201).send(await tasksService.create(body, actor));
    });

    app.patch('/api/tasks/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await tasksService.get(id))) return reply.status(404).send({ error: 'Task not found' });
        const body = UpdateTaskSchema.parse(req.body);
        return reply.send(await tasksService.update(id, body, principalAgentId(req)));
    });

    app.patch('/api/tasks/:id/status', async (req, reply) => {
        const { id } = req.params as { id: string };
        const { status, requested_by_agent_id, close_sub_tasks } = TransitionStatusSchema.parse(req.body);
        const q = req.query as { override?: string };
        // Accept both legacy `?override=1` (used by existing UI) and the
        // P16-spec `?override=true` so the MCP path can use either form.
        const override = q.override === '1' || q.override === 'true';
        const task = await tasksService.get(id);
        if (!task) return reply.status(404).send({ error: 'Task not found' });
        // Closing a verified Task closes the sub-tasks it was reviewed with.
        // The Task's own move is checked first so a refused one leaves them open.
        if (status === 'done' && close_sub_tasks) {
            if (!override && !isValidTransition('task', task.status, 'done')) {
                return reply.status(400).send({ error: `Invalid transition: ${task.status} → done` });
            }
            await tasksService.closeReviewedSubtasks(id, 'closed_with_task', requested_by_agent_id ?? null);
        }
        // P16 — block parent → done when any child item isn't done.
        // Children are the task's sub-tasks (their `parent_id`).
        if (status === 'done' && !override) {
            const children = await db
                .selectFrom('items')
                .select(['id', 'status'])
                .where('parent_id', '=', id)
                .execute();
            try {
                assertChildrenDone(id, status as IssueStatus, children as never);
            } catch (err) {
                if (err instanceof ChildrenNotDoneError) {
                    return reply.status(422).send({
                        error: err.message,
                        kind: 'conflict',
                        details: {
                            parent_id: err.parentId,
                            open_children: err.openChildren,
                        },
                    });
                }
                /* v8 ignore next 2 */
                // Only ChildrenNotDoneError is thrown by assertChildrenDone — this arm is defensive
                throw err;
            }
        }
        try {
            const updated = await tasksService.transition(id, status as IssueStatus, override, requested_by_agent_id ?? null);
            if (override) await auditFrom(req, 'status.override', { type: 'item', id }, { to: status });
            return reply.send(updated);
        } catch (err) {
            return reply.status(400).send({ error: (err as Error).message });
        }
    });

    app.put('/api/tasks/:id/sub-tasks/order', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await tasksService.get(id))) return reply.status(404).send({ error: 'Task not found' });
        const { ids } = ReorderSubTasksSchema.parse(req.body);
        try {
            await tasksService.reorderSubtasks(id, ids);
        } catch (err) {
            return reply.status(400).send({ error: (err as Error).message });
        }
        return reply.status(204).send();
    });

    app.patch('/api/tasks/:id/assign', async (req, reply) => {
        const { id } = req.params as { id: string };
        const { assignee_agent_id, requested_by_agent_id } = AssignSchema.parse(req.body);
        if (!(await tasksService.get(id))) return reply.status(404).send({ error: 'Task not found' });
        if (assignee_agent_id) {
            const w = await db
                .selectFrom('agents')
                .select('status')
                .where('id', '=', assignee_agent_id)
                .executeTakeFirst();
            if (!w) return reply.status(400).send({ error: 'Agent not found' });
            if (w.status !== 'active')
                return reply.status(400).send({ error: 'Agent is not active' });
        }
        return reply.send(
            await tasksService.assign(id, assignee_agent_id, requested_by_agent_id ?? null),
        );
    });

    app.delete('/api/tasks/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await tasksService.get(id))) return reply.status(404).send({ error: 'Task not found' });
        await tasksService.delete(id);
        return reply.status(204).send();
    });
}
