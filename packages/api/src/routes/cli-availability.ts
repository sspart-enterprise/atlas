import type { FastifyInstance } from 'fastify';
import { getCliAvailability } from '../services/cli-availability.js';
import { executionMode } from '../services/runner-exec.js';
import { runnerCliAvailability } from '../services/runner-local.js';

export async function cliAvailabilityRoutes(app: FastifyInstance) {
    app.get('/api/cli/availability', async (req, reply) => {
        // Runner mode: the CLIs that matter are on my runners, as their hello reported (spec §7.3).
        if (executionMode() === 'runner') {
            const p = req.principal;
            return reply.send(await runnerCliAvailability(p?.kind === 'user' ? p.user.id : p?.kind === 'run' ? p.run.user_id : null));
        }
        return reply.send(await getCliAvailability());
    });
}
