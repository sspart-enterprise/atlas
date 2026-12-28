import type { App } from '../http/app.js';
import { getAbout } from '../services/about.js';

// Settings → About and the /about page: what build this server is.
export async function aboutRoutes(app: App) {
    app.get('/api/about', async (_req, reply) => reply.send(await getAbout()));
}
