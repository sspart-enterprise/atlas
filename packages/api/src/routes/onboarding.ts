import type { FastifyInstance } from 'fastify';
import { visibleProjectIds } from '../services/authz.js';
import { onboardingStatus } from '../services/onboarding.js';
import { requireUser } from '../services/principal.js';

// The Dashboard's Get started checklist (Wave 11). Access rule in services/authz-routes.ts.
export async function onboardingRoutes(app: FastifyInstance) {
    app.get('/api/onboarding', async (req, reply) => {
        const user = requireUser(req);
        return reply.send(await onboardingStatus({ id: user.id, orgAdmin: user.org_role === 'admin' }, await visibleProjectIds(req)));
    });
}
