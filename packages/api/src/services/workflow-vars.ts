// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { sql } from 'kysely';
import { MAX_VAR_VALUE_CHARS, VAR_NAME_RE } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { appLog } from './app-log.js';
import { recordRunEvent } from './workflow-run-events.js';

// Run variables (`workflow_runs.vars`, migration 059): a flat string map every
// step of a run can read as `{{name}}` or `$ATLAS_VAR_NAME`. Written by Script
// steps (the `$ATLAS_OUTPUT` file), agent steps (`outputs:` in the outcome
// block) and, later, Extract / HTTP steps.

/** Keys one run may hold. Past it new names are dropped; overwriting a held name still works. */
const MAX_RUN_VARS = 256;

export async function loadRunVars(runId: string): Promise<Record<string, string>> {
    const row = await db.selectFrom('workflow_runs').select('vars').where('id', '=', runId).executeTakeFirst();
    return row?.vars ?? {};
}

/** `build.status` -> `ATLAS_VAR_BUILD_STATUS`, for the child process of a Script step. */
export function varsEnv(vars: Record<string, string>): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(vars)) env[`ATLAS_VAR_${k.toUpperCase().replace(/\./g, '_')}`] = v;
    return env;
}

/**
 * Merge `entries` into the run's vars and return the result. With `prefix`
 * each key is written as `<prefix>.<k>`, and also as `<k>` when
 * `alsoUnprefixed`. Invalid names are skipped; values are cut to 4096 chars;
 * names beyond the run's 256-key cap are dropped (logged — `workflow_run_events`
 * only holds park / resume rows). Row-locked so two steps cannot both pass the cap.
 */
export async function mergeRunVars(
    runId: string,
    entries: Record<string, string>,
    opts: { prefix?: string; alsoUnprefixed?: boolean } = {},
): Promise<Record<string, string>> {
    const wanted: Record<string, string> = {};
    for (const [k, raw] of Object.entries(entries)) {
        const value = String(raw).slice(0, MAX_VAR_VALUE_CHARS);
        const names = opts.prefix ? [`${opts.prefix}.${k}`, ...(opts.alsoUnprefixed ? [k] : [])] : [k];
        for (const n of names) if (VAR_NAME_RE.test(n)) wanted[n] = value;
    }
    let cappedNames: string[] = [];
    const merged = await db.transaction().execute(async (trx) => {
        const row = await trx.selectFrom('workflow_runs').select('vars').where('id', '=', runId).forUpdate().executeTakeFirst();
        if (!row) return {};
        const current = row.vars;
        const accepted: Record<string, string> = {};
        let size = Object.keys(current).length;
        const dropped: string[] = [];
        for (const [n, v] of Object.entries(wanted)) {
            if (!(n in current)) {
                if (size >= MAX_RUN_VARS) {
                    dropped.push(n);
                    continue;
                }
                size++;
            }
            accepted[n] = v;
        }
        if (dropped.length > 0) {
            appLog().warn({ runId, dropped: dropped.length }, `[workflow] run variable cap (${MAX_RUN_VARS}) reached; ${dropped.length} ${dropped.length === 1 ? 'name' : 'names'} dropped`);
            cappedNames = dropped;
        }
        if (Object.keys(accepted).length === 0) return current;
        await sql`UPDATE workflow_runs SET vars = vars || ${JSON.stringify(accepted)}::jsonb WHERE id = ${runId}`.execute(trx);
        return { ...current, ...accepted };
    });
    // After the commit, so a failed insert cannot undo the merge (the insert is best-effort anyway).
    if (cappedNames.length > 0) {
        await recordRunEvent(runId, 'vars_capped', `Run variable cap (${MAX_RUN_VARS}) reached; dropped: ${cappedNames.join(', ')}`);
    }
    return merged;
}

/** A Script label as a variable-name prefix: other characters become `_`, a leading digit gets a `_` in front. */
export function labelPrefix(label: string): string {
    const clean = label.trim().replace(/[^A-Za-z0-9_]/g, '_');
    return /^[0-9]/.test(clean) ? `_${clean}` : clean;
}
