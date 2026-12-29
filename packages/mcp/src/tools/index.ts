// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { IApiClient } from '../api-client.js';
import { ALL_TOOL_REGISTRATIONS, type ToolRegistration } from '../registrations.js';
import { metaTools } from './meta.js';

/** What an agent's MCP connection can reach: `all`-audience tools only. */
export const AGENT_REGISTRY: ToolRegistration[] = ALL_TOOL_REGISTRATIONS.filter((r) => r.audience === 'all');

/** Registered directly: the core tools plus the two discovery tools. */
export const MCP_DIRECT_TOOLS: ToolRegistration[] = [...metaTools(AGENT_REGISTRY), ...AGENT_REGISTRY.filter((r) => r.core)];

export function registerAllTools(server: McpServer, client: IApiClient): void {
    for (const t of MCP_DIRECT_TOOLS) {
        server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.inputSchema }, (args) => t.handler(args, { client }));
    }
}
