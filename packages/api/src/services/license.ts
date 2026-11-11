import { createPublicKey, randomUUID, verify } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import { z } from 'zod';
import type { ILicenseDetail, ILicenseStatus, ILicenseUsageReport, LicenseBanner, LicenseState } from '@atlas/shared';
import { ATLAS_VERSION } from '../config.js';
import { takeRunnersOnlinePeak } from './runner-rpc.js';
import { db } from '../db/kysely-client.js';
import type { DB } from '../db/types.js';
import { ApiError } from '../utils/errors.js';
import { writeAudit } from './audit.js';
import { LICENSE_PUBLIC_KEY_PEM } from './license-key.js';
import { busBroadcast, busHooks, onBus } from './replica-bus.js';

// A licence is `<base64url(payload JSON)>.<base64url(Ed25519 sig)>`,
// signed by the License Portal over the first part's ASCII. It lives in
// `org_settings.license`; the verified payload is cached here (per replica) and
// re-read at boot and after every change (upload, setup, check-in,
// ATLAS_LICENSE). A change made at runtime reloads every replica's cache over
// the replica bus.

type Executor = Kysely<DB> | Transaction<DB>;

const DAY_MS = 86_400_000;
const EXPIRY_WARNING_DAYS = 30;
const GRACE_DAYS = 14;
// No (or an unverifiable) licence: the people already here keep working and
// nobody new gets in. One seat is what /setup needs for its first admin.
const UNLICENSED_SEATS = 1;
const CHECK_IN_INTERVAL_MS = DAY_MS;
const CHECK_IN_TIMEOUT_MS = 15_000;

const LICENSE_READ_ONLY_MESSAGE =
    'License expired: Atlas is read-only. An admin can upload a new license in Admin → License.';

const PayloadSchema = z.object({
    license_id: z.string().min(1),
    customer_name: z.string(),
    org_name: z.string(),
    tier: z.string().min(1),
    seats: z.number().int().positive(),
    features: z.array(z.string()),
    issued_at: z.iso.datetime({ offset: true }),
    expires_at: z.iso.datetime({ offset: true }),
    mode: z.enum(['online', 'offline']),
    install_id: z.string().min(1).optional(),
});

type LicensePayload = z.infer<typeof PayloadSchema>;

export class LicenseError extends Error {}

/** Verify a token against `publicKeyPem` and, when the licence names one, this install. */
export function verifyLicenseToken(token: string, publicKeyPem: string, installId: string | null): LicensePayload {
    const parts = token.trim().split('.');
    const [body, sig] = parts;
    if (parts.length !== 2 || !body || !sig) throw new LicenseError('not a license token');
    let ok = false;
    try {
        ok = verify(null, Buffer.from(body), createPublicKey(publicKeyPem), Buffer.from(sig, 'base64url'));
    } catch {
        ok = false;
    }
    if (!ok) throw new LicenseError('signature does not match');
    let json: unknown;
    try {
        json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
        throw new LicenseError('payload is malformed');
    }
    const parsed = PayloadSchema.safeParse(json);
    if (!parsed.success) throw new LicenseError('payload is malformed');
    if (parsed.data.install_id && parsed.data.install_id !== installId) {
        throw new LicenseError('license was issued for another install');
    }
    return parsed.data;
}

/** Expiry timeline: warning 30 days before, 14 days' grace after, then read-only. */
export function licenseState(payload: LicensePayload | null, now: Date): Exclude<LicenseState, 'invalid'> {
    if (!payload) return 'unlicensed';
    const expires = Date.parse(payload.expires_at);
    const t = now.getTime();
    if (t >= expires + GRACE_DAYS * DAY_MS) return 'read_only';
    if (t >= expires) return 'grace';
    if (t >= expires - EXPIRY_WARNING_DAYS * DAY_MS) return 'expiring';
    return 'valid';
}

let cache: { payload: LicensePayload | null; error: string | null } = { payload: null, error: null };
// Reloads can overlap (a bus message during an upload): only the latest one's read is applied.
let loadGeneration = 0;

function currentState(now: Date): LicenseState {
    return cache.error ? 'invalid' : licenseState(cache.payload, now);
}

export async function installId(ex: Executor = db): Promise<string> {
    await ex
        .updateTable('org_settings')
        .set({ install_id: randomUUID() })
        .where('id', '=', 1)
        .where('install_id', 'is', null)
        .execute();
    const row = await ex.selectFrom('org_settings').select('install_id').where('id', '=', 1).executeTakeFirstOrThrow();
    // Set by the update above when it was null.
    return row.install_id as string;
}

/** Re-read and re-verify the stored licence into the in-memory cache. */
export async function loadLicense(): Promise<void> {
    const gen = ++loadGeneration;
    const row = await db.selectFrom('org_settings').select(['license', 'install_id']).where('id', '=', 1).executeTakeFirstOrThrow();
    if (gen !== loadGeneration) return;
    if (!row.license) {
        cache = { payload: null, error: null };
        return;
    }
    try {
        cache = { payload: verifyLicenseToken(row.license, LICENSE_PUBLIC_KEY_PEM, row.install_id), error: null };
    } catch (err) {
        cache = { payload: null, error: err instanceof Error ? err.message : String(err) };
    }
}

/** After a licence change: reload here, then on every other replica. */
export async function reloadLicenseEverywhere(): Promise<void> {
    await loadLicense();
    busBroadcast({ t: 'license' });
}

/** Called once from main.ts before the bus starts (not at module load: import cycle via replica.ts). */
export function registerLicenseBus(): void {
    onBus('license', () => loadLicense());
    // A change announced while the bus was down is lost: re-read on reconnect.
    busHooks.reconnected.push(() => {
        loadLicense().catch((err: unknown) => console.warn(`[license] reload failed: ${(err as Error).message}`));
    });
}

/**
 * Verify and store a licence; the caller reloads the cache (after its
 * transaction commits). Re-storing the same token is a no-op, so a daily
 * check-in that returns an unchanged licence writes no audit row.
 */
export async function installLicense(
    token: string,
    actor: { user_id: string | null; ip: string | null },
    source: 'upload' | 'setup' | 'check_in' | 'env',
    ex: Executor = db,
): Promise<void> {
    const trimmed = token.trim();
    let payload: LicensePayload;
    try {
        payload = verifyLicenseToken(trimmed, LICENSE_PUBLIC_KEY_PEM, await installId(ex));
    } catch (err) {
        throw new ApiError('validation_error', `License is not valid: ${err instanceof Error ? err.message : String(err)}`, 400);
    }
    const current = await ex.selectFrom('org_settings').select('license').where('id', '=', 1).executeTakeFirstOrThrow();
    if (current.license === trimmed) return;
    await ex
        .updateTable('org_settings')
        .set({ license: trimmed, updated_at: new Date().toISOString() })
        .where('id', '=', 1)
        .execute();
    await writeAudit(
        {
            user_id: actor.user_id,
            action: 'license.update',
            target_type: 'license',
            target_id: payload.license_id,
            detail: { source, tier: payload.tier, seats: payload.seats, expires_at: payload.expires_at, mode: payload.mode },
            ip: actor.ip,
        },
        ex,
    );
}

/** Boot: mint the install id once, load the stored licence, then seed ATLAS_LICENSE if it is newer. */
export async function initLicense(log: { warn: (msg: string) => void }): Promise<void> {
    await installId();
    await loadLicense();
    const seed = process.env['ATLAS_LICENSE']?.trim();
    if (seed) {
        try {
            const payload = verifyLicenseToken(seed, LICENSE_PUBLIC_KEY_PEM, await installId());
            if (!cache.payload || Date.parse(payload.issued_at) > Date.parse(cache.payload.issued_at)) {
                await installLicense(seed, { user_id: null, ip: null }, 'env');
                await loadLicense();
            }
        } catch (err) {
            log.warn(`[license] ATLAS_LICENSE ignored: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    if (cache.error) log.warn(`[license] the stored license is not valid (${cache.error}); upload a new one in Admin → License`);
}

async function activeUsers(ex: Executor = db): Promise<number> {
    const r = await ex
        .selectFrom('users')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('status', '=', 'active')
        .executeTakeFirstOrThrow();
    return Number(r.n);
}

function seatLimit(): number {
    return cache.payload?.seats ?? UNLICENSED_SEATS;
}

/**
 * A NEW user needs a free seat (active users < seats). Every path
 * that creates a person must ask first, under a lock that serialises it with
 * the insert; existing users never need one.
 */
export async function seatAvailable(ex: Executor = db): Promise<boolean> {
    return (await activeUsers(ex)) < seatLimit();
}

export function isLicenseWritable(now: Date = new Date()): boolean {
    return currentState(now) !== 'read_only';
}

/**
 * The read-only gate: every path that starts new work — workflow
 * runs, ad-hoc runs, terminal sessions, and runner jobs from P3 — calls this.
 */
export function assertLicenseWritable(now: Date = new Date()): void {
    if (!isLicenseWritable(now)) throw new ApiError('forbidden', LICENSE_READ_ONLY_MESSAGE, 403);
}

/**
 * Tier gate for Enterprise-only surfaces. v1 ships one tier, so
 * nothing branches on it yet.
 * @public
 */
export function hasFeature(name: string): boolean {
    return cache.payload?.features.includes(name) ?? false;
}

interface ICheckIn {
    last_attempt_at: string | null;
    last_check_in_at: string | null;
    last_check_in_error: string | null;
}

// `org_settings.license_status` holds the check-in bookkeeping as JSON.
async function readCheckIn(): Promise<ICheckIn> {
    const row = await db.selectFrom('org_settings').select('license_status').where('id', '=', 1).executeTakeFirstOrThrow();
    const empty: ICheckIn = { last_attempt_at: null, last_check_in_at: null, last_check_in_error: null };
    if (!row.license_status) return empty;
    try {
        return { ...empty, ...(JSON.parse(row.license_status) as Partial<ICheckIn>) };
    } catch {
        return empty;
    }
}

async function writeCheckIn(state: ICheckIn): Promise<void> {
    await db.updateTable('org_settings').set({ license_status: JSON.stringify(state) }).where('id', '=', 1).execute();
}

export async function usageReport(): Promise<ILicenseUsageReport> {
    return {
        license_id: cache.payload?.license_id ?? null,
        install_id: await installId(),
        version: ATLAS_VERSION,
        active_users: await activeUsers(),
        // The most runners connected at once since the last report.
        runners_online_peak: takeRunnersOnlinePeak(),
    };
}

/**
 * Once a day an online licence checks in with the portal, which
 * answers `{ license }` — the latest signed licence (seat changes, renewals,
 * revocations). Failure is recorded and never blocks anything; the next
 * attempt is a day later. Called from the minute tick.
 */
export async function checkInIfDue(now: Date = new Date()): Promise<'ok' | 'failed' | 'skipped'> {
    const portal = process.env['ATLAS_LICENSE_PORTAL_URL']?.trim().replace(/\/+$/, '');
    if (!portal || !cache.payload || cache.payload.mode === 'offline') return 'skipped';
    const state = await readCheckIn();
    if (state.last_attempt_at && now.getTime() - Date.parse(state.last_attempt_at) < CHECK_IN_INTERVAL_MS) return 'skipped';
    const attempt = now.toISOString();
    try {
        const res = await fetch(`${portal}/v1/check-in`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(await usageReport()),
            signal: AbortSignal.timeout(CHECK_IN_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`portal answered ${res.status}`);
        const body = (await res.json()) as { license?: unknown };
        if (typeof body.license !== 'string') throw new Error('portal answered without a license');
        await installLicense(body.license, { user_id: null, ip: null }, 'check_in');
        await reloadLicenseEverywhere();
        await writeCheckIn({ last_attempt_at: attempt, last_check_in_at: attempt, last_check_in_error: null });
        return 'ok';
    } catch (err) {
        await writeCheckIn({ ...state, last_attempt_at: attempt, last_check_in_error: err instanceof Error ? err.message : String(err) });
        return 'failed';
    }
}

/** GET /api/license: members get only what the banners need; admins also get the detail. */
export async function getLicenseStatus(isAdmin: boolean, now: Date = new Date()): Promise<ILicenseStatus> {
    const state = currentState(now);
    const p = cache.payload;
    const banner: LicenseBanner | null =
        state === 'grace' || state === 'read_only' ? state : state === 'expiring' && isAdmin ? 'expiring' : null;
    // Admins see the expiry on Admin → License whatever the state.
    const expires = p && (banner || isAdmin) ? Date.parse(p.expires_at) : null;
    let detail: ILicenseDetail | null = null;
    if (isAdmin) {
        const check = await readCheckIn();
        detail = {
            state,
            error: cache.error,
            license_id: p?.license_id ?? null,
            customer_name: p?.customer_name ?? null,
            org_name: p?.org_name ?? null,
            tier: p?.tier ?? null,
            seats: seatLimit(),
            seats_used: await activeUsers(),
            features: p?.features ?? [],
            issued_at: p?.issued_at ?? null,
            mode: p?.mode ?? null,
            install_id: await installId(),
            last_check_in_at: check.last_check_in_at,
            last_check_in_error: check.last_check_in_error,
        };
    }
    return {
        banner,
        read_only: state === 'read_only',
        expires_at: expires !== null ? new Date(expires).toISOString() : null,
        grace_ends_at: expires !== null ? new Date(expires + GRACE_DAYS * DAY_MS).toISOString() : null,
        detail,
    };
}
