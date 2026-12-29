// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { AddProjectMemberSchema, AdminCreateUserSchema, AdminUpdateUserSchema, UpdateProjectMemberSchema } from '@atlas/shared';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { auditCsv, auditFrom, auditNdjson, listAuditPage, type IAuditFilter } from '../services/audit.js';
import { projectMembersService } from '../services/project-members.js';
import { adminCreateUser, adminUpdateUser, listUsers } from '../services/users.js';
import { toPublicUser } from '../services/users.js';
import { requireOrgAdmin } from '../services/principal.js';
import { ApiError } from '../utils/errors.js';

const AuditQuerySchema = z
    .object({
        before: z.string().regex(/^\d+$/).optional(),
        action: z.string().max(64).optional(),
        user_id: z.string().max(64).optional(),
        target_type: z.string().max(64).optional(),
        from: z.string().datetime({ offset: true }).optional(),
        to: z.string().datetime({ offset: true }).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        format: z.enum(['csv', 'json']).optional(),
    })
    .refine((q) => !q.from || !q.to || Date.parse(q.from) < Date.parse(q.to), { message: 'from must be before to', path: ['to'] });

// Admin → Users, Admin → Audit log, Project Detail → Members.
// Access rules live in services/authz-routes.ts.
export async function usersRoutes(app: App) {
    // People pickers (Task owner, project members): every active person.
    app.get('/api/users', async (_req, reply) => {
        return reply.send((await listUsers({ activeOnly: true })).map(toPublicUser));
    });

    app.get('/api/admin/users', async (_req, reply) => {
        return reply.send((await listUsers({ activeOnly: false })).map(toPublicUser));
    });

    app.post('/api/admin/users', async (req, reply) => {
        requireOrgAdmin(req);
        const body = AdminCreateUserSchema.parse(req.body);
        return reply.status(201).send(toPublicUser(await adminCreateUser(req, body)));
    });

    app.patch('/api/admin/users/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const body = AdminUpdateUserSchema.parse(req.body);
        // An agent's run token (an admin's) must not take over an account.
        if (body.password !== undefined && req.principal?.kind === 'run')
            throw new ApiError('forbidden', 'A run token cannot set a password', 403);
        return reply.send(toPublicUser(await adminUpdateUser(req, requireOrgAdmin(req), id, body)));
    });

    app.get('/api/admin/audit', async (req, reply) => {
        const q = AuditQuerySchema.parse(req.query ?? {});
        const filter: IAuditFilter = {
            ...(q.action ? { action: q.action } : {}),
            ...(q.user_id ? { user_id: q.user_id } : {}),
            ...(q.target_type ? { target_type: q.target_type } : {}),
            ...(q.from ? { from: q.from } : {}),
            ...(q.to ? { to: q.to } : {}),
        };
        if (q.format) {
            // An agent's run token (an admin's) must not bulk-download emails and IPs.
            if (req.principal?.kind === 'run') throw new ApiError('forbidden', 'A run token cannot export the audit log', 403);
            await auditFrom(req, 'audit.export', { type: 'audit_log', id: 'export' }, { format: q.format, ...filter });
            const day = new Date().toISOString().slice(0, 10);
            const csv = q.format === 'csv';
            return reply
                .header('content-type', csv ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8')
                .header('content-disposition', `attachment; filename="atlas-audit-${day}.${csv ? 'csv' : 'ndjson'}"`)
                .send(Readable.from(csv ? auditCsv(filter) : auditNdjson(filter)));
        }
        return reply.send(await listAuditPage({ limit: q.limit, ...(q.before ? { before: q.before } : {}), ...filter }));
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
