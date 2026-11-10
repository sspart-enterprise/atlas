import type { FastifyInstance } from 'fastify';
import { AddProjectMemberSchema, AdminCreateUserSchema, AdminUpdateUserSchema, UpdateProjectMemberSchema } from '@atlas/shared';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { auditCsv, listAuditPage } from '../services/audit.js';
import { projectMembersService } from '../services/project-members.js';
import { adminCreateUser, adminUpdateUser, listUsers } from '../services/users.js';
import { toPublicUser } from '../services/users.js';
import { requireOrgAdmin } from '../services/principal.js';

const AuditQuerySchema = z.object({
    before: z.string().regex(/^\d+$/).optional(),
    action: z.string().max(64).optional(),
    user_id: z.string().max(64).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    format: z.enum(['csv']).optional(),
});

// Admin → Users & seats, Admin → Audit log, Project Detail → Members.
// Access rules live in services/authz-routes.ts.
export async function usersRoutes(app: FastifyInstance) {
    // People pickers (Task owner, project members): every active person.
    app.get('/api/users', async (_req, reply) => {
        return reply.send((await listUsers({ activeOnly: true })).map(toPublicUser));
    });

    app.get('/api/admin/users', async (_req, reply) => {
        return reply.send((await listUsers({ activeOnly: false })).map(toPublicUser));
    });

    app.post('/api/admin/users', async (req, reply) => {
        const body = AdminCreateUserSchema.parse(req.body);
        return reply.status(201).send(toPublicUser(await adminCreateUser(req, body)));
    });

    app.patch('/api/admin/users/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const body = AdminUpdateUserSchema.parse(req.body);
        return reply.send(toPublicUser(await adminUpdateUser(req, requireOrgAdmin(req), id, body)));
    });

    app.get('/api/admin/audit', async (req, reply) => {
        const q = AuditQuerySchema.parse(req.query ?? {});
        if (q.format === 'csv') {
            const day = new Date().toISOString().slice(0, 10);
            return reply
                .header('content-type', 'text/csv; charset=utf-8')
                .header('content-disposition', `attachment; filename="atlas-audit-${day}.csv"`)
                .send(Readable.from(auditCsv({ ...(q.action ? { action: q.action } : {}), ...(q.user_id ? { user_id: q.user_id } : {}) })));
        }
        return reply.send(
            await listAuditPage({
                limit: q.limit,
                ...(q.before ? { before: q.before } : {}),
                ...(q.action ? { action: q.action } : {}),
                ...(q.user_id ? { user_id: q.user_id } : {}),
            }),
        );
    });

    app.get('/api/projects/:id/members', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send(await projectMembersService.list(id));
    });

    app.post('/api/projects/:id/members', async (req, reply) => {
        const { id } = req.params as { id: string };
        const body = AddProjectMemberSchema.parse(req.body);
        return reply.status(201).send(await projectMembersService.add(req, id, body.user_id, body.role));
    });

    app.patch('/api/projects/:id/members/:userId', async (req, reply) => {
        const { id, userId } = req.params as { id: string; userId: string };
        const body = UpdateProjectMemberSchema.parse(req.body);
        return reply.send(await projectMembersService.update(req, id, userId, body.role));
    });

    app.delete('/api/projects/:id/members/:userId', async (req, reply) => {
        const { id, userId } = req.params as { id: string; userId: string };
        await projectMembersService.remove(req, id, userId);
        return reply.status(204).send();
    });
}
