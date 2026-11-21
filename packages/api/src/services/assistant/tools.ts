import { randomUUID } from 'node:crypto';
import type { IChatApproval, ICheckoutPrepareResult, ICommandRunResult } from '@atlas/shared';
import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import { createApiClient } from '@atlas/mcp/api-client';
import { ALL_TOOL_REGISTRATIONS, type ToolRegistration } from '@atlas/mcp/registrations';
import { z } from 'zod';
import { apiPort } from '../../config.js';
import { db } from '../../db/kysely-client.js';
import { mintChatToken } from '../run-token.js';
import { callRunner } from '../runner-rpc.js';
import { secretValues, toRunnerRepo, userRunner } from '../runner-exec.js';
import { redactSecretValues } from '../project-setup-runner.js';
import { projectReposService } from '../project-repos.js';

// ADR 0050 — the assistant's tools. The MCP registrations are reused as they
// are: each one calls the REST API over loopback with a chat token, so every
// call passes the same routes and role checks as the person would. The few
// tools MCP lacks (workflows, scripts) do the same through `api()`.

const MCP_GROUPS = new Set<ToolRegistration['group_name']>(['ITEMS', 'PROJECTS', 'REMINDERS', 'NOTIFICATIONS']);
/** These wait for the person to approve before they run. */
export const GATED_TOOLS = new Set(['delete_item', 'run_script']);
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

async function api(c: IToolContext, method: string, path: string, body?: unknown): Promise<string> {
    const res = await fetch(`${apiBase()}${path}`, {
        method,
        headers: { Authorization: `Bearer ${tokenFor(c)}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    // The model reads the refusal and explains it; it is not an exception.
    return res.ok ? clip(text) : `Error ${res.status}: ${clip(text)}`;
}

async function runMcp(reg: ToolRegistration, args: unknown, c: Pick<IToolContext, 'conversationId' | 'userId'>): Promise<string> {
    const client = createApiClient({ apiBase: apiBase(), requestTimeoutMs: 30_000, bearerToken: tokenFor(c), boundAgentId: '' });
    try {
        const result = await reg.handler(args, { client });
        const text = result.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
        return clip(result.isError ? `Error: ${text}` : text);
    } catch (err) {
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
    const ref = { run_id: id, repos: [toRunnerRepo(repo)], branch: `atlas/${id}` };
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

/** What an approved call does; the result goes back to the model as the tool's answer. */
export async function executeApproved(approval: IChatApproval, userId: string): Promise<string> {
    const c = { conversationId: approval.conversation_id, userId };
    if (approval.tool_name === 'run_script') return runScript(userId, approval.args as { project_id: string; repo_id?: string; command: string });
    const reg = ALL_TOOL_REGISTRATIONS.find((r) => r.name === approval.tool_name);
    /* v8 ignore next -- only GATED_TOOLS are ever stored */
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

export function buildTools(c: IToolContext): StructuredToolInterface[] {
    const mcp = ALL_TOOL_REGISTRATIONS.filter((r) => MCP_GROUPS.has(r.group_name)).map((reg) =>
        tool(
            async (args: Record<string, unknown>) => (GATED_TOOLS.has(reg.name) ? askApproval(c, reg.name, args) : runMcp(reg, args, c)),
            { name: reg.name, description: reg.description, schema: z.object(reg.inputSchema) },
        ),
    );
    const native = [
        tool(async ({ project_id }) => api(c, 'GET', `/api/workflows${project_id ? `?project_id=${encodeURIComponent(project_id)}` : ''}`), {
            name: 'list_workflows',
            description: 'List the workflows the user can see (id, name, project). A workflow is the pipeline of agents and scripts that works on a Task.',
            schema: z.object({ project_id: z.string().optional().describe('Only this project’s workflows') }),
        }),
        tool(async ({ workflow_id, item_id }) => api(c, 'POST', `/api/workflows/${encodeURIComponent(workflow_id)}/runs`, { item_id }), {
            name: 'start_workflow_run',
            description: 'Start a workflow run on a Task (the agents start working on it). Returns the run id.',
            schema: z.object({ workflow_id: z.string(), item_id: z.string().describe('The Task id, e.g. from create_item or search_item') }),
        }),
        tool(async ({ run_id }) => api(c, 'GET', `/api/workflow-runs/${encodeURIComponent(run_id)}`), {
            name: 'get_workflow_run',
            description: 'The status of a workflow run: which step it is on, whether it passed or failed.',
            schema: z.object({ run_id: z.string() }),
        }),
        tool(async () => api(c, 'GET', '/api/workflow-queue'), {
            name: 'get_workflow_queue',
            description: 'Tasks queued for or waiting on a workflow, and why they wait.',
            schema: z.object({}),
        }),
        tool(async (args) => askApproval(c, 'run_script', args), {
            name: 'run_script',
            description:
                "Run a shell command in a fresh checkout of a project's repo on the user's own Atlas runner (e.g. tests, a build, git log). The user must approve it first. Returns the exit status and output.",
            schema: z.object({
                project_id: z.string(),
                repo_id: z.string().optional().describe("Defaults to the project's first repo"),
                command: z.string().min(1).max(4000),
            }),
        }),
    ];
    return [...mcp, ...native];
}
