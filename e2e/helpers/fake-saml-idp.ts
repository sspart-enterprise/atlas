// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { makeSamlIdp, readAuthnRequest } from '../../packages/api/tests/_mock-saml.js';
import { FAKE_SAML_IDP_PORT } from './api.js';

// A SAML IdP for the e2e stack (Wave 7, F2: port 6097), built on the api tests'
// signing fake. GET /sso?SAMLRequest=… (HTTP-Redirect) reads the AuthnRequest
// and answers a page whose form auto-posts a SAMLResponse signed for that
// request ID, with audience, recipient and destination taken from the request,
// to the ACS. Whoever `user` names at that moment is the person signed in.

export interface SamlUser {
    nameId: string;
    email: string;
    name: string;
    groups: string[];
}

export interface FakeSamlIdp {
    metadataXml: string;
    /** The person the next sign-in asserts. */
    user: SamlUser;
    close(): Promise<void>;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export async function startFakeSamlIdp(user: SamlUser): Promise<FakeSamlIdp> {
    const base = `http://127.0.0.1:${FAKE_SAML_IDP_PORT}`;
    const idp = makeSamlIdp({ entityId: `${base}/saml`, ssoUrl: `${base}/sso`, cn: 'fake-saml-idp.e2e' });
    const handle: FakeSamlIdp = {
        metadataXml: idp.oktaMetadata(),
        user,
        close: () => new Promise<void>((r) => server.close(() => r())),
    };
    const server = http.createServer((req, res) => {
        if (req.method !== 'GET' || !req.url?.startsWith('/sso?')) {
            res.writeHead(404).end();
            return;
        }
        const authn = readAuthnRequest(`${base}${req.url}`);
        const u = handle.user;
        const signed = idp.response({
            inResponseTo: authn.id,
            nameId: u.nameId,
            attributes: { email: u.email, displayName: u.name, groups: u.groups },
            audience: authn.issuer,
            recipient: authn.acs,
            destination: authn.acs,
        });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(
            `<!doctype html><html><body><form method="post" action="${esc(authn.acs)}">` +
                `<input type="hidden" name="SAMLResponse" value="${esc(signed.b64)}"></form>` +
                `<script>document.forms[0].submit()</script></body></html>`,
        );
    });
    // Close idle keep-alive sockets with the server, so the next spec can listen at once.
    server.keepAliveTimeout = 1;
    await new Promise<void>((r) => server.listen(FAKE_SAML_IDP_PORT, '127.0.0.1', () => r()));
    return handle;
}
