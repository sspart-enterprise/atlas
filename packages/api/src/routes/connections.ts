// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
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
import { auditFrom } from '../services/audit.js';
import { listGithubReposWithToken } from '../services/git-providers/index.js';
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

export async function connectionsRoutes(app: App) {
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
            const user = requireUser(req);
            await finishConnection(user.id, provider, q, readCookie(req.headers['cookie'], OAUTH_FLOW_COOKIE));
            await auditFrom(req, 'connection.add', { type: 'user_connection', id: `${user.id}:${provider}` }, { provider });
            return reply.header('set-cookie', clearFlowCookie()).redirect(`${SETTINGS}&connected=${provider}`);
        } catch (err) {
            req.log.warn({ provider, reason: err instanceof Error ? err.message : String(err) }, '[oauth] callback failed');
            return reply.header('set-cookie', clearFlowCookie()).redirect(`${SETTINGS}&error=oauth_failed`);
        }
    });

    // The Add repo picker's "My GitHub" view: the repos the caller's own grant sees.
    app.get('/api/me/connections/github/repos', async (req, reply) => {
        const token = await accessToken(requireUser(req).id, 'github');
        if (!token) return reply.status(404).send({ error: 'Connect GitHub first in Settings → Connections', kind: 'not_found' });
        const { q } = req.query as { q?: string };
        return reply.send(await listGithubReposWithToken(token, (q ?? '').slice(0, 200)));
    });

    app.delete('/api/me/connections/:provider', async (req, reply) => {
        const user = requireUser(req);
        const provider = providerOf(req.params);
        const { removed, revoked } = await disconnectConnection(user.id, provider);
        if (!removed) return reply.status(404).send({ error: 'Not connected', kind: 'not_found' });
        await auditFrom(req, 'connection.remove', { type: 'user_connection', id: `${user.id}:${provider}` }, { provider, revoked });
        return reply.status(204).send();
    });

    app.get('/api/admin/oauth-apps', async (_req, reply) => {
        return reply.send(await getOAuthApps());
    });

    app.put('/api/admin/oauth-apps', async (req, reply) => {
        const patch = UpdateOAuthAppsSchema.parse(req.body);
        const apps = await updateOAuthApps(patch);
        // Which fields changed, never the secret itself.
        await auditFrom(req, 'oauth_app.update', { type: 'org_settings', id: '1' }, { fields: Object.keys(patch) });
        return reply.send(apps);
    });

    // The runner wizard hands its owner's own GitHub grant to `gh auth login
    // --with-token`. Only the runner's owner's: a shared runner has none.
    app.get('/api/runner/github-token', async (req, reply) => {
        const ownerId = req.principal?.kind === 'runner' ? req.principal.runner.user_id : null;
        const token = ownerId ? await accessToken(ownerId, 'github') : null;
        if (!ownerId || !token) return reply.status(404).send({ error: 'No GitHub connection for this runner’s owner', kind: 'not_found' });
        const login = (await listConnections(ownerId)).find((c) => c.provider === 'github')?.account_name ?? null;
        req.log.info({ tag: 'secret_reveal', scope: 'github_oauth_token' }, 'secret revealed');
        return reply.send({ token, login });
    });

    // Which connections the runner's owner has (the configure wizard's checklist); no tokens.
    app.get('/api/runner/connections', async (req, reply) => {
        const ownerId = req.principal?.kind === 'runner' ? req.principal.runner.user_id : null;
        const rows = ownerId ? await listConnections(ownerId) : [];
        const of = (p: string) => rows.find((c) => c.provider === p);
        return reply.send({
            atlassian: { connected: !!of('atlassian')?.connected, account_name: of('atlassian')?.account_name ?? null },
            github: { connected: !!of('github')?.connected, account_name: of('github')?.account_name ?? null },
        });
    });
}
