import type { FastifyInstance, FastifyReply } from 'fastify';
import { CreateGithubIssueSourceSchema, UpdateGithubIssueSourceSchema } from '@atlas/shared';
import { githubIssuesSync } from '../services/github-issues-sync.js';
import { requireUser } from '../services/principal.js';
import { projectsService } from '../services/projects.js';

// GitHub Issues sources per project (Wave 4b). Each syncs with its repo's own
// credential; no route here ever returns a token.
export async function githubIssuesRoutes(app: FastifyInstance) {
    async function projectExists(projectId: string, reply: FastifyReply): Promise<boolean> {
        if (await projectsService.get(projectId)) return true;
        await reply.status(404).send({ error: 'Project not found', kind: 'not_found' });
        return false;
    }

    app.get('/api/projects/:projectId/github-issue-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await githubIssuesSync.listSources(projectId));
    });

    app.post('/api/projects/:projectId/github-issue-sources', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        const body = CreateGithubIssueSourceSchema.parse(req.body);
        return reply.status(201).send(await githubIssuesSync.createSource(requireUser(req).id, projectId, body));
    });

    app.patch('/api/projects/:projectId/github-issue-sources/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if (!(await projectExists(projectId, reply))) return;
        const body = UpdateGithubIssueSourceSchema.parse(req.body);
        const updated = await githubIssuesSync.updateSource(projectId, Number(id), body);
        if (!updated) return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
        return reply.send(updated);
    });

    app.delete('/api/projects/:projectId/github-issue-sources/:id', async (req, reply) => {
        const { projectId, id } = req.params as { projectId: string; id: string };
        if (!(await projectExists(projectId, reply))) return;
        if (!(await githubIssuesSync.deleteSource(projectId, Number(id)))) {
            return reply.status(404).send({ error: 'Source not found', kind: 'not_found' });
        }
        return reply.status(204).send();
    });

    app.post('/api/projects/:projectId/github-issues-sync', async (req, reply) => {
        const { projectId } = req.params as { projectId: string };
        if (!(await projectExists(projectId, reply))) return;
        return reply.send(await githubIssuesSync.syncProject(projectId));
    });
}
