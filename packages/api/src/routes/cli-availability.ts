// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { getCliAvailability } from '../services/cli-availability.js';
import { executionMode } from '../services/runner-exec.js';
import { runnerCliAvailability } from '../services/runner-local.js';

export async function cliAvailabilityRoutes(app: App) {
    app.get('/api/cli/availability', async (req, reply) => {
        // Runner mode: the CLIs that matter are on my runners, as their hello reported.
        if (executionMode() === 'runner') {
            const p = req.principal;
            return reply.send(await runnerCliAvailability(p?.kind === 'user' ? p.user.id : p?.kind === 'run' ? p.run.user_id : null));
        }
        return reply.send(await getCliAvailability());
    });
}
