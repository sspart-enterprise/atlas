import type { FastifyInstance } from 'fastify';
import type { SSEEvent } from '@atlas/shared';
import { publicOrigin, requireUser } from '../services/principal.js';
import { busBroadcast } from '../services/replica-bus.js';
import { replicaState } from '../services/replica.js';
import { loadScope, sendScoped, streams, type IStream, type SseScope } from '../services/sse-streams.js';

/**
 * Push an event to the streams its scope reaches (scopes in
 * services/sse-streams.ts), here and, over the replica bus, on every other
 * replica. `scope` may be a lookup still in flight (`itemScope`, `runScope`,
 * `cliSessionScope`); the event goes once it lands.
 */
export function broadcastSSE(event: Omit<SSEEvent, 'timestamp'>, scope: SseScope | Promise<SseScope>): void {
    const stamped: SSEEvent = { ...event, timestamp: new Date().toISOString() };
    const send = (s: SseScope): void => {
        sendScoped(stamped, s);
        busBroadcast({ t: 'sse', event: stamped, scope: s });
    };
    if (scope instanceof Promise) {
        void scope.then(send).catch(() => {});
        return;
    }
    send(scope);
}

export async function eventsRoutes(app: FastifyInstance) {
    app.get('/api/events', async (req, reply) => {
        const user = requireUser(req);
        const stream: IStream = {
            userId: user.id,
            orgAdmin: user.org_role === 'admin',
            projects: new Set(),
            workProjects: new Set(),
            send: () => {},
            close: () => {},
        };
        await loadScope(stream);
        // Draining: closeAllStreams may already have run, and a stream added now would hold server.close().
        if (replicaState() === 'draining') return reply.code(503).send({ error: 'draining' });

        // Hijack the reply so Fastify 5 stops managing this response — without
        // this the handler's pending Promise keeps the framework waiting for a
        // serializable payload, headers never flush, and EventSource never
        // fires `onopen`. With hijack(), we own `reply.raw` end-to-end.
        reply.hijack();

        // The principal hook already required a session. Reflect Origin only
        // for ATLAS_PUBLIC_URL so no other page can read the stream.
        const origin = (req.headers['origin'] as string | undefined) ?? '';
        const trusted = origin === publicOrigin() ? origin : '';

        reply.raw.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
            ...(trusted ? { 'Access-Control-Allow-Origin': trusted, Vary: 'Origin' } : {}),
        });

        // Push an SSE comment immediately so EventSource.onopen fires across
        // browsers + dev proxies. Without an early flush some clients buffer
        // until the first real message (or the 30-s heartbeat below) and the
        // UI sits in "connecting" forever.
        reply.raw.write(': connected\n\n');

        stream.send = (event: SSEEvent) => {
            reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
        };
        // Heartbeat every 30s to keep connection alive
        const heartbeat = setInterval(() => {
            reply.raw.write(': heartbeat\n\n');
        }, 30_000);
        // A deactivated user's open stream ends with their sessions; all end at shutdown.
        stream.close = () => {
            clearInterval(heartbeat);
            streams.delete(stream);
            reply.raw.end();
        };
        streams.add(stream);

        req.raw.on('close', () => {
            clearInterval(heartbeat);
            streams.delete(stream);
        });
    });
}
