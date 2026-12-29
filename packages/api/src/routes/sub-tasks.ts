// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { visibleProjectIds, workScope } from '../services/authz.js';
import type { App } from '../http/app.js';
import { auditFrom } from '../services/audit.js';
import { subTasksService } from '../services/sub-tasks.js';
import { tasksService } from '../services/tasks.js';
import { issueFullService } from '../services/issue-full.js';
import {
    CreateSubTaskSchema,
    UpdateSubTaskSchema,
    TransitionStatusSchema,
    AssignSchema,
} from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { principalAgentId } from '../services/principal.js';

async function assertActiveAgent(agentId: string): Promise<string | null> {
    const w = await db
        .selectFrom('agents')
        .select('status')
        .where('id', '=', agentId)
        .executeTakeFirst();
    if (!w) return 'Agent not found';
    if (w.status !== 'active') return 'Agent is not active';
    return null;
}

export async function subTasksRoutes(app: App) {
    app.get('/api/sub-tasks', async (req, reply) => reply.send(await subTasksService.listAll(await visibleProjectIds(req), await workScope(req))));

    app.get('/api/tasks/:id/sub-tasks', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send(await subTasksService.list(id));
    });

    app.post('/api/tasks/:id/sub-tasks', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await tasksService.get(id))) return reply.status(404).send({ error: 'Task not found' });
        const actor = principalAgentId(req);
        // The path wins over any body `task_id`; a run's agent is the
        // reporter, whatever its body says; a person picks one.
        const body = CreateSubTaskSchema.parse({
            ...(req.body as object),
            ...(actor ? { reporter_agent_id: actor } : {}),
            task_id: id,
        });
        return reply.status(201).send(await subTasksService.create(body, actor));
    });

    app.get('/api/sub-tasks/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const subTask = await subTasksService.get(id);
        if (!subTask) return reply.status(404).send({ error: 'Sub-task not found' });
        return reply.send(subTask);
    });

    app.get('/api/sub-tasks/:id/full', async (req, reply) => {
        const { id } = req.params as { id: string };
        const full = await issueFullService.subTask(id);
        if (!full) return reply.status(404).send({ error: 'Sub-task not found' });
        return reply.send(full);
    });

    app.patch('/api/sub-tasks/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await subTasksService.get(id)))
            return reply.status(404).send({ error: 'Sub-task not found' });
        const body = UpdateSubTaskSchema.parse(req.body);
        return reply.send(await subTasksService.update(id, body, principalAgentId(req)));
    });

    app.patch('/api/sub-tasks/:id/status', async (req, reply) => {
        const { id } = req.params as { id: string };
        const { status, requested_by_agent_id } = TransitionStatusSchema.parse(req.body);
        const q = req.query as { override?: string };
        const override = q.override === '1' || q.override === 'true';
        try {
            const updated = await subTasksService.transition(id, status, override, requested_by_agent_id ?? null);
            if (override) await auditFrom(req, 'status.override', { type: 'item', id }, { to: status });
            return reply.send(updated);
        } catch (err) {
            return reply.status(400).send({ error: (err as Error).message });
        }
    });

    app.patch('/api/sub-tasks/:id/assign', async (req, reply) => {
        const { id } = req.params as { id: string };
        const { assignee_agent_id, requested_by_agent_id } = AssignSchema.parse(req.body);
        if (!(await subTasksService.get(id)))
            return reply.status(404).send({ error: 'Sub-task not found' });
        if (assignee_agent_id) {
            const err = await assertActiveAgent(assignee_agent_id);
            if (err) return reply.status(400).send({ error: err });
        }
        return reply.send(
            await subTasksService.assign(id, assignee_agent_id, requested_by_agent_id ?? null),
        );
    });

    app.delete('/api/sub-tasks/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await subTasksService.get(id)))
            return reply.status(404).send({ error: 'Sub-task not found' });
        await subTasksService.delete(id);
        return reply.status(204).send();
    });
}
