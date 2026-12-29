// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A minimal OpenID Provider for the OIDC integration test ("the
// OIDC flow is covered by an integration test against a mock issuer").
// Discovery, JWKS, and a token endpoint that enforces PKCE (S256), the client
// secret and one-time codes, returning an RS256-signed ID token. A userinfo
// endpoint answers for the access token a code was exchanged for.

import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface IMockIssuer {
    issuer: string;
    clientId: string;
    clientSecret: string;
    /**
     * Bind `code` to the PKCE challenge + nonce the RP sent, and the claims to
     * issue. `userinfo` is what GET /userinfo answers for the token (default
     * `{ sub }`); `'error'` makes it answer 500.
     */
    registerCode(code: string, opts: ICodeEntry): void;
    /** How many times GET /userinfo was called. */
    readonly userinfoCalls: number;
    close(): Promise<void>;
}

interface ICodeEntry {
    challenge: string;
    nonce: string;
    claims: Record<string, unknown>;
    userinfo?: Record<string, unknown> | 'error';
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export async function startMockIssuer(): Promise<IMockIssuer> {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const kid = randomBytes(4).toString('hex');
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
    const clientId = 'atlas-test';
    const clientSecret = 'mock-client-secret';
    const codes = new Map<string, ICodeEntry>();
    const tokens = new Map<string, ICodeEntry>();
    let userinfoCalls = 0;
    let issuer = '';

    const idToken = (claims: Record<string, unknown>, nonce: string): string => {
        const now = Math.floor(Date.now() / 1000);
        const head = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
        const body = b64url(JSON.stringify({ iss: issuer, aud: clientId, iat: now, exp: now + 300, nonce, ...claims }));
        return `${head}.${body}.${b64url(sign('sha256', Buffer.from(`${head}.${body}`), privateKey))}`;
    };

    const server: Server = createServer((req, res) => {
        const json = (status: number, payload: unknown) => {
            res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify(payload));
        };
        const url = new URL(req.url ?? '/', issuer);
        if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
            return json(200, {
                issuer,
                authorization_endpoint: `${issuer}/authorize`,
                token_endpoint: `${issuer}/token`,
                jwks_uri: `${issuer}/jwks`,
                userinfo_endpoint: `${issuer}/userinfo`,
                response_types_supported: ['code'],
                subject_types_supported: ['public'],
                id_token_signing_alg_values_supported: ['RS256'],
                code_challenge_methods_supported: ['S256'],
                token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
            });
        }
        if (req.method === 'GET' && url.pathname === '/jwks') return json(200, { keys: [jwk] });
        if (req.method === 'GET' && url.pathname === '/userinfo') {
            userinfoCalls++;
            const auth = req.headers['authorization'] ?? '';
            const entry = auth.startsWith('Bearer ') ? tokens.get(auth.slice(7)) : undefined;
            if (!entry) return json(401, { error: 'invalid_token' });
            if (entry.userinfo === 'error') return json(500, { error: 'server_error' });
            return json(200, entry.userinfo ?? { sub: entry.claims['sub'] });
        }
        if (req.method === 'POST' && url.pathname === '/token') {
            let raw = '';
            req.on('data', (c: Buffer) => (raw += c.toString()));
            req.on('end', () => {
                const form = new URLSearchParams(raw);
                const basic = req.headers['authorization'];
                const [id, secret] = basic?.startsWith('Basic ')
                    ? Buffer.from(basic.slice(6), 'base64').toString().split(':').map(decodeURIComponent)
                    : [form.get('client_id'), form.get('client_secret')];
                if (id !== clientId || secret !== clientSecret) return json(401, { error: 'invalid_client' });
                const code = form.get('code') ?? '';
                const entry = codes.get(code);
                codes.delete(code);
                const verifier = form.get('code_verifier') ?? '';
                const challenge = createHash('sha256').update(verifier).digest('base64url');
                if (form.get('grant_type') !== 'authorization_code' || !entry || entry.challenge !== challenge) {
                    return json(400, { error: 'invalid_grant' });
                }
                const accessToken = randomBytes(16).toString('hex');
                tokens.set(accessToken, entry);
                return json(200, {
                    access_token: accessToken,
                    token_type: 'Bearer',
                    expires_in: 300,
                    id_token: idToken(entry.claims, entry.nonce),
                });
            });
            return;
        }
        json(404, { error: 'not_found' });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    return {
        issuer,
        clientId,
        clientSecret,
        registerCode: (code, opts) => codes.set(code, opts),
        get userinfoCalls() {
            return userinfoCalls;
        },
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}
