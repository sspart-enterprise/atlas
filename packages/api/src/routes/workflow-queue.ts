// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { viewerOf, visibleProjectIds, workScope } from '../services/authz.js';
import type { App } from '../http/app.js';
import { workflowQueueService } from '../services/workflow-queue.js';

export async function workflowQueueRoutes(app: App) {
    app.get('/api/workflow-queue', async (req, reply) => {
        const { project_id } = req.query as { project_id?: string };
        return reply.send(await workflowQueueService.get(project_id, await visibleProjectIds(req), await viewerOf(req), await workScope(req)));
    });
}
