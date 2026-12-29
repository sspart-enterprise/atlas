// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createReadStream, existsSync } from 'node:fs';
import type { App } from '../http/app.js';
import {
    CreateJiraSourceSchema,
    SetJiraUserQuerySchema,
    TestJiraConnectionSchema,
    TestJiraUserQuerySchema,
    UpdateJiraConfigSchema,
    UpdateJiraSourceSchema,
} from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { JiraSyncDisabledError, jiraSync } from '../services/jira-sync.js';
import { requireUser } from '../services/principal.js';
import { projectsService } from '../services/projects.js';
import { ApiError } from '../utils/errors.js';

// Jira bridge config + manual controls (ADR 0016). The API token is write-only:
// no route returns it except the audited reveal.
//
// The connection and the poller are personal (/api/me/jira): each user
// connects their own account, and each source syncs as its owner. The SOURCES
// (query + workflow + repos) belong to a project and live under
// /api/projects/:projectId/jira-sources.
export async function jiraRoutes(app: App) {
    app.get('/api/me/jira', async (req, reply) => {
        return reply.send(await jiraSync.getConfig(requireUser(req).id));
    });

    app.put('/api/me/jira', async (req, reply) => {
        const body = UpdateJiraConfigSchema.parse(req.body);
        return reply.send(await jiraSync.saveConfig(requireUser(req).id, body));
    });

    // A file Atlas copied from a linked Jira issue. Plain images display in
    // place; anything else (HTML, SVG, PDFs, archives…) downloads, so a file
    // from Jira can never run as a page on Atlas's origin.
    app.get('/api/jira-attachments/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const row = await db.selectFrom('jira_attachments').selectAll().where('id', '=', id).executeTakeFirst();
        if (!row?.path || !existsSync(row.path)) {
            return reply.status(404).send({ error: 'Attachment not found', kind: 'not_found' });
        }
        const inline = /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(row.mime_type);
        const name = encodeURIComponent(row.filename);
        return reply
            .header('Content-Type', inline ? row.mime_type : 'application/octet-stream')
            .header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`)
            .header('X-Content-Type-Options', 'nosniff')
            .header('Cache-Control', 'private, max-age=3600')
            .send(createReadStream(row.path));
    });

    app.delete('/api/me/jira', async (req, reply) => {
        return reply.send(await jiraSync.disconnect(requireUser(req).id));
    });

    // Reveal the caller's stored token. The service throws 400
    // `credentials_missing` when none is set, which is the honest answer.
    app.post(
        '/api/me/jira/reveal-token',
        async (req, reply) => {
            const value = await jiraSync.revealToken(requireUser(req).id);
            req.log.info({ tag: 'secret_reveal', scope: 'jira_api_token' }, 'secret revealed');
            return reply.send({ value });
        }
    );

    app.post('/api/me/jira/test', async (req, reply) => {
        const body = TestJiraConnectionSchema.parse(req.body ?? {});
        return reply.send(await jiraSync.testConnection(requireUser(req).id, body));
    });

    // Every source the caller owns, across projects.
    app.post(
        '/api/me/jira/sync',
        async (req, reply) => {
            try {
                return reply.send(await jiraSync.syncNow(requireUser(req).id));
            } catch (err) {
                if (err instanceof JiraSyncDisabledError) {
                    return reply.status(409).send({ error: err.message, kind: 'conflict' });
                }
                throw err;
            }
        }
    );

    // ── Per-project sources ──────────────────────────────────────────────
    async function projectOr404(projectId: string, reply: Parameters<typeof app.get>[1] extends never ? never : { status: (n: number) => { send: (b: unknown) => unknown } }) {
        const project = await projectsService.get(projectId);
        if (!project) {
            reply.status(404).send({ error: 'Project not found' });
            return null;
        }
        return project;
    }

    // "Sync now" on a project's Jira tab: only that project's sources and
    // Tasks, each source with its owner's connection.
    app.post(
        '/api/projects/:projectId/jira-sync',
        async (req, reply) => {
            const { projectId } = req.params as { projectId: string };
            const project = await projectOr404(projectId, reply);
            if (!project) return;
            try {
                return reply.send(await jiraSync.syncProject({ id: project.id, name: project.name }));
            } catch (err) {
                if (err instanceof JiraSyncDisabledError) {
                    return reply.status(409).send({ error: err.message, kind: 'conflict' });
                }
                throw err;
            }
        }
    );

    app.get('/api/projects/:projectId/jira-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectOr404(projectId, reply))) return;
        return reply.send(await jiraSync.listSources(projectId));
    });

    app.post(
        '/api/projects/:projectId/jira-sources',
        async (req, reply) => {
            const { projectId } = req.params as { projectId: string };
            if (!(await projectOr404(projectId, reply))) return;
            const body = CreateJiraSourceSchema.parse(req.body);
            return reply.status(201).send(await jiraSync.createSource(requireUser(req).id, projectId, body));
        }
    );

    app.patch(
        '/api/projects/:projectId/jira-sources/:id',
        async (req, reply) => {
            const { projectId, id } = req.params as { projectId: string; id: string };
            if (!(await projectOr404(projectId, reply))) return;
            const body = UpdateJiraSourceSchema.parse(req.body);
            const updated = await jiraSync.updateSource(requireUser(req).id, projectId, Number(id), body);
            if (!updated) return reply.status(404).send({ error: 'Source not found' });
            return reply.send(updated);
        }
    );

    app.delete(
        '/api/projects/:projectId/jira-sources/:id',
        async (req, reply) => {
            const { projectId, id } = req.params as { projectId: string; id: string };
            if (!(await projectOr404(projectId, reply))) return;
            const ok = await jiraSync.deleteSource(projectId, Number(id));
            if (!ok) return reply.status(404).send({ error: 'Source not found' });
            return reply.status(204).send();
        }
    );

    // ── A member's own query on a personal source (always the caller's row) ──
    const sourceId = (params: unknown) => {
        const id = Number((params as { id: string }).id);
        if (!Number.isInteger(id)) throw new ApiError('not_found', 'Source not found', 404);
        return id;
    };

    app.get('/api/jira/sources/:id/my-query', async (req, reply) => {
        const q = await jiraSync.getMyQuery(requireUser(req).id, sourceId(req.params));
        if (!q) return reply.status(404).send({ error: 'No query yet', kind: 'not_found' });
        return reply.send(q);
    });

    app.put('/api/jira/sources/:id/my-query', async (req, reply) => {
        const { jql, workflow_id } = SetJiraUserQuerySchema.parse(req.body);
        return reply.send(await jiraSync.setMyQuery(requireUser(req).id, sourceId(req.params), jql, workflow_id));
    });

    app.delete('/api/jira/sources/:id/my-query', async (req, reply) => {
        const ok = await jiraSync.deleteMyQuery(requireUser(req).id, sourceId(req.params));
        if (!ok) return reply.status(404).send({ error: 'No query yet', kind: 'not_found' });
        return reply.status(204).send();
    });

    app.post('/api/jira/sources/:id/my-query/test', async (req, reply) => {
        const { jql } = TestJiraUserQuerySchema.parse(req.body ?? {});
        return reply.send(await jiraSync.testMyQuery(requireUser(req).id, sourceId(req.params), jql));
    });
}
