import type { FastifyInstance } from 'fastify';
import { SetBudgetSchema, SetProjectBudgetSchema } from '@atlas/shared';
import { budgetsService } from '../services/budgets.js';

// Admin → Budgets, and Project → Setup → Monthly budget.
// Access rules live in services/authz-routes.ts.
export async function budgetsRoutes(app: FastifyInstance) {
    app.get('/api/budgets', async (_req, reply) => reply.send(await budgetsService.list()));

    app.put('/api/budgets', async (req, reply) => {
        const { scope, scope_id, monthly_usd } = SetBudgetSchema.parse(req.body);
        await budgetsService.set(req, scope, scope_id, monthly_usd);
        return reply.status(204).send();
    });

    app.get('/api/projects/:id/budget', async (req, reply) => {
        const { id } = req.params as { id: string };
        return reply.send(await budgetsService.forProject(id));
    });

    app.put('/api/projects/:id/budget', async (req, reply) => {
        const { id } = req.params as { id: string };
        const { monthly_usd } = SetProjectBudgetSchema.parse(req.body);
        await budgetsService.set(req, 'project', id, monthly_usd);
        return reply.status(204).send();
    });
}
