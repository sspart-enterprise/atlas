// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import type { IApiClient } from '../api-client.js';
import { ALL_TOOL_REGISTRATIONS } from '../registrations.js';
import { AGENT_REGISTRY } from './index.js';
import { metaTools, runTool, searchTools } from './meta.js';

const text = (r: { content: Array<{ type: string; text?: string }> }) => (r.content[0] as { text: string }).text;

describe('search_tools', () => {
    it('finds a tool by its words and returns its argument schema', () => {
        const { matches } = searchTools(ALL_TOOL_REGISTRATIONS, { query: 'snooze reminder' });
        expect(matches.map((m) => m.name)).toEqual(['snooze_reminder']);
        expect(matches[0]?.input_schema).toMatchObject({ type: 'object', required: ['id', 'minutes'] });
    });

    it('filters by group and gives names only when many match', () => {
        const { matches, note } = searchTools(ALL_TOOL_REGISTRATIONS, { group: 'ITEMS' });
        expect(matches.every((m) => m.group === 'ITEMS')).toBe(true);
        expect(matches[0]).not.toHaveProperty('input_schema');
        expect(note).toMatch(/match/);
    });

    it('never shows an agent the assistant-only tools', async () => {
        const [search] = metaTools(AGENT_REGISTRY);
        const res = await search!.handler({ query: 'workflow' }, { client: {} as IApiClient });
        expect(text(res)).not.toContain('create_workflow');
        const agents = searchTools(AGENT_REGISTRY, { group: 'AGENTS' }).matches.map((m) => m.name);
        expect(agents.sort()).toEqual(['get_agent', 'get_agent_memory', 'list_agents', 'update_agent_memory']);
    });
});

describe('call_tool', () => {
    const client = { getProject: async (id: string) => ({ id }) } as unknown as IApiClient;

    it('runs the named tool with parsed args', async () => {
        const call = metaTools(ALL_TOOL_REGISTRATIONS)[1]!;
        expect(JSON.parse(text(await call.handler({ name: 'get_project', args: { id: 'p1' } }, { client })))).toEqual({ id: 'p1' });
    });

    it('answers an unknown name or bad args with an error the model can act on', async () => {
        const unknown = await runTool(ALL_TOOL_REGISTRATIONS, 'nope', {}, { client });
        expect(unknown.isError).toBe(true);
        expect(text(unknown)).toMatch(/search_tools/);
        const bad = await runTool(ALL_TOOL_REGISTRATIONS, 'get_project', undefined, { client });
        expect(bad.isError).toBe(true);
        expect(text(bad)).toMatch(/Invalid arguments for get_project/);
    });

    it('refuses an assistant-only tool over an agent connection', async () => {
        const res = await runTool(AGENT_REGISTRY, 'delete_agent', { id: 'a' }, { client });
        expect(res.isError).toBe(true);
    });
});
