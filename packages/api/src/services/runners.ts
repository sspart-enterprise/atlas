// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Req } from '../http/app.js';
import type { IRunner, IRunnerCheckoutInfo, IRunnerConnectRequest, IRunnerDetail, IRunnerDeviceCode, IRunnerDeviceToken, IRunnerJob, IRunnerRecentRun, UpdateRunnerInput, WorkflowRunStatus } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { isoAt } from '../utils/iso.js';
import { auditFrom, writeAudit } from './audit.js';
import { decrypt, encrypt } from './crypto.js';
import { publicOrigin } from './principal.js';
import { normalizeCapabilities } from './runner-capabilities.js';

// Device-code registration. Pending codes live in Postgres (every replica
// sees them) with a 10-minute TTL. The row keeps the hash of the device code
// and the pending state encrypted; only the user code and expiry are in clear.

export const DEVICE_CODE_TTL_MS = 10 * 60_000;
const POLL_INTERVAL_S = 3;
// No 0/O/1/I: the user reads the code off one screen and types it into another.
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TOKEN_PREFIX = 'atrn_';
const MAX_USER_CODE_TRIES = 5;

interface IPendingCode {
    user_code: string;
    name: string;
    hostname: string | null;
    os: string | null;
    answer: IRunnerDeviceToken;
}

const now = (): Date => new Date(Date.now());

async function sweep(): Promise<void> {
    await db.deleteFrom('runner_device_codes').where('expires_at', '<=', now()).execute();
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

export async function createDeviceCode(input: { name: string; hostname?: string | undefined; os?: string | undefined }): Promise<IRunnerDeviceCode> {
    await sweep();
    const deviceCode = randomBytes(32).toString('base64url');
    for (let attempt = 1; ; attempt++) {
        const pending: IPendingCode = {
            user_code: userCode(),
            name: input.name,
            hostname: input.hostname ?? null,
            os: input.os ?? null,
            answer: { status: 'pending' },
        };
        try {
            await db
                .insertInto('runner_device_codes')
                .values({
                    device_code_hash: hashRunnerToken(deviceCode),
                    user_code: pending.user_code,
                    pending_enc: encrypt(JSON.stringify(pending)),
                    expires_at: new Date(Date.now() + DEVICE_CODE_TTL_MS).toISOString(),
                })
                .execute();
        } catch (err) {
            if ((err as { code?: string }).code === '23505' && attempt < MAX_USER_CODE_TRIES) continue;
            throw err;
        }
        return {
            device_code: deviceCode,
            user_code: pending.user_code,
            verification_url: `${publicOrigin()}/runners/connect?code=${encodeURIComponent(pending.user_code)}`,
            expires_in: DEVICE_CODE_TTL_MS / 1000,
            interval: POLL_INTERVAL_S,
        };
    }
}

/** The runner's poll. An answer is handed out once: the row is deleted in the same statement that returns it. */
export async function pollDeviceCode(deviceCode: string): Promise<IRunnerDeviceToken> {
    const hash = hashRunnerToken(deviceCode);
    const row = await db.selectFrom('runner_device_codes').select('pending_enc').where('device_code_hash', '=', hash).where('expires_at', '>', now()).executeTakeFirst();
    if (!row) return { status: 'expired' };
    const pending = JSON.parse(decrypt(row.pending_enc)) as IPendingCode;
    if (pending.answer.status === 'pending') return pending.answer;
    const taken = await db.deleteFrom('runner_device_codes').where('device_code_hash', '=', hash).where('expires_at', '>', now()).returning('pending_enc').executeTakeFirst();
    return taken ? (JSON.parse(decrypt(taken.pending_enc)) as IPendingCode).answer : { status: 'expired' };
}

export async function connectRequest(code: string): Promise<IRunnerConnectRequest | null> {
    const row = await db
        .selectFrom('runner_device_codes')
        .select('pending_enc')
        .where('user_code', '=', normalizeUserCode(code))
        .where('expires_at', '>', now())
        .executeTakeFirst();
    if (!row) return null;
    const pending = JSON.parse(decrypt(row.pending_enc)) as IPendingCode;
    if (pending.answer.status !== 'pending') return null;
    return { user_code: pending.user_code, name: pending.name, hostname: pending.hostname, os: pending.os };
}

/**
 * The signed-in user approves the code their runner printed. Re-configuring a
 * name the user already has rotates that runner's token (and un-revokes it):
 * one configured name is one runner. With `shared` (an org admin, checked by
 * the route) the runner has no owner and the same rule applies among shared
 * runners. A runner that is online is never rotated: anyone can start a flow
 * with its name, and approving that code must not silently hand its identity
 * to another machine (409; stop it first, or pick another name).
 */
export async function approveDeviceCode(
    code: string,
    userId: string,
    approve: boolean,
    ip: string | null,
    shared: { labels: string[] } | null = null,
): Promise<{ runner_id: string } | null> {
    const userCodeKey = normalizeUserCode(code);
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const ownerId = shared ? null : userId;
    // The row is locked for the whole transaction: two approvals cannot both mint a token.
    const result = await db.transaction().execute(async (trx) => {
        const row = await trx
            .selectFrom('runner_device_codes')
            .select('pending_enc')
            .where('user_code', '=', userCodeKey)
            .where('expires_at', '>', now())
            .forUpdate()
            .executeTakeFirst();
        if (!row) return null;
        const pending = JSON.parse(decrypt(row.pending_enc)) as IPendingCode;
        if (pending.answer.status !== 'pending') return null;
        const save = (answer: IRunnerDeviceToken) =>
            trx.updateTable('runner_device_codes').set({ pending_enc: encrypt(JSON.stringify({ ...pending, answer })) }).where('user_code', '=', userCodeKey).execute();
        if (!approve) {
            await save({ status: 'denied' });
            return null;
        }
        const existing = await trx
            .selectFrom('runners')
            .select(['id', 'status', 'revoked_at'])
            .where((eb) => (ownerId ? eb('user_id', '=', ownerId) : eb('user_id', 'is', null)))
            .where('name', '=', pending.name)
            .executeTakeFirst();
        if (existing && existing.status === 'online' && existing.revoked_at === null) {
            throw new ApiError('conflict', `The runner "${pending.name}" is connected right now. Stop it first, or configure this machine with another name.`, 409);
        }
        const runnerId = existing?.id ?? randomUUID();
        const labels = shared ? { labels: shared.labels } : {};
        if (existing) {
            // Re-registering a shared name (lost volume, moved host) without labels keeps the ones set in Admin → Runners.
            const relabel = shared && shared.labels.length > 0 ? labels : {};
            await trx
                .updateTable('runners')
                .set({ token_hash: hashRunnerToken(token), revoked_at: null, hostname: pending.hostname, os: pending.os, ...relabel })
                .where('id', '=', runnerId)
                .execute();
        } else {
            try {
                await trx
                    .insertInto('runners')
                    .values({ id: runnerId, user_id: ownerId, name: pending.name, hostname: pending.hostname, os: pending.os, token_hash: hashRunnerToken(token), ...labels })
                    .execute();
            } catch (err) {
                // Two approvals of one name raced; the code stays pending, so approving it again rotates the winner.
                if ((err as { code?: string }).code === '23505') throw new ApiError('conflict', `A runner named "${pending.name}" was just registered. Approve again.`, 409);
                throw err;
            }
        }
        await save({ status: 'approved', runner_id: runnerId, token, name: pending.name });
        return { runnerId, name: pending.name, rotated: Boolean(existing) };
    });
    if (!result) return null;
    if (result.rotated) {
        // The name was re-configured elsewhere: the process on the old token must not keep its socket.
        // Dynamic import: runner-rpc → principal → runners is a cycle.
        const { disconnectRunner } = await import('./runner-rpc.js');
        disconnectRunner(result.runnerId, 'revoked');
    }
    const detail = shared ? { name: result.name, shared: true, labels: shared.labels } : { name: result.name };
    await writeAudit({ user_id: userId, action: 'runner.register', target_type: 'runner', target_id: result.runnerId, detail, ip });
    return { runner_id: result.runnerId };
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
        capabilities: normalizeCapabilities(r.capabilities),
        last_seen_at: iso(r.last_seen_at),
        revoked_at: iso(r.revoked_at),
        created_at: isoAt(r.created_at),
        live_jobs: jobs
            .filter((j) => j.runner_id === r.id)
            .map((j): IRunnerJob => ({ ...j, created_at: isoAt(j.created_at), started_at: iso(j.started_at), finished_at: iso(j.finished_at) })),
    }));
}

/** The Runner page: the runner, its clones and its last 10 runs, only in projects `visible` (null = all) holds. */
/** `viewerId`: the caller, whose own project-less (org-level) runs on this runner still show (review M13). */
export async function getRunnerDetail(id: string, visible: readonly string[] | null, viewerId: string | null = null): Promise<IRunnerDetail> {
    const [runner] = await listRunners({ id });
    if (!runner) throw new ApiError('not_found', 'Runner not found', 404);
    let checkoutsQ = db
        .selectFrom('runner_checkouts as c')
        .innerJoin('project_repos as pr', 'pr.id', 'c.repo_id')
        .innerJoin('projects as p', 'p.id', 'pr.project_id')
        .select(['c.repo_id', 'pr.name as repo_name', 'p.id as project_id', 'p.name as project_name', 'c.path', 'c.clone_status', 'c.last_fetch_at'])
        .where('c.runner_id', '=', id)
        .orderBy('p.name')
        .orderBy('pr.name');
    let runsQ = db
        .selectFrom('workflow_runs as w')
        .innerJoin('workflows as wf', 'wf.id', 'w.workflow_id')
        .leftJoin('items as i', 'i.id', 'w.item_id')
        .select(['w.id', 'w.workflow_id', 'wf.name as workflow_name', 'w.item_id', 'i.type as item_type', 'i.title as item_title', 'w.status', 'w.started_at', 'w.finished_at'])
        .where('w.runner_id', '=', id)
        .orderBy('w.started_at', 'desc')
        .limit(10);
    if (visible) {
        checkoutsQ = checkoutsQ.where((eb) => (visible.length > 0 ? eb('p.id', 'in', visible) : eb.val(false)));
        runsQ = runsQ.where((eb) =>
            eb.or([
                ...(visible.length > 0 ? [eb('w.project_id', 'in', visible)] : []),
                ...(viewerId ? [eb.and([eb('w.project_id', 'is', null), eb('w.started_by_user_id', '=', viewerId)])] : []),
                eb.val(false),
            ]),
        );
    }
    const [checkouts, runs] = await Promise.all([checkoutsQ.execute(), runsQ.execute()]);
    const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : (v as string | null));
    return {
        ...runner,
        checkouts: checkouts.map((c): IRunnerCheckoutInfo => ({ ...c, last_fetch_at: iso(c.last_fetch_at) })),
        recent_runs: runs.map(
            (r): IRunnerRecentRun => ({
                ...r,
                item_title: r.item_title ?? null,
                item_type: r.item_type ?? null,
                status: r.status as WorkflowRunStatus,
                started_at: isoAt(r.started_at),
                finished_at: iso(r.finished_at),
            }),
        ),
    };
}

/** Re-check: the runner re-reads its env file and probes again; its answer lands on the row (`capabilities` frame). */
export async function probeRunner(id: string): Promise<void> {
    // Dynamic: runner-rpc → principal → runners is a cycle.
    const { sendToRunner } = await import('./runner-rpc.js');
    if (!sendToRunner(id, { type: 'probe' })) {
        const { runnerOfflineError } = await import('./runner-exec.js');
        throw await runnerOfflineError(id);
    }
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
/** With `req`, audited as that request's principal (a SCIM deactivation is marked `via: 'scim'`). */
export async function revokeRunner(id: string, actorUserId: string | null, ip: string | null, req?: Req): Promise<boolean> {
    const updated = await db
        .updateTable('runners')
        .set({ revoked_at: new Date().toISOString(), status: 'offline' })
        .where('id', '=', id)
        .where('revoked_at', 'is', null)
        .executeTakeFirst();
    if (Number(updated.numUpdatedRows ?? 0) === 0) return false;
    const { disconnectRunner } = await import('./runner-rpc.js');
    disconnectRunner(id, 'revoked');
    if (req) await auditFrom(req, 'runner.revoke', { type: 'runner', id });
    else await writeAudit({ user_id: actorUserId, action: 'runner.revoke', target_type: 'runner', target_id: id, ip });
    return true;
}

/** Deactivating a user revokes their runners. */
export async function revokeRunnersOf(userId: string, req: Req): Promise<void> {
    const rows = await db.selectFrom('runners').select('id').where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
    for (const r of rows) await revokeRunner(r.id, null, null, req);
}
