// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { z } from 'zod';
import { UpdateConfigRepoSchema } from '@atlas/shared';
import { backupNow, getConfigRepo, restoreNow, updateConfigRepo } from '../services/config-repo.js';
import { requireOrgAdmin } from '../services/principal.js';

// Admin → Config repo (ADR 0056): back the server's configuration up to a git
// repo, and restore it from there on a new server.
export async function configRepoRoutes(app: App) {
    app.get('/api/admin/config-repo', async (req, reply) => {
        requireOrgAdmin(req);
        return reply.send(await getConfigRepo());
    });

    app.put('/api/admin/config-repo', async (req, reply) => {
        const admin = requireOrgAdmin(req);
        const body = UpdateConfigRepoSchema.parse(req.body);
        return reply.send(await updateConfigRepo(body, { user_id: admin.id, ip: req.ip }));
    });

    app.post('/api/admin/config-repo/backup', async (req, reply) => {
        const admin = requireOrgAdmin(req);
        return reply.send(await backupNow({ user_id: admin.id, ip: req.ip }));
    });

    // Writes over this server's configuration, so the body has to say so.
    app.post('/api/admin/config-repo/restore', async (req, reply) => {
        const admin = requireOrgAdmin(req);
        z.object({ confirm: z.literal('RESTORE') }).strict().parse(req.body);
        return reply.send(await restoreNow({ user_id: admin.id, ip: req.ip }));
    });
}
