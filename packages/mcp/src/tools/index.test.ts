// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AGENT_REGISTRY, MCP_DIRECT_TOOLS, registerAllTools } from './index.js';
import type { IApiClient } from '../api-client.js';

function capture(): { server: McpServer; names: string[]; handlers: Array<(a: unknown) => unknown> } {
    const names: string[] = [];
    const handlers: Array<(a: unknown) => unknown> = [];
    const server = {
        registerTool: (name: string, _meta: unknown, handler: (a: unknown) => unknown) => {
            names.push(name);
            handlers.push(handler);
        },
    } as unknown as McpServer;
    return { server, names, handlers };
}

describe('registerAllTools', () => {
    it('registers only the core tools and the discovery pair', () => {
        const { server, names } = capture();
        registerAllTools(server, {} as IApiClient);
        expect(names).toEqual(['search_tools', 'call_tool', 'search', 'get_item', 'create_sub_task', 'update_item_fields', 'change_item_status', 'add_comment']);
        expect(MCP_DIRECT_TOOLS.map((t) => t.name)).toEqual(names);
    });

    it('wires each registered handler to the client', async () => {
        const { server, handlers } = capture();
        const getItemFull = async () => ({ ok: 1 });
        registerAllTools(server, { getItemFull } as unknown as IApiClient);
        const res = (await handlers[3]?.({ issue_type: 'task', id: 't1' })) as { content: Array<{ text: string }> };
        expect(JSON.parse(res.content[0]?.text ?? '')).toEqual({ ok: 1 });
    });

    it('lets agents reach no assistant-only tool', () => {
        expect(AGENT_REGISTRY.every((t) => t.audience === 'all')).toBe(true);
    });

    it('brings back none of the pre-2026-07 camelCase names', () => {
        const all = [...MCP_DIRECT_TOOLS, ...AGENT_REGISTRY].map((t) => t.name);
        for (const legacy of ['listAgents', 'createAgent', 'updateItem', 'transitionItemStatus', 'addCommentToItem', 'setReminder', 'listProjects', 'sendExternalNotification']) {
            expect(all).not.toContain(legacy);
        }
    });
});
