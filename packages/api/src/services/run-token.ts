import { createHmac, timingSafeEqual } from 'node:crypto';
import { db } from '../db/kysely-client.js';
import { deriveSubkey } from './crypto.js';
import type { IRunClaims } from './principal.js';

// Spec §3.3 `run` principal: a short-lived token signed by the server and
// handed to one agent run. It pins the agent's identity (no more self-declared
// `x-atlas-agent-id`) and dies with the run. Format: `atr_<b64url json>.<b64url hmac>`.
const PREFIX = 'atr_';
// A ceiling only: the token stops working the moment its run leaves
// queued/in_progress, whatever this says.
export const RUN_TOKEN_TTL_MS = 24 * 3600_000;
const LIVE_RUN_STATUSES = ['queued', 'in_progress'] as const;

function sign(payload: string): string {
    return createHmac('sha256', deriveSubkey('run-token')).update(payload).digest('base64url');
}

export function mintRunToken(claims: Omit<IRunClaims, 'exp'>, ttlMs: number): string {
    const payload = Buffer.from(JSON.stringify({ ...claims, exp: Date.now() + ttlMs })).toString('base64url');
    return `${PREFIX}${payload}.${sign(payload)}`;
}

/** The claims, or null for a forged, expired or dead-run token. */
export async function verifyRunToken(token: string): Promise<IRunClaims | null> {
    if (!token.startsWith(PREFIX)) return null;
    const [payload, sig] = token.slice(PREFIX.length).split('.');
    if (!payload || !sig) return null;
    const expected = Buffer.from(sign(payload));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    let claims: IRunClaims;
    try {
        claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as IRunClaims;
    } catch {
        return null;
    }
    if (typeof claims.exp !== 'number' || claims.exp <= Date.now()) return null;
    const run = await db
        .selectFrom('agent_runs')
        .select('status')
        .where('id', '=', claims.run_id)
        .where('agent_id', '=', claims.agent_id)
        .executeTakeFirst();
    if (!run || !(LIVE_RUN_STATUSES as readonly string[]).includes(run.status)) return null;
    return claims;
}

