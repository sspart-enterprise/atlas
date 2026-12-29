// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App, Req } from '../http/app.js';
import { finishSamlLogin, startSamlLogin } from '../services/saml.js';
import { SAML_FLOW_COOKIE, samlFlowClearCookie, samlFlowSetCookie } from '../services/saml-cache.js';
import { spMetadataXml } from '../services/saml-metadata.js';
import { readCookie, sessionCookie } from '../services/sessions.js';
import { SsoLoginError } from '../services/sso-provision.js';

// SAML 2.0 sign-in (ADR 0043). All three routes are public (PUBLIC_ROUTES);
// the ACS is also originless, since the IdP's form POST comes from its origin.

function requestMeta(req: Req): { ip: string | null; user_agent: string | null } {
    const ua = req.headers['user-agent'];
    return { ip: req.ip, user_agent: typeof ua === 'string' ? ua : null };
}

// The code goes in the URL, the reason only in the log; never the response itself.
function toLogin(err: unknown, req: Req): string {
    const code = err instanceof SsoLoginError ? err.code : 'sso_failed';
    req.log.warn({ reason: err instanceof Error ? err.message : String(err), code }, '[saml] login failed');
    return `/login?error=${code}`;
}

export async function samlRoutes(app: App) {
    app.get('/api/auth/saml/start', async (req, reply) => {
        try {
            const { url, requestId } = await startSamlLogin();
            return reply.header('set-cookie', samlFlowSetCookie(requestId)).redirect(url);
        } catch (err) {
            return reply.redirect(toLogin(err, req));
        }
    });

    // RelayState is ignored (decision 3): success always lands on `/`, so there is no redirect to abuse.
    app.post('/api/auth/saml/acs', { form: true, bodyLimit: 262_144 }, async (req, reply) => {
        const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, string>) : {};
        try {
            const { session } = await finishSamlLogin(body, readCookie(req.headers['cookie'], SAML_FLOW_COOKIE), requestMeta(req));
            return reply
                .header('set-cookie', [sessionCookie(session.token, session.expires_at), samlFlowClearCookie()])
                .redirect(303, '/');
        } catch (err) {
            return reply.header('set-cookie', samlFlowClearCookie()).redirect(303, toLogin(err, req));
        }
    });

    app.get('/api/auth/saml/metadata', async (_req, reply) => {
        return reply.type('application/samlmetadata+xml').send(spMetadataXml());
    });
}
