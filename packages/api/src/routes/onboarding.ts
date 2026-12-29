// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { visibleProjectIds } from '../services/authz.js';
import { onboardingStatus } from '../services/onboarding.js';
import { requireUser } from '../services/principal.js';

// The Dashboard's Get started checklist (Wave 11). Access rule in services/authz-routes.ts.
export async function onboardingRoutes(app: App) {
    app.get('/api/onboarding', async (req, reply) => {
        const user = requireUser(req);
        return reply.send(await onboardingStatus({ id: user.id, orgAdmin: user.org_role === 'admin' }, await visibleProjectIds(req)));
    });
}
