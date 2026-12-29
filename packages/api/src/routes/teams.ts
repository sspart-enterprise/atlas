// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { SetTeamMemberSchema, TeamSchema } from '@atlas/shared';
import { teamsService } from '../services/teams.js';

// Admin → Teams, and the Team picker on Project Detail → Members.
// Access rules live in services/authz-routes.ts.
export async function teamsRoutes(app: App) {
    app.get('/api/teams', async (_req, reply) => reply.send(await teamsService.list()));

    app.get('/api/admin/teams', async (_req, reply) => reply.send(await teamsService.listDetail()));

    app.post('/api/admin/teams', async (req, reply) => {
        return reply.status(201).send(await teamsService.create(req, TeamSchema.parse(req.body)));
    });

    app.patch('/api/admin/teams/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send(await teamsService.update(req, id, TeamSchema.parse(req.body)));
    });

    app.delete('/api/admin/teams/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        await teamsService.delete(req, id);
        return reply.status(204).send();
    });

    app.put('/api/admin/teams/:id/members/:userId', async (req, reply) => {
        const { id, userId } = req.params as { id: string; userId: string };
        const { role } = SetTeamMemberSchema.parse(req.body);
        await teamsService.setMember(req, id, userId, role);
        return reply.status(204).send();
    });

    app.delete('/api/admin/teams/:id/members/:userId', async (req, reply) => {
        const { id, userId } = req.params as { id: string; userId: string };
        await teamsService.removeMember(req, id, userId);
        return reply.status(204).send();
    });
}
