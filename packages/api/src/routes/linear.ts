// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Reply, Req } from '../http/app.js';
import { CreateLinearSourceSchema, SetLinearConnectionSchema, SetLinearUserQuerySchema, TestLinearUserQuerySchema, UpdateLinearSourceSchema } from '@atlas/shared';
import { auditFrom } from '../services/audit.js';
import { linearSync } from '../services/linear-sync.js';
import { requireUser } from '../services/principal.js';
import { projectsService } from '../services/projects.js';

// Linear bridge (ADR 0046). The org's one key is write-only: no route returns
// it, and its audit row says only whether it went from set to unset (F19).
export async function linearRoutes(app: App) {
    const auditKey = (req: Req, from: boolean, to: boolean) =>
        auditFrom(req, 'org.update', { type: 'org_settings', id: '1' }, {
            linear_api_key: { from: from ? 'set' : 'unset', to: to ? 'set' : 'unset' },
        });

    app.get('/api/linear/connection', async (_req, reply) => {
        return reply.send(await linearSync.connection());
    });

    app.put('/api/linear/connection', async (req, reply) => {
        const { api_key } = SetLinearConnectionSchema.parse(req.body);
        const before = await linearSync.connection();
        const after = await linearSync.setKey(api_key);
        await auditKey(req, before.configured, true);
        return reply.send(after);
    });

    app.delete('/api/linear/connection', async (req, reply) => {
        const before = await linearSync.connection();
        await linearSync.clearKey();
        if (before.configured) await auditKey(req, true, false);
        return reply.status(204).send();
    });

    async function projectExists(projectId: string, reply: Reply): Promise<boolean> {
        if (await projectsService.get(projectId)) return true;
        await reply.status(404).send({ error: 'Project not found', kind: 'not_found' });
        return false;
    }

    app.get('/api/projects/:projectId/linear-teams', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await linearSync.listTeams());
    });

    app.get('/api/projects/:projectId/linear-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await linearSync.listSources(projectId));
    });

    app.post('/api/projects/:projectId/linear-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        const body = CreateLinearSourceSchema.parse(req.body);
        return reply.status(201).send(await linearSync.createSource(requireUser(req).id, projectId, body));
    });

    app.patch('/api/projects/:projectId/linear-sources/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if (!(await projectExists(projectId, reply))) return;
        const body = UpdateLinearSourceSchema.parse(req.body);
        const updated = await linearSync.updateSource(projectId, Number(id), body);
        if (!updated) return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
        return reply.send(updated);
    });

    app.delete('/api/projects/:projectId/linear-sources/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if (!(await projectExists(projectId, reply))) return;
        if (!(await linearSync.deleteSource(projectId, Number(id)))) {
            return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
        }
        return reply.status(204).send();
    });

    app.post('/api/projects/:projectId/linear-sync', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await linearSync.syncProject(projectId));
    });

    // ── A member's own filter on a personal source (always the caller's row) ──
    const sourceId = (params: unknown) => Number((params as { id: string }).id);

    app.get('/api/linear/sources/:id/my-query', async (req, reply) => {
        const q = await linearSync.getMyQuery(requireUser(req).id, sourceId(req.params));
        if (!q) return reply.status(404).send({ error: 'No filter yet', kind: 'not_found' });
        return reply.send(q);
    });

    app.put('/api/linear/sources/:id/my-query', async (req, reply) => {
        const { filter, workflow_id } = SetLinearUserQuerySchema.parse(req.body);
        return reply.send(await linearSync.setMyQuery(requireUser(req).id, sourceId(req.params), filter, workflow_id));
    });

    app.delete('/api/linear/sources/:id/my-query', async (req, reply) => {
        if (!(await linearSync.deleteMyQuery(requireUser(req).id, sourceId(req.params)))) {
            return reply.status(404).send({ error: 'No filter yet', kind: 'not_found' });
        }
        return reply.status(204).send();
    });

    app.post('/api/linear/sources/:id/my-query/test', async (req, reply) => {
        const { filter } = TestLinearUserQuerySchema.parse(req.body ?? {});
        return reply.send(await linearSync.testMyQuery(requireUser(req).id, sourceId(req.params), filter));
    });
}
