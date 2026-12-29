// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import type { ToolRegistration } from '../registrations.js';
import { toToolResult } from './util.js';

// Projects, read-only: where work lands, and the repos a script or workflow uses.
export const PROJECT_TOOLS: ToolRegistration[] = [
    {
        name: 'list_projects',
        title: 'List projects',
        description: 'Every project you can see: id, name, issue_key_prefix, default_branch and repos. Use the id, never the name, in other tools.',
        group_name: 'PROJECTS',
        sort_order: 40,
        audience: 'all',
        risk: 'read',
        inputSchema: {},
        handler: async (_args, { client }) => toToolResult(await client.listProjects()),
    },
    {
        name: 'get_project',
        title: 'Get a project',
        description: 'One project by `id`: branch, repos, guardrails context.',
        group_name: 'PROJECTS',
        sort_order: 41,
        audience: 'all',
        risk: 'read',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => toToolResult(await client.getProject(id)),
    },
    {
        name: 'list_project_repos',
        title: "List a project's repos",
        description: 'The git repos of project `id`: id, name, default_branch, git_url.',
        group_name: 'PROJECTS',
        sort_order: 42,
        audience: 'all',
        risk: 'read',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => toToolResult(await client.call('GET', `/api/projects/${encodeURIComponent(id)}/repos`)),
    },
];
