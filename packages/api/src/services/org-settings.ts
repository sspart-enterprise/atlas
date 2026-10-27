import { mkdirSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { IOrgSettings } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';

// The org singleton (`org_settings`, spec §6.1). Secrets never leave as
// plaintext: the OIDC client secret surfaces only as `oidc_client_secret_set`.

function iso(v: unknown): string | null {
    if (v === null || v === undefined) return null;
    return v instanceof Date ? v.toISOString() : String(v);
}

export async function getOrgSettings(): Promise<IOrgSettings> {
    const row = await db.selectFrom('org_settings').selectAll().where('id', '=', 1).executeTakeFirstOrThrow();
    return {
        org_name: row.org_name,
        public_url: row.public_url,
        scheduling_timezone: row.scheduling_timezone,
        workspace_path: row.workspace_path,
        local_login_enabled: row.local_login_enabled,
        oidc_issuer: row.oidc_issuer,
        oidc_client_id: row.oidc_client_id,
        oidc_client_secret_set: !!row.oidc_client_secret_enc,
        oidc_allowed_domains: row.oidc_allowed_domains,
        oidc_admin_group: row.oidc_admin_group,
        guardrails_published_at: iso(row.guardrails_published_at),
        ai_enabled: process.env['ATLAS_AI_ENABLED'] === 'true',
    };
}

export async function updateOrgSettings(patch: {
    org_name?: string | undefined;
    scheduling_timezone?: string | undefined;
    workspace_path?: string | undefined;
}): Promise<IOrgSettings> {
    const set: { org_name?: string; scheduling_timezone?: string; workspace_path?: string } = {};
    if (patch.org_name !== undefined) set.org_name = patch.org_name;
    if (patch.scheduling_timezone !== undefined) set.scheduling_timezone = patch.scheduling_timezone;
    if (patch.workspace_path !== undefined) {
        set.workspace_path = patch.workspace_path === '' ? '' : ensureWorkspaceFolder(patch.workspace_path);
    }
    if (Object.keys(set).length > 0) {
        await db
            .updateTable('org_settings')
            .set({ ...set, updated_at: new Date().toISOString() })
            .where('id', '=', 1)
            .execute();
    }
    return getOrgSettings();
}

// The server still clones into this folder until P3 moves checkouts onto
// runners. Relative paths would resolve against the API's cwd and scatter
// folders inside the repo, so only absolute ones are accepted; the folder is
// created before it is saved so a bad path never sticks.
function ensureWorkspaceFolder(path: string): string {
    if (!isAbsolute(path)) {
        throw new ApiError('validation_error', `Workspace folder must be an absolute path: ${path}`, 400);
    }
    try {
        mkdirSync(path, { recursive: true });
    } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new ApiError('validation_error', `Could not create workspace folder ${path}: ${reason}`, 400);
    }
    return path;
}
