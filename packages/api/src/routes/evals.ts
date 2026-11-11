import type { FastifyInstance } from 'fastify';
import { getScorecard, listScorecards } from '../services/eval-scorecards.js';

// Stored golden-set scorecards (ADR 0023). Read-only: scoring is `pnpm eval:score`.
const MAX = 200;

export async function evalsRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/evals/scorecards', async (req, reply) => {
        const n = Number((req.query as { limit?: string }).limit);
        const limit = Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), MAX) : 50;
        return reply.send(await listScorecards(limit));
    });

    app.get('/api/evals/scorecards/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const card = await getScorecard(id);
        if (!card) return reply.status(404).send({ error: 'Scorecard not found' });
        return reply.send(card);
    });
}
