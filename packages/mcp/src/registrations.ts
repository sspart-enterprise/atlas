// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { IApiClient } from './api-client.js';

import { AGENT_TOOLS } from './tools/agents.js';
import { ITEM_TOOLS } from './tools/items.js';
import { PROJECT_TOOLS } from './tools/projects.js';
import { REMINDER_TOOLS } from './tools/reminders.js';
import { NOTIFICATION_TOOLS } from './tools/notifications.js';
import { WORKFLOW_TOOLS } from './tools/workflows.js';
import { SEARCH_TOOLS } from './tools/search.js';
// Plan E (Owner request, 2026-06-01) — the `execGitHub` tool from
// `./tools/github.ts` was removed. Agents no longer drive `git push` or
// `gh pr create`; the workflow owns those (ADR 0014).
// Re-introducing a GitHub MCP surface here would
// take the audit trail and credential isolation back to the 2026-05
// state — don't.

// A06 — single source of truth for every Atlas tool. Each `tools/<group>.ts`
// exports a typed array; this file concatenates them so the MCP server, the
// API's `tool-catalog-sync` and the Atlas Assistant iterate one list.
//
// ADR 0051 — one tool per action (the 2026-07 consolidation is reversed).
// Only `core` tools are registered on the MCP server directly; every other
// tool is reached through `search_tools` + `call_tool` (tools/meta.ts), so a
// small-context CLI loads a handful of schemas, not the whole catalog.
export type ToolGroupName = 'SEARCH' | 'AGENTS' | 'ITEMS' | 'PROJECTS' | 'REMINDERS' | 'NOTIFICATIONS' | 'WORKFLOWS' | 'TOOLS';

/** `all`: agents over MCP and the assistant; `assistant`: the Atlas Assistant only (acting as a person). */
export type ToolAudience = 'all' | 'assistant';

/** `destructive` waits for the person's approval in the assistant. */
export type ToolRisk = 'read' | 'write' | 'destructive';

export interface ToolRegistration {
    name: string;
    title: string;
    description: string;
    group_name: ToolGroupName;
    sort_order: number;
    audience: ToolAudience;
    risk: ToolRisk;
    /** Registered on the MCP server directly, beside `search_tools` / `call_tool`. */
    core?: true;
    /**
     * The assistant asks before running it, though it deletes nothing: it changes
     * what agents or workflows do, or speaks for the person. Text an item or
     * comment carries could otherwise steer the model into it (prompt injection).
     */
    confirm?: true;
    excludeFromCatalog?: boolean;
    inputSchema: z.ZodRawShape;
    // Args are validated at runtime via `inputSchema`; the handler receives
    // the parsed object. Typed as `any` so each per-tool handler can
    // destructure its own shape without fighting TS variance rules.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handler: (args: any, ctx: { client: IApiClient }) => Promise<CallToolResult>;
}

export const ALL_TOOL_REGISTRATIONS: ToolRegistration[] = [
    ...SEARCH_TOOLS,
    ...ITEM_TOOLS,
    ...PROJECT_TOOLS,
    ...REMINDER_TOOLS,
    ...NOTIFICATION_TOOLS,
    ...AGENT_TOOLS,
    ...WORKFLOW_TOOLS,
];
