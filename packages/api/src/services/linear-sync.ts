import type { ILinearConnection } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { viewer } from './linear-api.js';
import { seal } from './user-preferences.js';

// Linear bridge (Wave 10, ADR 0046). Not on the issue-bridge engine (F1): one
// org key instead of a repo credential, a team + repos instead of one repo, a
// UUID key whose identifier changes, and state types instead of open/closed.
// It follows issue-bridge.ts's structure and wording wherever the rules agree.

// ── The org's key ────────────────────────────────────────────────────────────

async function connection(): Promise<ILinearConnection> {
    const row = await db
        .selectFrom('org_settings')
        .select(['linear_api_key_enc', 'linear_workspace', 'linear_key_owner'])
        .where('id', '=', 1)
        .executeTakeFirst();
    return {
        configured: !!row?.linear_api_key_enc,
        workspace_name: row?.linear_api_key_enc ? row.linear_workspace : null,
        key_owner_name: row?.linear_api_key_enc ? row.linear_key_owner : null,
    };
}

/** Probe the key, then seal it. A key Linear refuses is not saved; an unreachable Linear saves it with no names. */
async function setKey(key: string): Promise<ILinearConnection> {
    let names: { workspace_name: string | null; key_owner_name: string | null } = { workspace_name: null, key_owner_name: null };
    try {
        names = await viewer(key);
    } catch (err) {
        if (err instanceof ApiError && err.kind === 'credentials_invalid') throw new ApiError('validation_error', 'Linear refused this API key', 400);
        // Unreachable, rate limited or an odd answer: save it; the next pass reports a bad key.
    }
    await db
        .updateTable('org_settings')
        .set({ linear_api_key_enc: seal(key), linear_workspace: names.workspace_name, linear_key_owner: names.key_owner_name })
        .where('id', '=', 1)
        .execute();
    return connection();
}

/** Sources stay; each pass skips them until a key is set again. */
async function clearKey(): Promise<void> {
    await db
        .updateTable('org_settings')
        .set({ linear_api_key_enc: null, linear_workspace: null, linear_key_owner: null })
        .where('id', '=', 1)
        .execute();
}

export const linearSync = { connection, setKey, clearKey };
