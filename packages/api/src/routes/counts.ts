import { spendScope, viewerOf, visibleProjectIds } from '../services/authz.js';
import { actingUserId } from '../services/principal.js';
import type { FastifyInstance } from 'fastify';
import { countsService } from '../services/counts.js';
import { workflowQueueService } from '../services/workflow-queue.js';
import { normalizeTz } from '../services/analytics-window.js';

export async function countsRoutes(app: FastifyInstance) {
    app.get('/api/counts', async (req, reply) => {
        return reply.send(await countsService.getSidenavCounts(await actingUserId(req), await visibleProjectIds(req)));
    });

    app.get('/api/counts/queue-by-agent', async (req, reply) => {
        return reply.send(await countsService.getQueueDepthByAgent(await visibleProjectIds(req)));
    });

    app.get('/api/counts/project/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send(await countsService.getProjectCounts(id));
    });

    app.get('/api/dashboard', async (req, reply) => {
        const raw = (req.query as { tz?: string } | undefined)?.tz;
        const visible = await visibleProjectIds(req);
        const me = await actingUserId(req);
        const spend = await spendScope(req);
        const [kpis, awaiting, queue, pipelines] = await Promise.all([
            countsService.getDashboardKpis(raw === undefined ? undefined : normalizeTz(raw), visible, me, spend),
            countsService.getAwaitingItems(visible, me),
            countsService.getQueueItems(visible),
            workflowQueueService.dashboardSummary(visible, await viewerOf(req)),
        ]);
        return reply.send({ kpis, awaiting, queue, pipelines });
    });
}
