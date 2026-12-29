// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import type { IAgentWritePayload } from '../api-client.js';
import {
    AgentCategorySchema,
    AgentChecklistItemInputSchema,
    AgentCliSchema,
    AgentStatusSchema,
    SdlcRoleSchema,
} from '@atlas/shared';
import type { ToolRegistration } from '../registrations.js';
import { defined, toToolResult } from './util.js';

// ADR 0051 — one tool per agent action (was crud_agent / agent_memory /
// marketplace_agent). Agents in runs may read the roster and keep their own
// memory; creating, changing and installing agents is for the Atlas
// Assistant, acting as a person. The API still requires an org admin for
// every agent write (authz-routes), so `audience` is not the only guard.

const KindSlugSchema = z.enum(['ai-news', 'market-research', 'regulations', 'jira-to-epic', 'ai-readiness', 'knowledge-base', 'custom']);
/** Used when a create leaves the card colour out; the API requires one. */
const DEFAULT_ACCENT = '#2E7D32';

const WRITABLE = {
    name: z.string().min(1).max(100),
    category: AgentCategorySchema,
    cli: AgentCliSchema,
    model: z.string().min(1).describe('A model_name registered for this cli (list_cli_models)'),
    prompt_md: z.string().optional().describe('The agent’s instructions (markdown)'),
    status: AgentStatusSchema.optional(),
    accent_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    description: z.string().optional(),
    designation: z.string().max(100).optional(),
    role_id: SdlcRoleSchema.nullable().optional(),
    glyph: z.string().optional(),
    checklists: z.array(AgentChecklistItemInputSchema).optional(),
};

const partial = Object.fromEntries(Object.entries(WRITABLE).map(([k, v]) => [k, v.optional()])) as {
    [K in keyof typeof WRITABLE]: z.ZodOptional<(typeof WRITABLE)[K]>;
};

const enc = encodeURIComponent;

export const AGENT_TOOLS: ToolRegistration[] = [
    {
        name: 'list_agents',
        title: 'List agents',
        description: 'Every agent in the org: id, name, category, cli, model, status, prompt_version. Workflow steps reference agents by id.',
        group_name: 'AGENTS',
        sort_order: 10,
        audience: 'all',
        risk: 'read',
        inputSchema: {},
        handler: async (_args, { client }) =>
            toToolResult(
                (await client.listAgents()).map((a) => ({
                    id: a.id,
                    name: a.name,
                    category: a.category,
                    cli: a.cli,
                    model: a.model,
                    status: a.status,
                    prompt_version: a.prompt_version,
                })),
            ),
    },
    {
        name: 'get_agent',
        title: 'Get an agent',
        description: 'One agent by `id` with its prompt and checklists.',
        group_name: 'AGENTS',
        sort_order: 11,
        audience: 'all',
        risk: 'read',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => toToolResult(await client.getAgent(id)),
    },
    {
        name: 'get_agent_memory',
        title: "Read an agent's memory",
        description: "The agent's memory markdown: what it learned in earlier runs. Read before editing it.",
        group_name: 'AGENTS',
        sort_order: 12,
        audience: 'all',
        risk: 'read',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => toToolResult(await client.getAgentMemory(id)),
    },
    {
        name: 'update_agent_memory',
        title: "Write an agent's memory",
        description: [
            "Write `body_md` to agent `id`'s memory. `mode`: 'replace' (default, bumps the version) or 'append' (adds one bullet under `## Course corrections`). `source`: 'ai-generated' (default) or 'manual-edit'.",
            'Memory holds behavioural lessons that would hold on any item or project (process, style, anti-patterns), never facts about one project, item or person: those go in comments or spec_md.',
        ].join('\n'),
        group_name: 'AGENTS',
        sort_order: 13,
        audience: 'all',
        risk: 'write',
        confirm: true,
        inputSchema: {
            id: z.string().min(1),
            body_md: z.string(),
            mode: z.enum(['replace', 'append']).optional(),
            source: z.enum(['ai-generated', 'manual-edit']).optional(),
        },
        handler: async (a: { id: string; body_md: string; mode?: 'replace' | 'append'; source?: 'ai-generated' | 'manual-edit' }, { client }) =>
            toToolResult(await client.updateAgentMemory(a.id, { body_md: a.body_md, mode: a.mode ?? 'replace', source: a.source ?? 'ai-generated' })),
    },
    {
        name: 'list_cli_models',
        title: 'List the CLI/model pairs agents can use',
        description: 'The Model Registry: `{cli, model_name, note}` rows. An agent’s (cli, model) must be one of these.',
        group_name: 'AGENTS',
        sort_order: 14,
        audience: 'assistant',
        risk: 'read',
        inputSchema: {},
        handler: async (_args, { client }) => toToolResult(await client.call('GET', '/api/cli-models')),
    },
    {
        name: 'create_agent',
        title: 'Create an agent',
        description:
            'Required: `name`, `category` (software-dev | marketing | content | design), `cli`, `model` (from list_cli_models). Give a kebab-case `id` (e.g. `doc-writer`) so workflows can reference it. Optional: `prompt_md`, `description`, `designation`, `role_id`, `glyph`, `accent_color` (#RRGGBB), `checklists`.',
        group_name: 'AGENTS',
        sort_order: 15,
        audience: 'assistant',
        risk: 'write',
        confirm: true,
        inputSchema: { id: z.string().min(1).optional(), ...WRITABLE },
        handler: async (a: IAgentWritePayload & { id?: string; name: string }, { client }) =>
            toToolResult(await client.createAgent({ accent_color: DEFAULT_ACCENT, ...a } as IAgentWritePayload & { id: string; name: string })),
    },
    {
        name: 'update_agent',
        title: 'Edit an agent',
        description:
            'Patch agent `id` with any writable field. A new `prompt_md` bumps `prompt_version`; `checklists` replaces the whole list. Scheduling, routing and git delivery are workflow settings, not agent fields.',
        group_name: 'AGENTS',
        sort_order: 16,
        audience: 'assistant',
        risk: 'write',
        confirm: true,
        inputSchema: { id: z.string().min(1), ...partial },
        handler: async ({ id, ...patch }: { id: string } & IAgentWritePayload, { client }) => toToolResult(await client.updateAgent(id, defined(patch))),
    },
    {
        name: 'set_agent_checklists',
        title: "Replace an agent's checklist",
        description: 'Replace agent `id`’s checklist with `items` (`{label, required?, sort_order?}`); the agent ticks them in its outcome block.',
        group_name: 'AGENTS',
        sort_order: 17,
        audience: 'assistant',
        risk: 'write',
        confirm: true,
        inputSchema: { id: z.string().min(1), items: z.array(AgentChecklistItemInputSchema) },
        handler: async ({ id, items }: { id: string; items: unknown[] }, { client }) =>
            toToolResult(await client.call('PUT', `/api/agents/${enc(id)}/checklists`, { items })),
    },
    {
        name: 'delete_agent',
        title: 'Delete an agent',
        description: 'Permanently remove agent `id` with its prompt versions, checklist and memory. Its past runs stay. Workflows that use it stop validating.',
        group_name: 'AGENTS',
        sort_order: 18,
        audience: 'assistant',
        risk: 'destructive',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => {
            await client.deleteAgent(id);
            return toToolResult({ deleted: true, id });
        },
    },
    {
        name: 'search_marketplace_agents',
        title: 'Search the agent marketplace',
        description: 'Catalog agents you can install: id, name, category, kind_slug, summary, version, installed / upgrade_available. Optional: `query`, `category`, `kind_slug`, `limit`.',
        group_name: 'AGENTS',
        sort_order: 19,
        audience: 'assistant',
        risk: 'read',
        inputSchema: {
            query: z.string().optional(),
            category: AgentCategorySchema.optional(),
            kind_slug: KindSlugSchema.optional(),
            limit: z.number().int().min(1).max(100).optional(),
        },
        handler: async (q: { query?: string; category?: z.infer<typeof AgentCategorySchema>; kind_slug?: z.infer<typeof KindSlugSchema>; limit?: number }, { client }) =>
            toToolResult(await client.searchMarketplaceAgents(defined(q))),
    },
    {
        name: 'get_marketplace_agent',
        title: 'Get a marketplace agent',
        description: 'One catalog entry by `id`: manifest, prompt, memory template, checklists, version.',
        group_name: 'AGENTS',
        sort_order: 20,
        audience: 'assistant',
        risk: 'read',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => toToolResult(await client.getMarketplaceAgent(id)),
    },
    {
        name: 'install_marketplace_agent',
        title: 'Install a marketplace agent',
        description: 'Install catalog agent `id` into the org. Optional `agent_id` names the local copy; a taken id is refused with a suggested one.',
        group_name: 'AGENTS',
        sort_order: 21,
        audience: 'assistant',
        risk: 'write',
        confirm: true,
        inputSchema: { id: z.string().min(1), agent_id: z.string().min(1).optional() },
        handler: async ({ id, agent_id }: { id: string; agent_id?: string }, { client }) =>
            toToolResult(await client.call('POST', `/api/marketplace/agents/${enc(id)}/install`, defined({ agent_id }))),
    },
];
