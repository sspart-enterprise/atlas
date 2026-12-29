// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Reply, Req } from '../http/app.js';
import { CreateAzdoSourceSchema, SetAzdoConnectionSchema, SetAzdoUserQuerySchema, TestAzdoUserQuerySchema, UpdateAzdoSourceSchema } from '@atlas/shared';
import { z } from 'zod';
import { auditFrom } from '../services/audit.js';
import { azdoSync } from '../services/azdo-sync.js';
import { requireUser } from '../services/principal.js';
import { projectsService } from '../services/projects.js';

const PickerQuery = z.object({ azdo_project: z.string().min(1).max(100), types: z.string().min(1).max(1_000).optional() });

// Azure DevOps Boards bridge (ADR 0054). The org's one token is write-only: no
// route returns it, and its audit row says only whether it went from set to unset.
export async function azdoRoutes(app: App) {
    const auditKey = (req: Req, from: boolean, to: boolean) =>
        auditFrom(req, 'org.update', { type: 'org_settings', id: '1' }, {
            azdo_token: { from: from ? 'set' : 'unset', to: to ? 'set' : 'unset' },
        });

    app.get('/api/azdo/connection', async (_req, reply) => {
        return reply.send(await azdoSync.connection());
    });

    app.put('/api/azdo/connection', async (req, reply) => {
        const { org_url, token } = SetAzdoConnectionSchema.parse(req.body);
        const before = await azdoSync.connection();
        const after = await azdoSync.setKey(org_url, token);
        await auditKey(req, before.configured, true);
        return reply.send(after);
    });

    app.delete('/api/azdo/connection', async (req, reply) => {
        const before = await azdoSync.connection();
        await azdoSync.clearKey();
        if (before.configured) await auditKey(req, true, false);
        return reply.status(204).send();
    });

    async function projectExists(projectId: string, reply: Reply): Promise<boolean> {
        if (await projectsService.get(projectId)) return true;
        await reply.status(404).send({ error: 'Project not found', kind: 'not_found' });
        return false;
    }

    app.get('/api/projects/:projectId/azdo-projects', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await azdoSync.listProjects());
    });

    app.get('/api/projects/:projectId/azdo-areas', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        const q = PickerQuery.parse(req.query);
        return reply.send(await azdoSync.listAreas(q.azdo_project));
    });

    app.get('/api/projects/:projectId/azdo-states', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        const q = PickerQuery.parse(req.query);
        const types = (q.types ?? '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 10);
        return reply.send(types.length === 0 ? [] : await azdoSync.listStates(q.azdo_project, types));
    });

    app.get('/api/projects/:projectId/azdo-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await azdoSync.listSources(projectId));
    });

    app.post('/api/projects/:projectId/azdo-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        const body = CreateAzdoSourceSchema.parse(req.body);
        return reply.status(201).send(await azdoSync.createSource(requireUser(req).id, projectId, body));
    });

    app.patch('/api/projects/:projectId/azdo-sources/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if (!(await projectExists(projectId, reply))) return;
        const body = UpdateAzdoSourceSchema.parse(req.body);
        const updated = await azdoSync.updateSource(projectId, Number(id), body);
        if (!updated) return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
        return reply.send(updated);
    });

    app.delete('/api/projects/:projectId/azdo-sources/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if (!(await projectExists(projectId, reply))) return;
        if (!(await azdoSync.deleteSource(projectId, Number(id)))) {
            return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
        }
        return reply.status(204).send();
    });

    app.post('/api/projects/:projectId/azdo-sync', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await azdoSync.syncProject(projectId));
    });

    // ── A member's own query on a personal source (always the caller's row) ──
    const sourceId = (params: unknown) => Number((params as { id: string }).id);

    app.get('/api/azdo/sources/:id/my-query', async (req, reply) => {
        const q = await azdoSync.getMyQuery(requireUser(req).id, sourceId(req.params));
        if (!q) return reply.status(404).send({ error: 'No query yet', kind: 'not_found' });
        return reply.send(q);
    });

    app.put('/api/azdo/sources/:id/my-query', async (req, reply) => {
        const { wiql, workflow_id } = SetAzdoUserQuerySchema.parse(req.body);
        return reply.send(await azdoSync.setMyQuery(requireUser(req).id, sourceId(req.params), wiql, workflow_id));
    });

    app.delete('/api/azdo/sources/:id/my-query', async (req, reply) => {
        if (!(await azdoSync.deleteMyQuery(requireUser(req).id, sourceId(req.params)))) {
            return reply.status(404).send({ error: 'No query yet', kind: 'not_found' });
        }
        return reply.status(204).send();
    });

    app.post('/api/azdo/sources/:id/my-query/test', async (req, reply) => {
        const { wiql } = TestAzdoUserQuerySchema.parse(req.body ?? {});
        return reply.send(await azdoSync.testMyQuery(requireUser(req).id, sourceId(req.params), wiql));
    });
}
