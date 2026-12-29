// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { auditFrom } from '../services/audit.js';
import { projectGuardrailsService } from '../services/projectGuardrails.js';
import {
    CreateProjectGuardrailSchema,
    UpdateProjectGuardrailSchema,
    ToggleProjectGuardrailSchema,
} from '@atlas/shared';
import { db } from '../db/kysely-client.js';

async function projectExists(projectId: string): Promise<boolean> {
    const row = await db
        .selectFrom('projects')
        .select('id')
        .where('id', '=', projectId)
        .executeTakeFirst();
    return Boolean(row);
}

export async function projectGuardrailsRoutes(app: App) {
    app.get('/api/projects/:projectId/guardrails', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId)))
            return reply.status(404).send({ error: 'Project not found' });
        return reply.send(await projectGuardrailsService.list(projectId));
    });

    app.post('/api/projects/:projectId/guardrails', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId)))
            return reply.status(404).send({ error: 'Project not found' });
        const body = CreateProjectGuardrailSchema.parse(req.body);
        const created = await projectGuardrailsService.create(projectId, body);
        await auditFrom(req, 'guardrail.create', { type: 'guardrail', id: created.id }, { scope: 'project', project_id: projectId });
        return reply.status(201).send(created);
    });

    app.patch('/api/projects/:projectId/guardrails/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if ((await projectGuardrailsService.get(id))?.project_id !== projectId)
            return reply.status(404).send({ error: 'Rule not found' });
        const body = UpdateProjectGuardrailSchema.parse(req.body);
        const updated = await projectGuardrailsService.update(id, body);
        await auditFrom(req, 'guardrail.update', { type: 'guardrail', id }, { scope: 'project', project_id: projectId });
        return reply.send(updated);
    });

    app.patch('/api/projects/:projectId/guardrails/:id/toggle', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if ((await projectGuardrailsService.get(id))?.project_id !== projectId)
            return reply.status(404).send({ error: 'Rule not found' });
        const { enabled } = ToggleProjectGuardrailSchema.parse(req.body);
        const toggled = await projectGuardrailsService.toggle(id, enabled);
        await auditFrom(req, 'guardrail.update', { type: 'guardrail', id }, { scope: 'project', project_id: projectId, enabled });
        return reply.send(toggled);
    });

    app.delete('/api/projects/:projectId/guardrails/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if ((await projectGuardrailsService.get(id))?.project_id !== projectId)
            return reply.status(404).send({ error: 'Rule not found' });
        await projectGuardrailsService.delete(id);
        await auditFrom(req, 'guardrail.delete', { type: 'guardrail', id }, { scope: 'project', project_id: projectId });
        return reply.status(204).send();
    });
}
