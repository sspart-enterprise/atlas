// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { getAbout } from '../services/about.js';

// Settings → About and the /about page: what build this server is.
export async function aboutRoutes(app: App) {
    app.get('/api/about', async (_req, reply) => reply.send(await getAbout()));
}
