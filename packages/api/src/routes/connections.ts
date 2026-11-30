import type { FastifyInstance } from 'fastify';
import { UpdateOAuthAppsSchema } from '@atlas/shared';
import {
    OAUTH_FLOW_COOKIE,
    accessToken,
    clearFlowCookie,
    disconnectConnection,
    finishConnection,
    getOAuthApps,
    isOAuthProvider,
    listConnections,
    startConnection,
    updateOAuthApps,
} from '../services/oauth-connections.js';
import { requireUser } from '../services/principal.js';
import { readCookie } from '../services/sessions.js';
import { ApiError } from '../utils/errors.js';

// OAuth connections (ADR 0057). Start and callback are browser navigations:
// they answer with redirects back to Settings → Connections, never JSON, and
// a failure's reason goes to the log, never the URL.
const SETTINGS = '/settings?tab=connections';

function providerOf(params: unknown) {
    const { provider } = params as { provider: string };
    if (!isOAuthProvider(provider)) throw new ApiError('not_found', 'Unknown provider', 404);
    return provider;
}

export async function connectionsRoutes(app: FastifyInstance) {
    app.get('/api/me/connections', async (req, reply) => {
        return reply.send(await listConnections(requireUser(req).id));
    });

    app.get('/api/me/connections/:provider/start', async (req, reply) => {
        const provider = providerOf(req.params);
        const { site } = req.query as { site?: string };
        try {
            const { redirect, cookie } = await startConnection(requireUser(req).id, provider, site || null);
            return reply.header('set-cookie', cookie).redirect(redirect);
        } catch (err) {
            req.log.warn({ provider, reason: err instanceof Error ? err.message : String(err) }, '[oauth] start failed');
            const code = err instanceof ApiError && err.kind === 'conflict' ? 'not_configured' : 'oauth_failed';
            return reply.redirect(`${SETTINGS}&error=${code}`);
        }
    });

    app.get('/api/me/connections/:provider/callback', async (req, reply) => {
        const provider = providerOf(req.params);
        const q = req.query as { code?: string; state?: string; error?: string };
        try {
            await finishConnection(requireUser(req).id, provider, q, readCookie(req.headers['cookie'], OAUTH_FLOW_COOKIE));
            return reply.header('set-cookie', clearFlowCookie()).redirect(`${SETTINGS}&connected=${provider}`);
        } catch (err) {
            req.log.warn({ provider, reason: err instanceof Error ? err.message : String(err) }, '[oauth] callback failed');
            return reply.header('set-cookie', clearFlowCookie()).redirect(`${SETTINGS}&error=oauth_failed`);
        }
    });

    app.delete('/api/me/connections/:provider', async (req, reply) => {
        const ok = await disconnectConnection(requireUser(req).id, providerOf(req.params));
        if (!ok) return reply.status(404).send({ error: 'Not connected', kind: 'not_found' });
        return reply.status(204).send();
    });

    app.get('/api/admin/oauth-apps', async (_req, reply) => {
        return reply.send(await getOAuthApps());
    });

    app.put('/api/admin/oauth-apps', async (req, reply) => {
        return reply.send(await updateOAuthApps(UpdateOAuthAppsSchema.parse(req.body)));
    });

    // The runner wizard hands its owner's own GitHub grant to `gh auth login
    // --with-token`. Only the runner's owner's: a shared runner has none.
    app.get('/api/runner/github-token', async (req, reply) => {
        const ownerId = req.principal?.kind === 'runner' ? req.principal.runner.user_id : null;
        const token = ownerId ? await accessToken(ownerId, 'github') : null;
        if (!token) return reply.status(404).send({ error: 'No GitHub connection for this runner’s owner', kind: 'not_found' });
        req.log.info({ tag: 'secret_reveal', scope: 'github_oauth_token' }, 'secret revealed');
        return reply.send({ token });
    });
}
