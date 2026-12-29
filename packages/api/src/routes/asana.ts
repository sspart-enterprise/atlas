// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Reply, Req } from '../http/app.js';
import { CreateAsanaSourceSchema, SetAsanaConnectionSchema, SetAsanaUserQuerySchema, TestAsanaUserQuerySchema, UpdateAsanaSourceSchema } from '@atlas/shared';
import { asanaSync } from '../services/asana-sync.js';
import { auditFrom } from '../services/audit.js';
import { requireUser } from '../services/principal.js';
import { projectsService } from '../services/projects.js';

// Asana bridge (ADR 0053), the Linear routes' twin. The org's one token is
// write-only: no route returns it, and its audit row says only set/unset.
export async function asanaRoutes(app: App) {
    const auditToken = (req: Req, from: boolean, to: boolean) =>
        auditFrom(req, 'org.update', { type: 'org_settings', id: '1' }, {
            asana_token: { from: from ? 'set' : 'unset', to: to ? 'set' : 'unset' },
        });

    app.get('/api/asana/connection', async (_req, reply) => {
        return reply.send(await asanaSync.connection());
    });

    app.put('/api/asana/connection', async (req, reply) => {
        const { token, workspace_gid } = SetAsanaConnectionSchema.parse(req.body);
        const before = await asanaSync.connection();
        const after = await asanaSync.setToken(token, workspace_gid);
        await auditToken(req, before.configured, true);
        return reply.send(after);
    });

    app.delete('/api/asana/connection', async (req, reply) => {
        const before = await asanaSync.connection();
        await asanaSync.clearToken();
        if (before.configured) await auditToken(req, true, false);
        return reply.status(204).send();
    });

    async function projectExists(projectId: string, reply: Reply): Promise<boolean> {
        if (await projectsService.get(projectId)) return true;
        await reply.status(404).send({ error: 'Project not found', kind: 'not_found' });
        return false;
    }

    app.get('/api/projects/:projectId/asana-projects', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await asanaSync.listProjects());
    });

    app.get('/api/projects/:projectId/asana-projects/:gid/sections', async (req, reply) => {
        const { projectId, gid } = req.params as { projectId: string; gid: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await asanaSync.listSections(gid));
    });

    app.get('/api/projects/:projectId/asana-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await asanaSync.listSources(projectId));
    });

    app.post('/api/projects/:projectId/asana-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        const body = CreateAsanaSourceSchema.parse(req.body);
        return reply.status(201).send(await asanaSync.createSource(requireUser(req).id, projectId, body));
    });

    app.patch('/api/projects/:projectId/asana-sources/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if (!(await projectExists(projectId, reply))) return;
        const body = UpdateAsanaSourceSchema.parse(req.body);
        const updated = await asanaSync.updateSource(projectId, Number(id), body);
        if (!updated) return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
        return reply.send(updated);
    });

    app.delete('/api/projects/:projectId/asana-sources/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if (!(await projectExists(projectId, reply))) return;
        if (!(await asanaSync.deleteSource(projectId, Number(id)))) {
            return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
        }
        return reply.status(204).send();
    });

    app.post('/api/projects/:projectId/asana-sync', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await asanaSync.syncProject(projectId));
    });

    // ── A member's own filter on a personal source (always the caller's row) ──
    const sourceId = (params: unknown) => Number((params as { id: string }).id);

    app.get('/api/asana/sources/:id/sections', async (req, reply) => {
        return reply.send(await asanaSync.sourceSections(sourceId(req.params)));
    });

    app.get('/api/asana/sources/:id/my-query', async (req, reply) => {
        const q = await asanaSync.getMyQuery(requireUser(req).id, sourceId(req.params));
        if (!q) return reply.status(404).send({ error: 'No query yet', kind: 'not_found' });
        return reply.send(q);
    });

    app.put('/api/asana/sources/:id/my-query', async (req, reply) => {
        const { filter, workflow_id } = SetAsanaUserQuerySchema.parse(req.body);
        return reply.send(await asanaSync.setMyQuery(requireUser(req).id, sourceId(req.params), filter, workflow_id));
    });

    app.delete('/api/asana/sources/:id/my-query', async (req, reply) => {
        if (!(await asanaSync.deleteMyQuery(requireUser(req).id, sourceId(req.params)))) {
            return reply.status(404).send({ error: 'No query yet', kind: 'not_found' });
        }
        return reply.status(204).send();
    });

    app.post('/api/asana/sources/:id/my-query/test', async (req, reply) => {
        const { filter } = TestAsanaUserQuerySchema.parse(req.body ?? {});
        return reply.send(await asanaSync.testMyQuery(requireUser(req).id, sourceId(req.params), filter));
    });
}
