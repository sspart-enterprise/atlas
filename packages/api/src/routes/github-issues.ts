// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Reply } from '../http/app.js';
import { CreateGithubIssueSourceSchema, UpdateGithubIssueSourceSchema } from '@atlas/shared';
import { githubIssuesSync } from '../services/github-issues-sync.js';
import type { createIssueBridge } from '../services/issue-bridge.js';
import { requireUser } from '../services/principal.js';
import { projectsService } from '../services/projects.js';

// Issue-tracker sources per project: GitHub Issues (Wave 4b), and GitLab Issues
// (Wave 6a) on the same bodies with `gitlab` in the path. Each syncs with its
// repo's own credential; no route here ever returns a token.
export function issueSourceRoutes(kind: 'github' | 'gitlab', bridge: ReturnType<typeof createIssueBridge>) {
    return async function routes(app: App) {
        async function projectExists(projectId: string, reply: Reply): Promise<boolean> {
            if (await projectsService.get(projectId)) return true;
            await reply.status(404).send({ error: 'Project not found', kind: 'not_found' });
            return false;
        }

        app.get(`/api/projects/:projectId/${kind}-issue-sources`, async (req, reply) => {
            const { projectId } = req.params as { projectId: string };
            if (!(await projectExists(projectId, reply))) return;
            return reply.send(await bridge.listSources(projectId));
        });

        app.post(`/api/projects/:projectId/${kind}-issue-sources`, async (req, reply) => {
            const { projectId } = req.params as { projectId: string };
            if (!(await projectExists(projectId, reply))) return;
            const body = CreateGithubIssueSourceSchema.parse(req.body);
            return reply.status(201).send(await bridge.createSource(requireUser(req).id, projectId, body));
        });

        app.patch(`/api/projects/:projectId/${kind}-issue-sources/:id`, async (req, reply) => {
            const { projectId, id } = req.params as { projectId: string; id: string };
            if (!(await projectExists(projectId, reply))) return;
            const body = UpdateGithubIssueSourceSchema.parse(req.body);
            const updated = await bridge.updateSource(projectId, Number(id), body);
            if (!updated) return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
            return reply.send(updated);
        });

        app.delete(`/api/projects/:projectId/${kind}-issue-sources/:id`, async (req, reply) => {
            const { projectId, id } = req.params as { projectId: string; id: string };
            if (!(await projectExists(projectId, reply))) return;
            if (!(await bridge.deleteSource(projectId, Number(id)))) {
                return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
            }
            return reply.status(204).send();
        });

        app.post(`/api/projects/:projectId/${kind}-issues-sync`, async (req, reply) => {
            const { projectId } = req.params as { projectId: string };
            if (!(await projectExists(projectId, reply))) return;
            return reply.send(await bridge.syncProject(projectId));
        });
    };
}

export const githubIssuesRoutes = issueSourceRoutes('github', githubIssuesSync);
