// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createPublicKey, verify, type JsonWebKeyInput } from 'node:crypto';
import { testApiBase } from '../git-providers/host-env.js';

// ADR 0055 — every call Teams makes to /api/teams/messages carries a Bot
// Framework JWT. It is checked here with node:crypto against Microsoft's
// published keys: RS256, issuer api.botframework.com, audience = our app id,
// within its lifetime (5 minutes' skew), and its `serviceurl` claim naming the
// URL the activity asks us to reply to, so a forged activity cannot point
// Atlas's replies (and its bot token) at another host.

const ISSUER = 'https://api.botframework.com';
const SKEW_SECS = 300;
const KEYS_TTL_MS = 60 * 60 * 1000;

export function botOpenIdUrl(): string {
    return testApiBase('ATLAS_TEAMS_OPENID_URL', 'http://127.0.0.1:6085/v1/.well-known/openidconfiguration') ?? 'https://login.botframework.com/v1/.well-known/openidconfiguration';
}

type IJwk = JsonWebKeyInput['key'] & { kid?: string; endorsements?: string[] };

let keys: { at: number; list: IJwk[] } | null = null;

async function signingKeys(refresh: boolean): Promise<IJwk[]> {
    if (keys && !refresh && Date.now() - keys.at < KEYS_TTL_MS) return keys.list;
    const meta = (await (await fetch(botOpenIdUrl(), { signal: AbortSignal.timeout(10_000) })).json()) as { jwks_uri: string };
    const jwks = (await (await fetch(meta.jwks_uri, { signal: AbortSignal.timeout(10_000) })).json()) as { keys: IJwk[] };
    keys = { at: Date.now(), list: jwks.keys };
    return keys.list;
}

/** Tests rotate keys between cases. */
export function forgetBotKeysForTests(): void {
    keys = null;
}

const part = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Record<string, unknown>;

/** True when `authorization` is a valid Bot Framework token for `appId` and `serviceUrl`. */
export async function verifyBotToken(authorization: string | undefined, appId: string, serviceUrl: string): Promise<boolean> {
    if (!authorization?.startsWith('Bearer ')) return false;
    const [h, p, s] = authorization.slice(7).trim().split('.');
    if (!h || !p || !s) return false;
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
        header = part(h);
        claims = part(p);
    } catch {
        return false;
    }
    if (header['alg'] !== 'RS256' || typeof header['kid'] !== 'string') return false;
    // An unknown key id may be a rotation: fetch the keys again once.
    let jwk = (await signingKeys(false)).find((k) => k.kid === header['kid']);
    jwk ??= (await signingKeys(true)).find((k) => k.kid === header['kid']);
    if (!jwk) return false;
    if (jwk.endorsements && !jwk.endorsements.includes('msteams')) return false;
    const { kid: _kid, endorsements: _e, ...key } = jwk;
    const ok = verify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(s, 'base64url'));
    if (!ok) return false;
    const now = Date.now() / 1000;
    return (
        claims['iss'] === ISSUER &&
        claims['aud'] === appId &&
        typeof claims['exp'] === 'number' &&
        claims['exp'] + SKEW_SECS > now &&
        (typeof claims['nbf'] !== 'number' || claims['nbf'] - SKEW_SECS <= now) &&
        typeof claims['serviceurl'] === 'string' &&
        claims['serviceurl'].replace(/\/+$/, '') === serviceUrl.replace(/\/+$/, '')
    );
}
