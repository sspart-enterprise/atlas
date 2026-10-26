import { createHash, randomBytes } from 'node:crypto';
import { db } from '../db/kysely-client.js';
import type { UserRow } from './users.js';

// Spec §3.2: server-side sessions, 12 h idle timeout, 7 d max.
export const SESSION_COOKIE = 'atlas_session';
export const SESSION_IDLE_MS = 12 * 3600_000;
export const SESSION_MAX_MS = 7 * 86_400_000;
// Writing last_seen_at on every request would turn each GET into a write.
const TOUCH_EVERY_MS = 60_000;

function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

export async function createSession(
    userId: string,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ token: string; expires_at: Date }> {
    const token = randomBytes(32).toString('base64url');
    const expires_at = new Date(Date.now() + SESSION_MAX_MS);
    await db
        .insertInto('sessions')
        .values({
            id_hash: hashToken(token),
            user_id: userId,
            expires_at: expires_at.toISOString(),
            ip: meta.ip,
            user_agent: meta.user_agent?.slice(0, 500) ?? null,
        })
        .execute();
    return { token, expires_at };
}

/** The session's user, or null (and the row deleted) when it has expired. */
export async function resolveSession(token: string): Promise<UserRow | null> {
    const idHash = hashToken(token);
    const row = await db
        .selectFrom('sessions as s')
        .innerJoin('users as u', 'u.id', 's.user_id')
        .selectAll('u')
        .select(['s.last_seen_at as session_last_seen_at', 's.expires_at as session_expires_at'])
        .where('s.id_hash', '=', idHash)
        .executeTakeFirst();
    if (!row) return null;
    const now = Date.now();
    const lastSeen = new Date(row.session_last_seen_at).getTime();
    if (now >= new Date(row.session_expires_at).getTime() || now - lastSeen > SESSION_IDLE_MS) {
        await db.deleteFrom('sessions').where('id_hash', '=', idHash).execute();
        return null;
    }
    if (row.status !== 'active') return null;
    if (now - lastSeen > TOUCH_EVERY_MS) {
        await db.updateTable('sessions').set({ last_seen_at: new Date(now).toISOString() }).where('id_hash', '=', idHash).execute();
    }
    const { session_last_seen_at: _a, session_expires_at: _b, ...user } = row;
    return user;
}

export async function deleteSession(token: string): Promise<void> {
    await db.deleteFrom('sessions').where('id_hash', '=', hashToken(token)).execute();
}

export async function deleteUserSessions(userId: string): Promise<void> {
    await db.deleteFrom('sessions').where('user_id', '=', userId).execute();
}

export function sessionCookie(token: string, expires: Date): string {
    return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Expires=${expires.toUTCString()}`;
}

export function clearSessionCookie(): string {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function readCookie(header: string | undefined, name: string): string | null {
    if (!header) return null;
    for (const part of header.split(';')) {
        const eq = part.indexOf('=');
        if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
    }
    return null;
}
