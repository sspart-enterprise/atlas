// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import type { IChatApproval, ICheckoutPrepareResult, ICommandRunResult } from '@atlas/shared';
import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import { createApiClient } from '@atlas/mcp/api-client';
import { ALL_TOOL_REGISTRATIONS, type ToolRegistration } from '@atlas/mcp/registrations';
import { searchTools } from '@atlas/mcp/meta';
import { z } from 'zod';
import { apiPort } from '../../config.js';
import { db } from '../../db/kysely-client.js';
import { mintChatToken } from '../run-token.js';
import { callRunner } from '../runner-rpc.js';
import { secretValues, toRunnerRepo, userRunner } from '../runner-exec.js';
import { redactSecretValues } from '../project-setup-runner.js';
import { projectReposService } from '../project-repos.js';
import { forget, remember } from './memory.js';

// ADR 0050 / 0051 — the assistant's tools are the whole Atlas catalog
// (`@atlas/mcp/registrations`, every audience) plus `run_script`. Each call
// goes to the REST API over loopback with a chat token, so it passes the same
// routes and role checks as the person would. The model gets a few tools
// directly and finds the rest with `search_tools`, then runs them with
// `call_tool`; a destructive or `confirm` tool waits for the person's approval.

const SCRIPT_TIMEOUT_MS = 300_000;
const MAX_RESULT_CHARS = 12_000;

export interface IToolContext {
    conversationId: string;
    userId: string;
    onApproval: (approval: IChatApproval) => Promise<void>;
}

const apiBase = () => `http://127.0.0.1:${apiPort()}`;
const tokenFor = (c: Pick<IToolContext, 'conversationId' | 'userId'>) => mintChatToken({ conversation_id: c.conversationId, user_id: c.userId });

/** pg hands timestamptz back as a Date; the API speaks ISO strings. */
export function iso(v: unknown): string {
    return new Date(v as string | Date).toISOString();
}

function clip(text: string): string {
    return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n…(truncated)` : text;
}

async function runMcp(reg: ToolRegistration, args: unknown, c: Pick<IToolContext, 'conversationId' | 'userId'>): Promise<string> {
    const client = createApiClient({ apiBase: apiBase(), requestTimeoutMs: 30_000, bearerToken: tokenFor(c), boundAgentId: '' });
    try {
        const result = await reg.handler(args, { client });
        // Catalog handlers answer with one text part (toToolResult); refusals arrive as thrown AtlasApiErrors.
        return clip(result.content.map((p) => (p as { text: string }).text).join('\n'));
    } catch (err) {
        // The model reads the refusal (role, validation, graph_errors) and explains or fixes it.
        return `Error: ${(err as Error).message}`;
    }
}

async function isMember(userId: string, projectId: string): Promise<boolean> {
    const user = await db.selectFrom('users').select('org_role').where('id', '=', userId).executeTakeFirst();
    if (user?.org_role === 'admin') return true;
    const row = await db.selectFrom('project_access').select('role').where('project_id', '=', projectId).where('user_id', '=', userId).executeTakeFirst();
    return row?.role === 'member' || row?.role === 'admin';
}

/** A command in a fresh checkout of one project repo, on the person's own runner. */
async function runScript(userId: string, args: { project_id: string; repo_id?: string; command: string }): Promise<string> {
    if (!(await isMember(userId, args.project_id))) return 'Error: you need the member role on this project to run scripts in it.';
    const repos = await projectReposService.list(args.project_id);
    const repo = args.repo_id ? repos.find((r) => r.id === args.repo_id) : repos[0];
    if (!repo) return 'Error: that project has no such repo.';
    let runnerId: string;
    try {
        runnerId = await userRunner(userId);
    } catch (err) {
        return `Error: ${(err as Error).message}`;
    }
    const id = `chat-${randomUUID()}`;
    const ref = { run_id: id, repos: [await toRunnerRepo(repo, runnerId)], branch: `atlas/${id}` };
    const mask = await secretValues(args.project_id);
    try {
        await callRunner<ICheckoutPrepareResult>(runnerId, 'checkout.prepare', { ...ref, push_upstream: false, commit_message: null });
        const result = await callRunner<ICommandRunResult>(
            runnerId,
            'command.run',
            { ...ref, repo_id: repo.id, command: args.command, timeout_ms: SCRIPT_TIMEOUT_MS, redact: [], log: { step_id: id, step_label: 'Assistant script', repo_name: repo.name } },
            { timeoutMs: SCRIPT_TIMEOUT_MS + 60_000 },
        );
        const text = 'output' in result ? `${result.kind}${result.exit_code === undefined ? '' : ` (exit ${result.exit_code})`}\n${result.output}` : `not run: ${result.reason}`;
        return clip(redactSecretValues(text, mask));
    } catch (err) {
        return `Error: ${redactSecretValues((err as Error).message, mask)}`;
    } finally {
        void callRunner(runnerId, 'git.op', { ...ref, repo_id: repo.id, op: 'cleanup' }).catch(() => undefined);
    }
}

const RunScriptInput = {
    project_id: z.string().min(1),
    repo_id: z.string().optional().describe("Defaults to the project's first repo"),
    command: z.string().min(1).max(4000),
};

/** In the catalog for search_tools; it only ever runs through executeApproved (it needs the runner, not a route). */
const RUN_SCRIPT: ToolRegistration = {
    name: 'run_script',
    title: 'Run a shell command on your runner',
    description:
        "Run a shell command in a fresh checkout of a project's repo on the user's own Atlas runner (tests, a build, git log…). The user approves it first. Returns the exit status and output.",
    group_name: 'PROJECTS',
    sort_order: 43,
    audience: 'assistant',
    risk: 'destructive',
    inputSchema: RunScriptInput,
    /* v8 ignore next -- destructive: call_tool stores an approval instead */
    handler: async () => ({ isError: true, content: [{ type: 'text', text: 'run_script runs only after approval' }] }),
};

/** ADR 0052 — the person's memory: tools that need the person, not a route, so they run here. */
const MEMORY_TOOLS: ToolRegistration[] = [
    {
        name: 'remember',
        title: 'Remember something about the user',
        description: 'Save one short, lasting fact or preference the user told you (their main project, how they like replies, who reviews what) so you know it in later chats. Not for one-off details.',
        group_name: 'TOOLS',
        sort_order: 90,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { fact: z.string().min(1).max(300) },
        /* v8 ignore next -- runs through LOCAL */
        handler: async () => ({ isError: true, content: [{ type: 'text', text: 'remember runs in the assistant' }] }),
    },
    {
        name: 'forget',
        title: 'Forget something about the user',
        description: 'Drop the remembered notes that contain `text`, when the user says it no longer holds or asks you to forget it.',
        group_name: 'TOOLS',
        sort_order: 91,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { text: z.string().min(1).max(300) },
        /* v8 ignore next -- runs through LOCAL */
        handler: async () => ({ isError: true, content: [{ type: 'text', text: 'forget runs in the assistant' }] }),
    },
];

const LOCAL: Record<string, (userId: string, args: Record<string, string>) => Promise<string>> = {
    remember: (userId, a) => remember(userId, String(a['fact'])),
    forget: (userId, a) => forget(userId, String(a['text'])),
};

const ASSISTANT_REGISTRY: ToolRegistration[] = [...ALL_TOOL_REGISTRATIONS, RUN_SCRIPT, ...MEMORY_TOOLS];

/** Bound directly on every turn: the agent core plus what most requests start with. */
const DIRECT = new Set(['get_dashboard', 'create_task', 'list_projects', 'list_workflows', 'start_workflow_run', 'remember', ...ALL_TOOL_REGISTRATIONS.filter((r) => r.core).map((r) => r.name)]);

/** What an approved call does; the result goes back to the model as the tool's answer. */
export async function executeApproved(approval: IChatApproval, userId: string): Promise<string> {
    const c = { conversationId: approval.conversation_id, userId };
    if (approval.tool_name === 'run_script') return runScript(userId, approval.args as { project_id: string; repo_id?: string; command: string });
    const reg = ASSISTANT_REGISTRY.find((r) => r.name === approval.tool_name);
    /* v8 ignore next -- only catalog tools are ever stored */
    if (!reg) return `Error: unknown tool ${approval.tool_name}`;
    return runMcp(reg, approval.args, c);
}

async function askApproval(c: IToolContext, toolName: string, args: Record<string, unknown>): Promise<string> {
    const row = await db
        .insertInto('chat_approvals')
        .values({ conversation_id: c.conversationId, tool_name: toolName, args: JSON.stringify(args) })
        .returning(['id', 'conversation_id', 'tool_name', 'args', 'status', 'result', 'created_at'])
        .executeTakeFirstOrThrow();
    await c.onApproval({ ...row, created_at: iso(row.created_at) });
    return `Waiting for the user to approve this (approval ${row.id}). Tell them what will happen and that they can Approve or Reject it; do not call it again.`;
}

/** Deletes and scripts, and writes that change agents, workflows or speak for the person (`confirm`). */
function needsApproval(reg: ToolRegistration): boolean {
    return reg.risk === 'destructive' || reg.confirm === true;
}

/** Validate, then run, or hold for the person's approval (needsApproval). */
async function invoke(c: IToolContext, name: string, args: unknown): Promise<string> {
    const reg = ASSISTANT_REGISTRY.find((r) => r.name === name);
    if (!reg) return `Error: unknown tool \`${name}\`. Use search_tools to find the right name.`;
    const parsed = z.object(reg.inputSchema).safeParse(args ?? {});
    if (!parsed.success) return `Error: invalid arguments for ${name}: ${z.prettifyError(parsed.error)}`;
    const local = LOCAL[name];
    if (local) return local(c.userId, parsed.data as Record<string, string>).catch((err: unknown) => `Error: ${(err as Error).message}`);
    return needsApproval(reg) ? askApproval(c, name, parsed.data) : runMcp(reg, parsed.data, c);
}

export function buildTools(c: IToolContext): StructuredToolInterface[] {
    const direct = ASSISTANT_REGISTRY.filter((r) => DIRECT.has(r.name)).map((reg) =>
        tool(async (args: Record<string, unknown>) => invoke(c, reg.name, args), { name: reg.name, description: reg.description, schema: z.object(reg.inputSchema) }),
    );
    const groups = [...new Set(ASSISTANT_REGISTRY.map((r) => r.group_name))] as [ToolRegistration['group_name'], ...ToolRegistration['group_name'][]];
    return [
        ...direct,
        tool(async (q: { query?: string; group?: ToolRegistration['group_name'] }) => clip(JSON.stringify(searchTools(ASSISTANT_REGISTRY, q))), {
            name: 'search_tools',
            description: `Find the Atlas tool for anything beyond your direct tools (agents, workflows, reminders, comments, links, scripts…), then run it with call_tool. \`query\`: words to match; \`group\`: ${groups.join(', ')}. Returns names, risk, descriptions and argument schemas.`,
            schema: z.object({ query: z.string().optional(), group: z.enum(groups).optional() }),
        }),
        tool(async ({ name, args }: { name: string; args?: Record<string, unknown> }) => invoke(c, name, args), {
            name: 'call_tool',
            description: 'Run the Atlas tool `name` (from search_tools) with `args` matching its schema. Deletes, scripts and changes to agents or workflows wait for the user’s approval.',
            schema: z.object({ name: z.string().min(1), args: z.record(z.string(), z.unknown()).optional() }),
        }),
    ];
}
