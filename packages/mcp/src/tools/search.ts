// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import { IssueStatusSchema, IssueTypeSchema } from '@atlas/shared';
import type { IssueStatus, IssueType } from '@atlas/shared';
import type { IApiClient } from '../api-client.js';
import type { ToolRegistration } from '../registrations.js';
import { defined, toToolResult } from './util.js';

// ADR 0051 — find anything, the way a person asks: "the login bug", "ATL-12",
// "the QA agent", "my release workflow". One call looks across items, projects,
// agents, workflows and reminders, each read through the route the UI uses,
// so a caller only ever sees what its role lets it see.

const KINDS = ['item', 'project', 'agent', 'workflow', 'reminder'] as const;
type Kind = (typeof KINDS)[number];
const ITEM_KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const enc = encodeURIComponent;

interface ISearchArgs {
    query?: string;
    kinds?: Kind[];
    project_id?: string;
    item_type?: IssueType;
    status?: IssueStatus;
    labels?: string[];
    assignee_agent_id?: string;
    updated?: 'today' | 'last_7_days' | 'last_30_days' | 'older';
    limit?: number;
}

type Row = Record<string, unknown>;

/** `query` is in one of `fields` (case-insensitive); no query matches everything. */
function matcher(query: string): (...fields: unknown[]) => boolean {
    const q = query.toLowerCase();
    return (...fields) => !q || fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(q));
}

function pick(row: Row, keys: string[]): Row {
    return Object.fromEntries(keys.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
}

async function findItems(client: IApiClient, a: ISearchArgs, q: string, limit: number): Promise<Row[]> {
    // An exact key (ATL-12) is a direct read, not a text search.
    if (ITEM_KEY.test(q)) {
        for (const type of ['task', 'sub_task'] as const) {
            const env = (await client.getItemFull(type, q.toUpperCase()).catch(() => null)) as Row | null;
            const item = env?.[type] as Row | undefined;
            if (item) return [{ issue_type: type, ...pick(item, ['id', 'title', 'status', 'project_id', 'assignee_agent_id', 'labels']) }];
        }
    }
    const params = new URLSearchParams(
        defined({
            q: q || undefined,
            type: a.item_type,
            project_id: a.project_id,
            status: a.status,
            labels: a.labels?.join(','),
            agent_id: a.assignee_agent_id,
            updated: a.updated,
            limit: String(limit),
        }),
    );
    const rows = await client.call<Row[]>('GET', `/api/search?${params.toString()}`);
    return rows.map((r) => pick(r, ['issue_type', 'issue_id', 'title', 'status', 'project_id', 'assignee_agent_id', 'updated_at']));
}

const SEARCHERS: Record<Kind, (client: IApiClient, a: ISearchArgs, q: string, limit: number) => Promise<Row[]>> = {
    item: findItems,
    project: async (client, a, q) => {
        const m = matcher(q);
        const rows = (await client.listProjects()) as unknown as Row[];
        return rows
            .filter((p) => (!a.project_id || p['id'] === a.project_id) && m(p['id'], p['name'], p['issue_key_prefix'], p['description']))
            .map((p) => pick(p, ['id', 'name', 'issue_key_prefix', 'description']));
    },
    agent: async (client, _a, q) => {
        const m = matcher(q);
        const rows = (await client.listAgents()) as unknown as Row[];
        return rows
            .filter((r) => m(r['id'], r['name'], r['description'], r['designation'], r['category']))
            .map((r) => pick(r, ['id', 'name', 'category', 'designation', 'cli', 'model', 'status']));
    },
    workflow: async (client, a, q) => {
        const m = matcher(q);
        const rows = await client.call<Row[]>('GET', `/api/workflows${a.project_id ? `?project_id=${enc(a.project_id)}` : ''}`);
        return rows.filter((w) => m(w['id'], w['name'], w['description'])).map((w) => pick(w, ['id', 'name', 'project_id', 'trigger', 'status', 'input_kind']));
    },
    reminder: async (client, _a, q) => {
        const m = matcher(q);
        const rows = (await client.listReminders({})) as unknown as Row[];
        return rows.filter((r) => m(r['label'], r['body'])).map((r) => pick(r, ['id', 'label', 'status', 'next_fire_at', 'channel']));
    },
};

export const SEARCH_TOOLS: ToolRegistration[] = [
    {
        name: 'search',
        title: 'Find anything in Atlas',
        description: [
            'Find items, projects, agents, workflows and reminders in one call, the way a person would ask: words ("login bug", "QA agent", "release workflow") or an item key ("ATL-12").',
            "Optional: `kinds` (subset of item | project | agent | workflow | reminder; default all), and item filters `project_id`, `item_type`, `status`, `labels` (all must match), `assignee_agent_id`, `updated` ('today' | 'last_7_days' | 'last_30_days' | 'older'). With no `query`, the filters alone list matches. `limit` per kind (default 10, max 50).",
            'Returns `{ items, projects, agents, workflows, reminders }` with ids to pass to other tools.',
        ].join('\n'),
        group_name: 'SEARCH',
        sort_order: 1,
        audience: 'all',
        risk: 'read',
        core: true,
        inputSchema: {
            query: z.string().max(200).optional(),
            kinds: z.array(z.enum(KINDS)).min(1).optional(),
            project_id: z.string().min(1).optional(),
            item_type: IssueTypeSchema.optional(),
            status: IssueStatusSchema.optional(),
            labels: z.array(z.string().min(1)).max(10).optional(),
            assignee_agent_id: z.string().min(1).optional(),
            updated: z.enum(['today', 'last_7_days', 'last_30_days', 'older']).optional(),
            limit: z.number().int().min(1).max(50).optional(),
        },
        handler: async (a: ISearchArgs, { client }) => {
            const q = (a.query ?? '').trim();
            const limit = a.limit ?? 10;
            const kinds = a.kinds ?? [...KINDS];
            const settled = await Promise.allSettled(kinds.map((k) => SEARCHERS[k](client, a, q, limit)));
            const out: Record<string, unknown> = {};
            const errors: Record<string, string> = {};
            kinds.forEach((k, i) => {
                const r = settled[i] as PromiseSettledResult<Row[]>;
                // One kind refused (role, outage) must not hide the others.
                if (r.status === 'fulfilled') out[`${k}s`] = r.value.slice(0, limit);
                else errors[k] = (r.reason as Error).message;
            });
            return toToolResult(Object.keys(errors).length ? { ...out, errors } : out);
        },
    },
    {
        name: 'search_transcripts',
        title: 'Search what agents said and did',
        description: 'Full-text search over agent run and terminal transcripts: "why did the coder change the auth middleware?". Optional `project_id`, `agent_id`, `kind` (run | terminal). Returns the matching runs or sessions with snippets.',
        group_name: 'SEARCH',
        sort_order: 2,
        audience: 'all',
        risk: 'read',
        inputSchema: {
            query: z.string().min(2).max(200),
            project_id: z.string().min(1).optional(),
            agent_id: z.string().min(1).optional(),
            kind: z.enum(['run', 'terminal']).optional(),
        },
        handler: async (a: { query: string; project_id?: string; agent_id?: string; kind?: 'run' | 'terminal' }, { client }) => {
            const params = new URLSearchParams(defined({ q: a.query, project_id: a.project_id, agent_id: a.agent_id, kind: a.kind }));
            return toToolResult(await client.call('GET', `/api/search/transcripts?${params.toString()}`));
        },
    },
    {
        name: 'get_dashboard',
        title: "What's going on",
        description: 'The dashboard: KPIs (open work, spend), items awaiting the person, the queue and each pipeline’s state. Use it for "what needs me?" or "how are things going?".',
        group_name: 'SEARCH',
        sort_order: 3,
        audience: 'assistant',
        risk: 'read',
        inputSchema: {},
        handler: async (_args, { client }) => toToolResult(await client.call('GET', '/api/dashboard')),
    },
];
