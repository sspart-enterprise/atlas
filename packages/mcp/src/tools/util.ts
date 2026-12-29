// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IssueType } from '@atlas/shared';
import { AtlasApiError, type IApiClient } from '../api-client.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export function toToolResult(payload: unknown): CallToolResult {
    return { content: [{ type: 'text', text: JSON.stringify(payload ?? { ok: true }, null, 2) }] };
}

/** `args` minus its undefined entries, so `exactOptionalPropertyTypes` holds where it lands. */
export function defined<T extends Record<string, unknown>>(args: T): { [K in keyof T]: Exclude<T[K], undefined> } {
    return Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}

// Bound agent identity (Batch-5 audit follow-up). When the agent-runner
// spawns a CLI + MCP subshell it MUST set `ATLAS_AGENT_ID=<slug>` in the
// child env. Every write-time audit-log attribution then uses this bound
// id, ignoring any caller-supplied `agent_id` in the tool args. Read fresh
// on every call so tests can set/clear the env between cases.
export function resolveAgentId(callerAgentId: string | undefined): string | null {
    const bound = (process.env['ATLAS_AGENT_ID'] ?? '').trim();
    if (bound) return bound;
    // No env set → the caller-supplied value (standalone MCP invocations).
    return callerAgentId ?? null;
}

/**
 * An item id is its key (`ATL-12`) for both kinds, so callers may leave
 * `issue_type` out: a Task's `full` route answers 404 for a sub-task id.
 */
export async function itemTypeOf(client: IApiClient, id: string, given: IssueType | undefined): Promise<IssueType> {
    if (given) return given;
    try {
        await client.getItemFull('task', id);
        return 'task';
    } catch (err) {
        if (err instanceof AtlasApiError && err.status === 404) return 'sub_task';
        throw err;
    }
}
