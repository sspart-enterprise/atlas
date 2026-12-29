// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Req } from '../http/app.js';
import { ChangePasswordSchema, CreateScimTokenSchema, LoginSchema, SetupSchema, UpdateSsoSchema } from '@atlas/shared';
import { changePassword, getAuthConfig, loginLocal, updateSso } from '../services/auth.js';
import { writeAudit } from '../services/audit.js';
import { requireOrgAdmin, requireUser } from '../services/principal.js';
import { createScimToken, listScimTokens, revokeScimToken } from '../services/scim-tokens.js';
import { completeSetup, getSetupStatus } from '../services/setup.js';
import { seedTrial } from '../services/trial-seed.js';
import { isTrial } from '../config.js';
import {
    OIDC_FLOW_COOKIE,
    clearFlowCookie,
    finishOidcLogin,
    resetOidcCache,
    startOidcLogin,
} from '../services/oidc.js';
import { publicOrigin } from '../services/principal.js';
import { SsoLoginError } from '../services/sso-provision.js';
import { SESSION_COOKIE, clearSessionCookie, deleteSession, readCookie, sessionCookie } from '../services/sessions.js';
import { toPublicUser } from '../services/users.js';

function requestMeta(req: Req): { ip: string | null; user_agent: string | null } {
    const ua = req.headers['user-agent'];
    return { ip: req.ip, user_agent: typeof ua === 'string' ? ua : null };
}

// Identity routes. The public ones are listed in PUBLIC_ROUTES
// (services/principal.ts); everything else needs a session like any route.
export async function authRoutes(app: App) {
    app.get('/api/setup/status', async (_req, reply) => {
        return reply.send(await getSetupStatus());
    });

    app.post('/api/setup', async (req, reply) => {
        const body = SetupSchema.parse(req.body);
        const { user, session } = await completeSetup(body, requestMeta(req));
        if (isTrial()) {
            try {
                await seedTrial(user.id);
            } catch (err) {
                req.log.error({ err }, '[trial] demo seed failed; the install works but starts empty');
            }
        }
        return reply
            .status(201)
            .header('set-cookie', sessionCookie(session.token, session.expires_at))
            .send(toPublicUser(user));
    });

    app.get('/api/auth/config', async (_req, reply) => {
        return reply.send(await getAuthConfig());
    });

    app.post('/api/auth/login', async (req, reply) => {
        const body = LoginSchema.parse(req.body);
        const { user, session } = await loginLocal(body.email, body.password, requestMeta(req));
        return reply.header('set-cookie', sessionCookie(session.token, session.expires_at)).send(toPublicUser(user));
    });

    app.post('/api/auth/logout', async (req, reply) => {
        const user = requireUser(req);
        const token = readCookie(req.headers['cookie'], SESSION_COOKIE);
        if (token) await deleteSession(token);
        await writeAudit({ user_id: user.id, action: 'auth.logout', ip: req.ip });
        return reply.status(204).header('set-cookie', clearSessionCookie()).send();
    });

    app.post('/api/auth/password', async (req, reply) => {
        const body = ChangePasswordSchema.parse(req.body);
        const user = requireUser(req);
        const session = await changePassword(user, body.current_password, body.new_password, requestMeta(req));
        return reply.status(204).header('set-cookie', sessionCookie(session.token, session.expires_at)).send();
    });

    app.get('/api/auth/me', async (req, reply) => {
        return reply.send(toPublicUser(requireUser(req)));
    });

    // Admin → SSO (/admin/sso); the endpoint (and its audit
    // trail) exists from P0 so SSO can be changed after /setup.
    app.put('/api/admin/sso', async (req, reply) => {
        const admin = requireOrgAdmin(req);
        const body = UpdateSsoSchema.parse(req.body);
        const org = await updateSso(body, { user_id: admin.id, ip: req.ip });
        resetOidcCache();
        return reply.send(org);
    });

    // Admin → SSO's SCIM card. The secret is in the create answer only.
    app.get('/api/admin/scim-tokens', async (_req, reply) => {
        return reply.send(await listScimTokens());
    });

    app.post('/api/admin/scim-tokens', async (req, reply) => {
        requireOrgAdmin(req);
        const { label } = CreateScimTokenSchema.parse(req.body);
        return reply.status(201).send(await createScimToken(req, label));
    });

    app.delete('/api/admin/scim-tokens/:id', async (req, reply) => {
        requireOrgAdmin(req);
        await revokeScimToken(req, (req.params as { id: string }).id);
        return reply.status(204).send();
    });

    // OIDC failures land on the login page with a code it has copy for; the
    // reason goes to the log, never the URL.
    const toLogin = (err: unknown, req: Req): string => {
        const code = err instanceof SsoLoginError ? err.code : 'oidc_failed';
        req.log.warn({ reason: err instanceof Error ? err.message : String(err), code }, '[auth] OIDC login failed');
        return `/login?error=${code}`;
    };

    app.get('/api/auth/oidc/start', async (req, reply) => {
        try {
            const { redirect, cookie } = await startOidcLogin();
            return reply.header('set-cookie', cookie).redirect(redirect);
        } catch (err) {
            return reply.redirect(toLogin(err, req));
        }
    });

    app.get('/api/auth/oidc/callback', async (req, reply) => {
        try {
            const current = new URL(req.url, publicOrigin());
            const { session } = await finishOidcLogin(current, readCookie(req.headers['cookie'], OIDC_FLOW_COOKIE), requestMeta(req));
            return reply
                .header('set-cookie', [sessionCookie(session.token, session.expires_at), clearFlowCookie()])
                .redirect('/');
        } catch (err) {
            return reply.header('set-cookie', clearFlowCookie()).redirect(toLogin(err, req));
        }
    });
}
