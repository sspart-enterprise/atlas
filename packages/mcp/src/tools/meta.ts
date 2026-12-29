// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { IApiClient } from '../api-client.js';
import type { ToolGroupName, ToolRegistration } from '../registrations.js';
import { toToolResult } from './util.js';

// ADR 0051 — discovery instead of a long tool list. A client loads two
// schemas (plus the core tools) and finds the rest on demand. Static on
// purpose: the HTTP host builds a fresh server per request, so
// `tools/list_changed` and late registration could never reach a CLI.

/** Full schemas are returned for at most this many matches; a broad query gets names only. */
const MAX_SCHEMAS = 8;

export interface IToolMatch {
    name: string;
    group: ToolGroupName;
    risk: ToolRegistration['risk'];
    description: string;
    input_schema?: unknown;
}

export function toolSchema(reg: ToolRegistration): unknown {
    // `any` for what JSON Schema cannot say (transforms); the Zod parse in runTool still applies.
    return z.toJSONSchema(z.object(reg.inputSchema), { io: 'input', unrepresentable: 'any' });
}

/** Case-insensitive match on every word of `query` against name, group, title and description. */
export function searchTools(registry: ToolRegistration[], q: { query?: string; group?: ToolGroupName }): { matches: IToolMatch[]; note?: string } {
    const words = (q.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = registry.filter((r) => {
        if (q.group && r.group_name !== q.group) return false;
        const text = `${r.name} ${r.group_name} ${r.title} ${r.description}`.toLowerCase();
        return words.every((w) => text.includes(w));
    });
    const full = hits.length <= MAX_SCHEMAS;
    return {
        matches: hits.map((r) => ({
            name: r.name,
            group: r.group_name,
            risk: r.risk,
            description: full ? r.description : r.title,
            ...(full ? { input_schema: toolSchema(r) } : {}),
        })),
        ...(full ? {} : { note: `${hits.length} tools match; search more narrowly (or by group) to get their argument schemas.` }),
    };
}

/** Parse `args` with the tool's own schema, then run it; a bad call is an error result the model can correct. */
export async function runTool(registry: ToolRegistration[], name: string, args: unknown, ctx: { client: IApiClient }): Promise<CallToolResult> {
    const reg = registry.find((r) => r.name === name);
    if (!reg) return errorResult(`Unknown tool \`${name}\`. Use search_tools to find the right name.`);
    const parsed = z.object(reg.inputSchema).safeParse(args ?? {});
    if (!parsed.success) return errorResult(`Invalid arguments for ${name}: ${z.prettifyError(parsed.error)}`);
    return reg.handler(parsed.data, ctx);
}

function errorResult(text: string): CallToolResult {
    return { isError: true, content: [{ type: 'text', text }] };
}

const GROUPS = ['SEARCH', 'ITEMS', 'PROJECTS', 'REMINDERS', 'NOTIFICATIONS', 'AGENTS', 'WORKFLOWS'] as const;

/** `search_tools` + `call_tool` over `registry` (the caller's audience). */
export function metaTools(registry: ToolRegistration[]): ToolRegistration[] {
    const groups = GROUPS.filter((g) => registry.some((r) => r.group_name === g));
    return [
        {
            name: 'search_tools',
            title: 'Find an Atlas tool',
            description: `Find the Atlas tool for a job, then run it with call_tool. \`query\`: words to match (e.g. "reminder snooze", "link items"); \`group\`: ${groups.join(' | ')}. Returns each match's name, risk, description and argument JSON schema (names only when many match).`,
            group_name: 'TOOLS',
            sort_order: 0,
            audience: 'all',
            risk: 'read',
            core: true,
            inputSchema: { query: z.string().optional(), group: z.enum(groups as unknown as [ToolGroupName, ...ToolGroupName[]]).optional() },
            handler: async (q: { query?: string; group?: ToolGroupName }) => toToolResult(searchTools(registry, q)),
        },
        {
            name: 'call_tool',
            title: 'Run an Atlas tool',
            description: 'Run the tool `name` (from search_tools) with `args` matching its schema.',
            group_name: 'TOOLS',
            sort_order: 1,
            audience: 'all',
            risk: 'write',
            core: true,
            inputSchema: { name: z.string().min(1), args: z.record(z.string(), z.unknown()).optional() },
            handler: async ({ name, args }: { name: string; args?: Record<string, unknown> }, ctx) => runTool(registry, name, args, ctx),
        },
    ];
}
