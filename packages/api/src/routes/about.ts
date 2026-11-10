import type { FastifyInstance } from 'fastify';
import { getAbout } from '../services/about.js';

// Settings → About and the /about page: what build this server is.
export async function aboutRoutes(app: FastifyInstance) {
    app.get('/api/about', async (_req, reply) => reply.send(await getAbout()));
}
