import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

// Spec §10: the server image serves the built web bundle and the API on one
// origin, so there is no CORS and the session cookie is first-party.
const DEFAULT_DIST = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'web', 'dist');

/** Serve `distDir` with an SPA fallback. False (and nothing registered) when it has no index.html. */
export async function registerStaticWeb(app: FastifyInstance, distDir: string = DEFAULT_DIST): Promise<boolean> {
    if (!existsSync(join(distDir, 'index.html'))) return false;
    await app.register(fastifyStatic, { root: distDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
        // Client-side routes get the app shell; /api paths never get HTML.
        let path = req.url.split('?')[0] ?? '';
        try {
            path = decodeURIComponent(path);
        } catch {
            path = '/api/';
        }
        if (req.method === 'GET' && !path.startsWith('/api/')) return reply.sendFile('index.html');
        return reply.status(404).send({ error: 'Not found', kind: 'not_found' });
    });
    return true;
}
