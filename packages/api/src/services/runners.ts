import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { IRunner, IRunnerConnectRequest, IRunnerDeviceCode, IRunnerDeviceToken, IRunnerJob, UpdateRunnerInput } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { writeAudit } from './audit.js';
import { publicOrigin } from './principal.js';

// Device-code registration. Pending codes live in memory with a
// 10-minute TTL: a restart only means running `configure` again.

export const DEVICE_CODE_TTL_MS = 10 * 60_000;
const POLL_INTERVAL_S = 3;
// No 0/O/1/I: the user reads the code off one screen and types it into another.
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TOKEN_PREFIX = 'atrn_';

interface IPendingCode {
    device_code: string;
    user_code: string;
    name: string;
    hostname: string | null;
    os: string | null;
    expires: number;
    answer: IRunnerDeviceToken;
}

const byDevice = new Map<string, IPendingCode>();
const byUser = new Map<string, IPendingCode>();

function sweep(now = Date.now()): void {
    for (const p of byDevice.values()) {
        if (p.expires <= now) {
            byDevice.delete(p.device_code);
            byUser.delete(p.user_code);
        }
    }
}

function userCode(): string {
    const pick = () => Array.from({ length: 4 }, () => USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)]).join('');
    return `${pick()}-${pick()}`;
}

function normalizeUserCode(code: string): string {
    const raw = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    return raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}

export function hashRunnerToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

export function isRunnerToken(token: string): boolean {
    return token.startsWith(TOKEN_PREFIX);
}

export function createDeviceCode(input: { name: string; hostname?: string | undefined; os?: string | undefined }): IRunnerDeviceCode {
    sweep();
    let code = userCode();
    while (byUser.has(code)) code = userCode();
    const pending: IPendingCode = {
        device_code: randomBytes(32).toString('base64url'),
        user_code: code,
        name: input.name,
        hostname: input.hostname ?? null,
        os: input.os ?? null,
        expires: Date.now() + DEVICE_CODE_TTL_MS,
        answer: { status: 'pending' },
    };
    byDevice.set(pending.device_code, pending);
    byUser.set(pending.user_code, pending);
    return {
        device_code: pending.device_code,
        user_code: pending.user_code,
        verification_url: `${publicOrigin()}/runners/connect?code=${encodeURIComponent(pending.user_code)}`,
        expires_in: DEVICE_CODE_TTL_MS / 1000,
        interval: POLL_INTERVAL_S,
    };
}

/** The runner's poll. An approved token is handed out once, then the code is gone. */
export function pollDeviceCode(deviceCode: string): IRunnerDeviceToken {
    sweep();
    const pending = byDevice.get(deviceCode);
    if (!pending) return { status: 'expired' };
    if (pending.answer.status !== 'pending') {
        byDevice.delete(pending.device_code);
        byUser.delete(pending.user_code);
    }
    return pending.answer;
}

export function connectRequest(code: string): IRunnerConnectRequest | null {
    sweep();
    const pending = byUser.get(normalizeUserCode(code));
    if (!pending || pending.answer.status !== 'pending') return null;
    return { user_code: pending.user_code, name: pending.name, hostname: pending.hostname, os: pending.os };
}

/**
 * The signed-in user approves the code their runner printed. Re-configuring a
 * name the user already has rotates that runner's token (and un-revokes it):
 * one configured name is one runner. With `shared` (an org admin, checked by
 * the route) the runner has no owner and the same rule applies among shared
 * runners.
 */
export async function approveDeviceCode(
    code: string,
    userId: string,
    approve: boolean,
    ip: string | null,
    shared: { labels: string[] } | null = null,
): Promise<{ runner_id: string } | null> {
    sweep();
    const pending = byUser.get(normalizeUserCode(code));
    if (!pending || pending.answer.status !== 'pending') return null;
    if (!approve) {
        pending.answer = { status: 'denied' };
        return null;
    }
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const ownerId = shared ? null : userId;
    const existing = await db
        .selectFrom('runners')
        .select('id')
        .where((eb) => (ownerId ? eb('user_id', '=', ownerId) : eb('user_id', 'is', null)))
        .where('name', '=', pending.name)
        .executeTakeFirst();
    const runnerId = existing?.id ?? randomUUID();
    const labels = shared ? { labels: shared.labels } : {};
    if (existing) {
        // Re-registering a shared name (lost volume, moved host) without labels keeps the ones set in Admin → Runners.
        const relabel = shared && shared.labels.length > 0 ? labels : {};
        await db
            .updateTable('runners')
            .set({ token_hash: hashRunnerToken(token), revoked_at: null, hostname: pending.hostname, os: pending.os, ...relabel })
            .where('id', '=', runnerId)
            .execute();
        // The name was re-configured elsewhere: the process on the old token must not keep its socket.
        // Dynamic import: runner-rpc → principal → runners is a cycle.
        const { disconnectRunner } = await import('./runner-rpc.js');
        disconnectRunner(runnerId, 'revoked');
    } else {
        try {
            await db
                .insertInto('runners')
                .values({ id: runnerId, user_id: ownerId, name: pending.name, hostname: pending.hostname, os: pending.os, token_hash: hashRunnerToken(token), ...labels })
                .execute();
        } catch (err) {
            // Two approvals of one name raced; the code stays pending, so approving it again rotates the winner.
            if ((err as { code?: string }).code === '23505') throw new ApiError('conflict', `A runner named "${pending.name}" was just registered. Approve again.`, 409);
            throw err;
        }
    }
    const detail = shared ? { name: pending.name, shared: true, labels: shared.labels } : { name: pending.name };
    await writeAudit({ user_id: userId, action: 'runner.register', target_type: 'runner', target_id: runnerId, detail, ip });
    pending.answer = { status: 'approved', runner_id: runnerId, token, name: pending.name };
    return { runner_id: runnerId };
}

export interface RunnerRow {
    id: string;
    user_id: string | null;
    name: string;
    max_parallel_jobs: number;
}

/**
 * The runner behind a bearer token: not revoked, and its user still active. A
 * shared (owner-less) runner depends on no user: deactivating the admin who
 * approved it leaves it working.
 */
export async function runnerByToken(token: string): Promise<RunnerRow | null> {
    if (!isRunnerToken(token)) return null;
    const row = await db
        .selectFrom('runners as r')
        .leftJoin('users as u', 'u.id', 'r.user_id')
        .select(['r.id', 'r.user_id', 'r.name', 'r.max_parallel_jobs'])
        .where('r.token_hash', '=', hashRunnerToken(token))
        .where('r.revoked_at', 'is', null)
        .where((eb) => eb.or([eb('r.user_id', 'is', null), eb('u.status', '=', 'active')]))
        .executeTakeFirst();
    return row ?? null;
}

const LIVE_JOB_STATUSES = ['queued', 'sent', 'running'] as const;

export async function listRunners(filter: { userId?: string; id?: string } = {}): Promise<IRunner[]> {
    let q = db
        .selectFrom('runners as r')
        .leftJoin('users as u', 'u.id', 'r.user_id')
        .select([
            'r.id', 'r.user_id', 'u.display_name as user_display_name', 'r.labels', 'r.name', 'r.hostname', 'r.os', 'r.version',
            'r.capabilities', 'r.workspace_path', 'r.max_parallel_jobs', 'r.status', 'r.last_seen_at', 'r.revoked_at', 'r.created_at',
        ])
        .orderBy('r.created_at', 'asc');
    if (filter.userId) q = q.where('r.user_id', '=', filter.userId);
    if (filter.id) q = q.where('r.id', '=', filter.id);
    const rows = await q.execute();
    if (rows.length === 0) return [];
    const jobs = await db
        .selectFrom('runner_jobs')
        .select(['id', 'runner_id', 'type', 'status', 'workflow_run_id', 'agent_run_id', 'created_at', 'started_at', 'finished_at'])
        .where('runner_id', 'in', rows.map((r) => r.id))
        .where('status', 'in', [...LIVE_JOB_STATUSES])
        .orderBy('created_at', 'asc')
        .execute();
    const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : (v as string | null));
    return rows.map((r) => ({
        ...r,
        last_seen_at: iso(r.last_seen_at),
        revoked_at: iso(r.revoked_at),
        created_at: iso(r.created_at) ?? '',
        live_jobs: jobs
            .filter((j) => j.runner_id === r.id)
            .map((j): IRunnerJob => ({ ...j, created_at: iso(j.created_at) ?? '', started_at: iso(j.started_at), finished_at: iso(j.finished_at) })),
    }));
}

/** Admin → Runners: labels and Tasks at once. Audits each changed field as `{ from, to }`. */
export async function updateRunner(id: string, patch: UpdateRunnerInput, actorUserId: string, ip: string | null): Promise<IRunner> {
    const before = await db.selectFrom('runners').select(['labels', 'max_parallel_jobs']).where('id', '=', id).executeTakeFirst();
    if (!before) throw new ApiError('not_found', 'Runner not found', 404);
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    if (patch.labels && JSON.stringify(patch.labels) !== JSON.stringify(before.labels)) changed['labels'] = { from: before.labels, to: patch.labels };
    if (patch.max_parallel_jobs !== undefined && patch.max_parallel_jobs !== before.max_parallel_jobs) {
        changed['max_parallel_jobs'] = { from: before.max_parallel_jobs, to: patch.max_parallel_jobs };
    }
    if (Object.keys(changed).length > 0) {
        await db.updateTable('runners').set(patch).where('id', '=', id).execute();
        await writeAudit({ user_id: actorUserId, action: 'runner.update', target_type: 'runner', target_id: id, detail: changed, ip });
        // More slots or a new label can start a Task that was waiting.
        const { kickWorkflowDispatch } = await import('./workflow-engine.js');
        void kickWorkflowDispatch('runner_updated');
    }
    const [row] = await listRunners({ id });
    if (!row) throw new ApiError('not_found', 'Runner not found', 404);
    return row;
}

/** Revoke: the token stops working and a live connection is closed (My runners → Revoke). */
export async function revokeRunner(id: string, actorUserId: string | null, ip: string | null): Promise<boolean> {
    const updated = await db
        .updateTable('runners')
        .set({ revoked_at: new Date().toISOString(), status: 'offline' })
        .where('id', '=', id)
        .where('revoked_at', 'is', null)
        .executeTakeFirst();
    if (Number(updated.numUpdatedRows ?? 0) === 0) return false;
    const { disconnectRunner } = await import('./runner-rpc.js');
    disconnectRunner(id, 'revoked');
    await writeAudit({ user_id: actorUserId, action: 'runner.revoke', target_type: 'runner', target_id: id, ip });
    return true;
}

/** Deactivating a user revokes their runners. */
export async function revokeRunnersOf(userId: string, actorUserId: string | null): Promise<void> {
    const rows = await db.selectFrom('runners').select('id').where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
    for (const r of rows) await revokeRunner(r.id, actorUserId, null);
}

/** Test hook: forget every pending device code. */
export function resetDeviceCodes(): void {
    byDevice.clear();
    byUser.clear();
}
