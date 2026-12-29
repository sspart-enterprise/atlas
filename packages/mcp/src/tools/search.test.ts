// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { AtlasApiError, type IApiClient } from '../api-client.js';
import { ALL_TOOL_REGISTRATIONS } from '../registrations.js';

const tool = (name: string) => ALL_TOOL_REGISTRATIONS.find((r) => r.name === name)!;
const json = (r: { content: Array<{ type: string; text?: string }> }) => JSON.parse((r.content[0] as { text: string }).text) as Record<string, unknown>;
const notFound = () => new AtlasApiError(404, 'u', 'not found');

function fake(over: Partial<Record<keyof IApiClient, unknown>>): { client: IApiClient; calls: unknown[][] } {
    const calls: unknown[][] = [];
    const client = new Proxy(
        {},
        {
            get: (_t, prop: string) => async (...args: unknown[]) => {
                calls.push([prop, ...args]);
                const v = (over as Record<string, unknown>)[prop];
                return typeof v === 'function' ? (v as (...a: unknown[]) => unknown)(...args) : v;
            },
        },
    ) as IApiClient;
    return { client, calls };
}

describe('search', () => {
    it('looks across every kind and matches words in names and descriptions', async () => {
        const { client, calls } = fake({
            call: async (_m: string, path: string) =>
                path.startsWith('/api/search')
                    ? [{ issue_type: 'task', issue_id: 'ATL-1', title: 'Login bug', status: 'ready', project_id: 'p1', rank: 1, description: 'long' }]
                    : [{ id: 'w1', name: 'Login fixer', project_id: 'p1', graph: {} }, { id: 'w2', name: 'Release' }],
            listProjects: [{ id: 'p1', name: 'Login service', issue_key_prefix: 'ATL' }, { id: 'p2', name: 'Billing' }],
            listAgents: [{ id: 'qa', name: 'QA', description: 'tests login' }, { id: 'doc', name: 'Docs' }],
            listReminders: [{ id: 1, label: 'Check login PR', status: 'active' }],
        });
        const out = json(await tool('search').handler({ query: 'Login', status: 'ready', labels: ['bug', 'fe'] }, { client }));
        expect(out['items']).toEqual([{ issue_type: 'task', issue_id: 'ATL-1', title: 'Login bug', status: 'ready', project_id: 'p1' }]);
        expect(out['projects']).toEqual([{ id: 'p1', name: 'Login service', issue_key_prefix: 'ATL' }]);
        expect((out['agents'] as unknown[]).length).toBe(1);
        expect(out['workflows']).toEqual([{ id: 'w1', name: 'Login fixer', project_id: 'p1' }]);
        expect((out['reminders'] as unknown[]).length).toBe(1);
        expect(calls.find((c) => String(c[2]).startsWith('/api/search'))?.[2]).toBe('/api/search?q=Login&status=ready&labels=bug%2Cfe&limit=10');
    });

    it('reads an item key directly, a sub-task after the Task route misses', async () => {
        const { client } = fake({
            getItemFull: async (type: string) => {
                if (type === 'task') throw notFound();
                return { sub_task: { id: 'ATL-7', title: 'Part', status: 'draft', project_id: 'p1', description: 'x' } };
            },
        });
        const out = json(await tool('search').handler({ query: 'atl-7', kinds: ['item'] }, { client }));
        expect(out['items']).toEqual([{ issue_type: 'sub_task', id: 'ATL-7', title: 'Part', status: 'draft', project_id: 'p1' }]);
    });

    it('falls back to text search for an unknown key, and filters projects and workflows by project', async () => {
        const { client, calls } = fake({
            getItemFull: async () => {
                throw notFound();
            },
            call: async () => [],
            listProjects: [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }],
        });
        const out = json(await tool('search').handler({ query: 'ATL-99', kinds: ['item'] }, { client }));
        expect(out['items']).toEqual([]);
        const scoped = json(await tool('search').handler({ kinds: ['project', 'workflow'], project_id: 'p2', limit: 1 }, { client }));
        expect(scoped['projects']).toEqual([{ id: 'p2', name: 'B' }]);
        expect(calls.at(-1)?.[2]).toBe('/api/workflows?project_id=p2');
        await tool('search').handler({ kinds: ['item'], item_type: 'task', assignee_agent_id: 'coder', updated: 'today' }, { client });
        expect(calls.at(-1)?.[2]).toBe('/api/search?type=task&agent_id=coder&updated=today&limit=10');
    });

    it('reports a kind the caller may not read without hiding the rest', async () => {
        const { client } = fake({
            listAgents: async () => {
                throw new Error('Atlas API 403');
            },
            listReminders: [],
        });
        const out = json(await tool('search').handler({ kinds: ['agent', 'reminder'] }, { client }));
        expect(out).toEqual({ reminders: [], errors: { agent: 'Atlas API 403' } });
    });
});

describe('issue_type is optional', () => {
    it('get_item reads a Task in one call and a sub-task after a 404', async () => {
        const task = fake({ getItemFull: { task: { id: 'ATL-1' } } });
        await tool('get_item').handler({ id: 'ATL-1' }, { client: task.client });
        expect(task.calls).toEqual([['getItemFull', 'task', 'ATL-1']]);

        const sub = fake({
            getItemFull: async (type: string) => {
                if (type === 'task') throw notFound();
                return { sub_task: {} };
            },
        });
        await tool('get_item').handler({ id: 'ATL-2' }, { client: sub.client });
        expect(sub.calls.map((c) => c[1])).toEqual(['task', 'sub_task']);
    });

    it('a write detects the kind first', async () => {
        const { client, calls } = fake({
            getItemFull: async () => {
                throw notFound();
            },
        });
        await tool('change_item_status').handler({ id: 'ATL-2', status: 'done' }, { client });
        expect(calls.at(-1)).toEqual(['transitionItemStatus', 'sub_task', 'ATL-2', 'done', false, null]);
        const task = fake({ getItemFull: {} });
        await tool('delete_item').handler({ id: 'ATL-1' }, { client: task.client });
        expect(task.calls.at(-1)).toEqual(['deleteItem', 'task', 'ATL-1']);
    });

    it('passes on errors other than a 404', async () => {
        const { client } = fake({
            getItemFull: async () => {
                throw new AtlasApiError(500, 'u', 'boom');
            },
        });
        await expect(tool('add_comment').handler({ id: 'ATL-1', body: 'x' }, { client })).rejects.toThrow(/500/);
        await expect(tool('get_item').handler({ id: 'ATL-1' }, { client })).rejects.toThrow(/500/);
    });
});
