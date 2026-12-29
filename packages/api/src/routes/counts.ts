// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { viewerOf, visibleProjectIds, workScope } from '../services/authz.js';
import { actingUserId } from '../services/principal.js';
import type { App } from '../http/app.js';
import { countsService } from '../services/counts.js';
import { workflowQueueService } from '../services/workflow-queue.js';
import { normalizeTz } from '../services/analytics-window.js';

export async function countsRoutes(app: App) {
    app.get('/api/counts', async (req, reply) => {
        return reply.send(await countsService.getSidenavCounts(await actingUserId(req), await visibleProjectIds(req), await workScope(req)));
    });

    app.get('/api/counts/queue-by-agent', async (req, reply) => {
        return reply.send(await countsService.getQueueDepthByAgent(await visibleProjectIds(req), await workScope(req)));
    });

    app.get('/api/counts/project/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send(await countsService.getProjectCounts(id, await workScope(req)));
    });

    app.get('/api/dashboard', async (req, reply) => {
        const raw = (req.query as { tz?: string } | undefined)?.tz;
        const visible = await visibleProjectIds(req);
        const me = await actingUserId(req);
        const work = await workScope(req);
        const [kpis, awaiting, queue, pipelines] = await Promise.all([
            countsService.getDashboardKpis(raw === undefined ? undefined : normalizeTz(raw), visible, me, work),
            countsService.getAwaitingItems(visible, me),
            countsService.getQueueItems(visible, work),
            workflowQueueService.dashboardSummary(visible, await viewerOf(req), work),
        ]);
        return reply.send({ kpis, awaiting, queue, pipelines });
    });
}
