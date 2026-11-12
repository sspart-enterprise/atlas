import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SetLinearConnectionSchema } from '@atlas/shared';
import { auditFrom } from '../services/audit.js';
import { linearSync } from '../services/linear-sync.js';

// Linear bridge (ADR 0046). The org's one key is write-only: no route returns
// it, and its audit row says only whether it went from set to unset (F19).
export async function linearRoutes(app: FastifyInstance) {
    const auditKey = (req: FastifyRequest, from: boolean, to: boolean) =>
        auditFrom(req, 'org.update', { type: 'org_settings', id: '1' }, {
            linear_api_key: { from: from ? 'set' : 'unset', to: to ? 'set' : 'unset' },
        });

    app.get('/api/linear/connection', async (_req, reply) => {
        return reply.send(await linearSync.connection());
    });

    app.put('/api/linear/connection', async (req, reply) => {
        const { api_key } = SetLinearConnectionSchema.parse(req.body);
        const before = await linearSync.connection();
        const after = await linearSync.setKey(api_key);
        await auditKey(req, before.configured, true);
        return reply.send(after);
    });

    app.delete('/api/linear/connection', async (req, reply) => {
        const before = await linearSync.connection();
        await linearSync.clearKey();
        if (before.configured) await auditKey(req, true, false);
        return reply.status(204).send();
    });
}
