// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import type { IApiClient } from '../api-client.js';
import {
    IssuePrioritySchema,
    IssueStatusSchema,
    IssueTypeSchema,
    ItemLabelsOptionalSchema,
    WORKTREE_BRANCH_RE_SOURCE,
} from '@atlas/shared';
import type { IssueType } from '@atlas/shared';
import type { ToolRegistration } from '../registrations.js';
import { AtlasApiError } from '../api-client.js';
import { itemTypeOf, resolveAgentId, toToolResult } from './util.js';

// ADR 0051 — one tool per item action (was search_item / create_item /
// get_item / update_item{9 actions} / delete_item). Finding items is the
// cross-kind `search` (tools/search.ts). `get_item`,
// `create_sub_task`, `update_item_fields`, `change_item_status` and
// `add_comment` are core: what an agent inside a run uses on every Task.

const ITEM_REF = {
    id: z.string().min(1).describe('The item key, e.g. ATL-12'),
    issue_type: IssueTypeSchema.optional().describe('task | sub_task; detected from the id when left out'),
};
const AGENT_CREDIT = {
    agent_id: z.string().min(1).optional().describe('Your own agent id, to credit the activity event to you'),
};

const COMMON_CREATE = {
    title: z.string().min(1).max(500),
    description: z.string().optional(),
    priority: IssuePrioritySchema.optional(),
    acceptance_criteria: z.string().optional(),
    assignee_agent_id: z.string().nullable().optional(),
    reporter_agent_id: z.string().nullable().optional(),
    labels: ItemLabelsOptionalSchema,
};

// `.strict()` at the MCP boundary surfaces typos as 400s instead of the API
// silently dropping unknown keys.
const PatchSchema = z
    .object({
        title: z.string().min(1).max(500).optional(),
        description: z.string().optional(),
        priority: IssuePrioritySchema.optional(),
        acceptance_criteria: z.string().optional(),
        // Task-only (UpdateTaskSchema); the sub-task route rejects them.
        spec_md: z.string().nullable().optional(),
        pr_url: z.string().nullable().optional(),
        worktree_branch: z.string().regex(new RegExp(WORKTREE_BRANCH_RE_SOURCE)).nullable().optional(),
        reporter_agent_id: z.string().nullable().optional(),
        // Replaces the whole array; to append, get_item → merge → send.
        labels: ItemLabelsOptionalSchema,
    })
    .strict();

const ROUTING_NOTE =
    'An agent inside a workflow run must NOT use this to route work: the API answers 409 while a run holds the item; report through the `atlas-outcome` block instead.';

type Ref = { issue_type?: IssueType; id: string; agent_id?: string };

export const ITEM_TOOLS: ToolRegistration[] = [
    {
        name: 'get_item',
        title: 'Read an item with its full context',
        description:
            'One item with everything around it: the item (under `task` or `sub_task`), its parent Task or its `sub_tasks`, `project`, `comments` (oldest first), `related_links` (both directions), `external_links` (PRs), recent `activity`.',
        group_name: 'ITEMS',
        sort_order: 21,
        audience: 'all',
        risk: 'read',
        core: true,
        inputSchema: ITEM_REF,
        handler: async ({ issue_type, id }: Ref, { client }) => {
            if (issue_type) return toToolResult(await client.getItemFull(issue_type, id));
            // One round trip for a Task; a sub-task id answers 404 there.
            try {
                return toToolResult(await client.getItemFull('task', id));
            } catch (err) {
                if (err instanceof AtlasApiError && err.status === 404) return toToolResult(await client.getItemFull('sub_task', id));
                throw err;
            }
        },
    },
    {
        name: 'create_task',
        title: 'Create a Task',
        description:
            'Create a top-level Task in a project: the unit of work a workflow runs on. Required: `project_id`, `title`. Optional: `description`, `acceptance_criteria`, `priority` (default normal), `assignee_agent_id`, `reporter_agent_id`, `labels` (≤20, ≤40 chars each).',
        group_name: 'ITEMS',
        sort_order: 23,
        audience: 'all',
        risk: 'write',
        inputSchema: { project_id: z.string().min(1), ...COMMON_CREATE, ...AGENT_CREDIT },
        handler: async (args: { agent_id?: string } & Parameters<IApiClient['createTask']>[0], { client }) => {
            const { agent_id, ...payload } = args;
            return toToolResult(await client.createTask(payload, resolveAgentId(agent_id)));
        },
    },
    {
        name: 'create_sub_task',
        title: 'Create a Sub-task under a Task',
        description:
            'Create a Sub-task: a piece of its Task’s work. Required: `task_id`, `title`. Optional: `status` (default draft), `description`, `acceptance_criteria`, `priority`, `assignee_agent_id`, `reporter_agent_id`, `labels`.',
        group_name: 'ITEMS',
        sort_order: 24,
        audience: 'all',
        risk: 'write',
        core: true,
        inputSchema: { task_id: z.string().min(1), status: IssueStatusSchema.optional(), ...COMMON_CREATE, ...AGENT_CREDIT },
        handler: async (args: { agent_id?: string } & Parameters<IApiClient['createSubTask']>[0], { client }) => {
            const { agent_id, ...payload } = args;
            return toToolResult(await client.createSubTask(payload, resolveAgentId(agent_id)));
        },
    },
    {
        name: 'update_item_fields',
        title: "Edit an item's fields",
        description:
            '`patch` takes `title`, `description`, `priority`, `acceptance_criteria`, `labels` (replaces the array). Task only: `spec_md`, `pr_url`, `reporter_agent_id`, `worktree_branch` (`<prefix>/<role>/<id>`, e.g. `atlas/wf/ATL-2`).',
        group_name: 'ITEMS',
        sort_order: 25,
        audience: 'all',
        risk: 'write',
        core: true,
        inputSchema: { ...ITEM_REF, patch: PatchSchema, ...AGENT_CREDIT },
        handler: async (a: Ref & { patch: Record<string, unknown> }, { client }) =>
            toToolResult(await client.updateItem(await itemTypeOf(client, a.id, a.issue_type), a.id, a.patch, resolveAgentId(a.agent_id))),
    },
    {
        name: 'change_item_status',
        title: "Change an item's status",
        description: `Move an item to \`status\`; the status machine refuses illegal moves. ${ROUTING_NOTE}`,
        group_name: 'ITEMS',
        sort_order: 26,
        audience: 'all',
        risk: 'write',
        core: true,
        // No `override`: it bypasses the status machine and the MCP caller is never the Owner; the Web UI has it.
        inputSchema: { ...ITEM_REF, status: z.string().min(1), ...AGENT_CREDIT },
        handler: async (a: Ref & { status: string }, { client }) =>
            toToolResult(await client.transitionItemStatus(await itemTypeOf(client, a.id, a.issue_type), a.id, a.status, false, resolveAgentId(a.agent_id))),
    },
    {
        name: 'assign_item',
        title: 'Assign or unassign an item',
        description: `Set \`assignee_agent_id\` (null unassigns). Inactive agents are refused. ${ROUTING_NOTE}`,
        group_name: 'ITEMS',
        sort_order: 27,
        audience: 'all',
        risk: 'write',
        inputSchema: { ...ITEM_REF, assignee_agent_id: z.string().nullable(), ...AGENT_CREDIT },
        handler: async (a: Ref & { assignee_agent_id: string | null }, { client }) =>
            toToolResult(await client.assignItem(await itemTypeOf(client, a.id, a.issue_type), a.id, a.assignee_agent_id, resolveAgentId(a.agent_id))),
    },
    {
        name: 'add_comment',
        title: 'Comment on an item',
        description: 'Post `body` (markdown) on an item. `agent_id` sets the avatar.',
        group_name: 'ITEMS',
        sort_order: 28,
        audience: 'all',
        risk: 'write',
        core: true,
        inputSchema: { ...ITEM_REF, body: z.string().min(1), ...AGENT_CREDIT },
        handler: async (a: Ref & { body: string }, { client }) =>
            toToolResult(
                // Always `agent`: an MCP caller must not post as the Owner (the Web UI does that).
                await client.addComment({ issue_type: await itemTypeOf(client, a.id, a.issue_type), issue_id: a.id, body: a.body, author: 'agent', agent_id: resolveAgentId(a.agent_id) }),
            ),
    },
    {
        name: 'link_items',
        title: 'Link two items',
        description:
            'Link this item (`from`) to `to_id` with `relation_type`: `depends_on` (directed, cycles refused), `relates_to` (undirected) or `tested_by` (QA → dev). Idempotent.',
        group_name: 'ITEMS',
        sort_order: 29,
        audience: 'all',
        risk: 'write',
        inputSchema: { ...ITEM_REF, to_id: z.string().min(1), relation_type: z.enum(['relates_to', 'depends_on', 'tested_by']), ...AGENT_CREDIT },
        handler: async (a: Ref & { to_id: string; relation_type: 'relates_to' | 'depends_on' | 'tested_by' }, { client }) =>
            toToolResult(
                await client.createItemLink({ from_type: await itemTypeOf(client, a.id, a.issue_type), from_id: a.id, to_id: a.to_id, relation_type: a.relation_type }, resolveAgentId(a.agent_id)),
            ),
    },
    {
        name: 'unlink_items',
        title: 'Remove a link between items',
        description: 'Delete an item link by `link_id` (from get_item → `related_links[].id`).',
        group_name: 'ITEMS',
        sort_order: 30,
        audience: 'all',
        risk: 'write',
        inputSchema: { link_id: z.number().int().positive(), ...AGENT_CREDIT },
        handler: async (a: { link_id: number; agent_id?: string }, { client }) => {
            await client.deleteItemLink(a.link_id, resolveAgentId(a.agent_id));
            return toToolResult({ deleted: true, link_id: a.link_id });
        },
    },
    {
        name: 'add_external_link',
        title: 'Attach a pull request link',
        description:
            'Attach a PR / MR `url` on one of your git hosts (GitHub `/pull/N`, GitLab `/-/merge_requests/N`, Bitbucket `/pull-requests/N`). Optional `title`. Idempotent on (item, url).',
        group_name: 'ITEMS',
        sort_order: 31,
        audience: 'all',
        risk: 'write',
        inputSchema: { ...ITEM_REF, url: z.string().url().max(2_000), title: z.string().max(500).optional(), ...AGENT_CREDIT },
        handler: async (a: Ref & { url: string; title?: string }, { client }) => {
            const ext: Parameters<IApiClient['createItemExternalLink']>[0] = { issue_type: await itemTypeOf(client, a.id, a.issue_type), issue_id: a.id, link_kind: 'pull_request', url: a.url };
            if (a.title !== undefined) ext.title = a.title;
            return toToolResult(await client.createItemExternalLink(ext, resolveAgentId(a.agent_id)));
        },
    },
    {
        name: 'remove_external_link',
        title: 'Remove a pull request link',
        description: 'Delete an external link by `link_id` (from get_item → `external_links[].id`).',
        group_name: 'ITEMS',
        sort_order: 32,
        audience: 'all',
        risk: 'write',
        inputSchema: { link_id: z.number().int().positive() },
        handler: async ({ link_id }: { link_id: number }, { client }) => {
            await client.deleteItemExternalLink(link_id);
            return toToolResult({ deleted: true, link_id });
        },
    },
    {
        name: 'prune_item_history',
        title: "Prune an item's agent history",
        description:
            'Hard-delete every agent-authored comment and activity row on the item older than `before_time` (ISO, at least 1 hour ago). Owner comments are always kept. Returns the counts and writes a `history_pruned` audit event. Not recoverable.',
        group_name: 'ITEMS',
        sort_order: 33,
        audience: 'all',
        risk: 'destructive',
        inputSchema: { ...ITEM_REF, before_time: z.string().datetime({ offset: true }), ...AGENT_CREDIT },
        handler: async (a: Ref & { before_time: string }, { client }) =>
            toToolResult(await client.pruneItemHistory(await itemTypeOf(client, a.id, a.issue_type), a.id, a.before_time, resolveAgentId(a.agent_id))),
    },
    {
        name: 'delete_item',
        title: 'Delete an item',
        description: 'Permanently delete an item; a Task takes its sub-tasks with it. The activity log loses its context.',
        group_name: 'ITEMS',
        sort_order: 34,
        audience: 'all',
        risk: 'destructive',
        inputSchema: ITEM_REF,
        handler: async ({ issue_type, id }: Ref, { client }) => {
            const type = await itemTypeOf(client, id, issue_type);
            await client.deleteItem(type, id);
            return toToolResult({ deleted: true, issue_type: type, id });
        },
    },
    {
        name: 'edit_comment',
        title: 'Edit a comment',
        description: 'Replace the `body` of comment `comment_id` (from get_item → `comments[].id`). Only your own comments, unless you are a project admin.',
        group_name: 'ITEMS',
        sort_order: 35,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { comment_id: z.number().int().positive(), body: z.string().min(1) },
        handler: async ({ comment_id, body }: { comment_id: number; body: string }, { client }) =>
            toToolResult(await client.call('PATCH', `/api/comments/${comment_id}`, { body })),
    },
    {
        name: 'delete_comment',
        title: 'Delete a comment',
        description: 'Delete comment `comment_id`. Only your own comments, unless you are a project admin.',
        group_name: 'ITEMS',
        sort_order: 36,
        audience: 'assistant',
        risk: 'destructive',
        inputSchema: { comment_id: z.number().int().positive() },
        handler: async ({ comment_id }: { comment_id: number }, { client }) => {
            await client.call('DELETE', `/api/comments/${comment_id}`);
            return toToolResult({ deleted: true, comment_id });
        },
    },
    {
        name: 'list_labels',
        title: 'List labels in use',
        description: 'The labels items carry (optionally in one project), so new items reuse them instead of inventing near-duplicates.',
        group_name: 'ITEMS',
        sort_order: 37,
        audience: 'all',
        risk: 'read',
        inputSchema: { project_id: z.string().min(1).optional() },
        handler: async ({ project_id }: { project_id?: string }, { client }) =>
            toToolResult(await client.call('GET', `/api/labels${project_id ? `?project_id=${encodeURIComponent(project_id)}` : ''}`)),
    },
];
