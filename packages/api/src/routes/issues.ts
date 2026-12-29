// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { visibleProjectIds, workScope } from '../services/authz.js';
import type { App } from '../http/app.js';
import { buildIssueTree } from '../services/issue-tree.js';

export async function issuesRoutes(app: App) {
    app.get('/api/issues/tree', async (req, reply) => {
        const { project_id } = req.query as { project_id?: string };
        return reply.send(await buildIssueTree({ projectId: project_id, visible: await visibleProjectIds(req), work: await workScope(req) }));
    });
}
