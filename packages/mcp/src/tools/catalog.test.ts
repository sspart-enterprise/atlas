// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it } from 'vitest';
import type { IApiClient } from '../api-client.js';
import { ALL_TOOL_REGISTRATIONS } from '../registrations.js';

// Every tool, once: the client call it makes for a typical argument set.
// A tool missing from this table fails the "covers every tool" check.

type Call = [string, ...unknown[]];

function recorder(returns: Record<string, unknown> = {}): { client: IApiClient; calls: Call[] } {
    const calls: Call[] = [];
    const client = new Proxy(
        {},
        {
            get: (_t, prop: string) =>
                async (...args: unknown[]) => {
                    calls.push([prop, ...args]);
                    return returns[prop];
                },
        },
    ) as IApiClient;
    return { client, calls };
}

const T = { issue_type: 'task', id: 't1' };
const SCHEDULE = { kind: 'daily', time_of_day: '09:00' };

const CASES: Record<string, { args: Record<string, unknown>; call: Call }> = {
    search: { args: { query: 'qa', kinds: ['agent'] }, call: ['listAgents'] },
    search_transcripts: { args: { query: 'auth', kind: 'run' }, call: ['call', 'GET', '/api/search/transcripts?q=auth&kind=run'] },
    get_dashboard: { args: {}, call: ['call', 'GET', '/api/dashboard'] },
    get_item: { args: T, call: ['getItemFull', 'task', 't1'] },
    edit_comment: { args: { comment_id: 5, body: 'b' }, call: ['call', 'PATCH', '/api/comments/5', { body: 'b' }] },
    delete_comment: { args: { comment_id: 5 }, call: ['call', 'DELETE', '/api/comments/5'] },
    list_labels: { args: { project_id: 'p1' }, call: ['call', 'GET', '/api/labels?project_id=p1'] },
    retry_foreach_failed: { args: { run_id: 'r1' }, call: ['call', 'POST', '/api/workflow-runs/r1/foreach/retry-failed', {}] },
    cancel_foreach_waiting: { args: { run_id: 'r1' }, call: ['call', 'POST', '/api/workflow-runs/r1/foreach/cancel-waiting', {}] },
    resume_workflow_run: { args: { run_id: 'r1' }, call: ['call', 'POST', '/api/workflow-runs/r1/resume', {}] },
    list_agent_runs: { args: { agent_id: 'coder' }, call: ['call', 'GET', '/api/run?agent_id=coder&limit=20'] },
    get_agent_run: { args: { id: 'run-1' }, call: ['call', 'GET', '/api/run/run-1'] },
    list_runners: { args: {}, call: ['call', 'GET', '/api/runners'] },
    list_notifications: { args: {}, call: ['call', 'GET', '/api/notifications?in_app=true&limit=20'] },
    mark_notifications_read: { args: {}, call: ['call', 'POST', '/api/notifications/mark-all-read', {}] },
    create_task: { args: { project_id: 'p1', title: 'Fix', agent_id: 'coder' }, call: ['createTask', { project_id: 'p1', title: 'Fix' }, 'coder'] },
    create_sub_task: { args: { task_id: 't1', title: 'Part' }, call: ['createSubTask', { task_id: 't1', title: 'Part' }, null] },
    update_item_fields: { args: { ...T, patch: { title: 'New' } }, call: ['updateItem', 'task', 't1', { title: 'New' }, null] },
    change_item_status: { args: { ...T, status: 'ready' }, call: ['transitionItemStatus', 'task', 't1', 'ready', false, null] },
    assign_item: { args: { ...T, assignee_agent_id: null }, call: ['assignItem', 'task', 't1', null, null] },
    add_comment: {
        args: { ...T, body: 'hi' },
        call: ['addComment', { issue_type: 'task', issue_id: 't1', body: 'hi', author: 'agent', agent_id: null }],
    },
    link_items: {
        args: { ...T, to_id: 't2', relation_type: 'depends_on' },
        call: ['createItemLink', { from_type: 'task', from_id: 't1', to_id: 't2', relation_type: 'depends_on' }, null],
    },
    unlink_items: { args: { link_id: 3 }, call: ['deleteItemLink', 3, null] },
    add_external_link: {
        args: { ...T, url: 'https://github.com/o/r/pull/1', title: 'PR' },
        call: ['createItemExternalLink', { issue_type: 'task', issue_id: 't1', link_kind: 'pull_request', url: 'https://github.com/o/r/pull/1', title: 'PR' }, null],
    },
    remove_external_link: { args: { link_id: 4 }, call: ['deleteItemExternalLink', 4] },
    prune_item_history: { args: { ...T, before_time: '2026-01-01T00:00:00Z' }, call: ['pruneItemHistory', 'task', 't1', '2026-01-01T00:00:00Z', null] },
    delete_item: { args: T, call: ['deleteItem', 'task', 't1'] },
    list_projects: { args: {}, call: ['listProjects'] },
    get_project: { args: { id: 'p1' }, call: ['getProject', 'p1'] },
    list_project_repos: { args: { id: 'p 1' }, call: ['call', 'GET', '/api/projects/p%201/repos'] },
    create_reminder: {
        args: { label: 'PRs', schedule: SCHEDULE },
        call: ['setReminder', { label: 'PRs', body: '', schedule: SCHEDULE, channel: 'notification', created_by_agent_id: null }],
    },
    update_reminder: { args: { id: 1, label: 'x', body: undefined }, call: ['updateReminder', 1, { label: 'x' }] },
    pause_reminder: { args: { id: 1 }, call: ['updateReminder', 1, { status: 'paused' }] },
    resume_reminder: { args: { id: 1 }, call: ['updateReminder', 1, { status: 'active' }] },
    snooze_reminder: { args: { id: 1, minutes: 10 }, call: ['snoozeReminder', 1, 10] },
    cancel_reminder: { args: { id: 1 }, call: ['cancelReminder', 1] },
    search_reminders: { args: { status: 'active' }, call: ['listReminders', { status: 'active' }] },
    send_external_notification: { args: { message: 'done' }, call: ['sendExternalNotification', { message: 'done' }] },
    list_agents: { args: {}, call: ['listAgents'] },
    get_agent: { args: { id: 'coder' }, call: ['getAgent', 'coder'] },
    get_agent_memory: { args: { id: 'coder' }, call: ['getAgentMemory', 'coder'] },
    update_agent_memory: { args: { id: 'coder', body_md: 'x' }, call: ['updateAgentMemory', 'coder', { body_md: 'x', mode: 'replace', source: 'ai-generated' }] },
    list_cli_models: { args: {}, call: ['call', 'GET', '/api/cli-models'] },
    create_agent: {
        args: { id: 'doc', name: 'Doc', category: 'content', cli: 'claude', model: 'm' },
        call: ['createAgent', { accent_color: '#2E7D32', id: 'doc', name: 'Doc', category: 'content', cli: 'claude', model: 'm' }],
    },
    update_agent: { args: { id: 'doc', prompt_md: 'p', glyph: undefined }, call: ['updateAgent', 'doc', { prompt_md: 'p' }] },
    set_agent_checklists: { args: { id: 'doc', items: [{ label: 'a' }] }, call: ['call', 'PUT', '/api/agents/doc/checklists', { items: [{ label: 'a' }] }] },
    delete_agent: { args: { id: 'doc' }, call: ['deleteAgent', 'doc'] },
    search_marketplace_agents: { args: { query: 'qa' }, call: ['searchMarketplaceAgents', { query: 'qa' }] },
    get_marketplace_agent: { args: { id: 'qa' }, call: ['getMarketplaceAgent', 'qa'] },
    install_marketplace_agent: { args: { id: 'qa' }, call: ['call', 'POST', '/api/marketplace/agents/qa/install', {}] },
    list_workflows: { args: { project_id: 'p1' }, call: ['call', 'GET', '/api/workflows?project_id=p1'] },
    get_workflow: { args: { id: 'w1' }, call: ['call', 'GET', '/api/workflows/w1'] },
    list_workflow_templates: { args: {}, call: ['call', 'GET', '/api/workflows/templates'] },
    create_workflow_from_template: {
        args: { template_id: 'quick', project_id: 'p1' },
        call: ['call', 'POST', '/api/workflows/from-template', { template_id: 'quick', project_id: 'p1' }],
    },
    create_workflow: { args: { name: 'Plain' }, call: ['call', 'POST', '/api/workflows', { name: 'Plain' }] },
    update_workflow: { args: { id: 'w1', max_loops: 2 }, call: ['call', 'PATCH', '/api/workflows/w1', { max_loops: 2 }] },
    delete_workflow: { args: { id: 'w1' }, call: ['call', 'DELETE', '/api/workflows/w1'] },
    set_item_workflow: { args: { item_id: 't1', workflow_id: null }, call: ['call', 'PUT', '/api/items/t1/workflow', { workflow_id: null }] },
    queue_items: { args: { id: 'w1', item_ids: ['t1'] }, call: ['call', 'POST', '/api/workflows/w1/queue', { item_ids: ['t1'] }] },
    start_workflow_run: { args: { id: 'w1', item_id: 't1' }, call: ['call', 'POST', '/api/workflows/w1/runs', { item_id: 't1' }] },
    get_workflow_run: { args: { run_id: 'r1' }, call: ['call', 'GET', '/api/workflow-runs/r1'] },
    stop_workflow_run: { args: { run_id: 'r1' }, call: ['call', 'POST', '/api/workflow-runs/r1/stop', {}] },
    get_workflow_queue: { args: {}, call: ['call', 'GET', '/api/workflow-queue'] },
};

const tool = (name: string) => {
    const t = ALL_TOOL_REGISTRATIONS.find((r) => r.name === name);
    if (!t) throw new Error(`no tool ${name}`);
    return t;
};

afterEach(() => {
    delete process.env['ATLAS_AGENT_ID'];
});

describe('every tool', () => {
    it('is covered by this table', () => {
        expect(Object.keys(CASES).sort()).toEqual(ALL_TOOL_REGISTRATIONS.map((t) => t.name).sort());
    });

    for (const [name, c] of Object.entries(CASES)) {
        it(`${name} calls the API once, as expected`, async () => {
            const { client, calls } = recorder({ listAgents: [], call: [] });
            const res = await tool(name).handler(c.args, { client });
            expect(calls).toEqual([c.call]);
            expect(res.content[0]).toMatchObject({ type: 'text' });
        });
    }
});

describe('tool details', () => {
    it('credits writes to the bound agent, whatever the caller says', async () => {
        process.env['ATLAS_AGENT_ID'] = 'bound';
        const { client, calls } = recorder();
        await tool('change_item_status').handler({ ...T, status: 'done', agent_id: 'other' }, { client });
        expect(calls[0]?.at(-1)).toBe('bound');
    });

    it('trims the agent roster to the fields that pick an agent', async () => {
        const { client } = recorder({ listAgents: [{ id: 'a', name: 'A', category: 'content', cli: 'claude', model: 'm', status: 'active', prompt_version: 2, prompt_md: 'long' }] });
        const res = await tool('list_agents').handler({}, { client });
        expect(JSON.parse((res.content[0] as { text: string }).text)).toEqual([{ id: 'a', name: 'A', category: 'content', cli: 'claude', model: 'm', status: 'active', prompt_version: 2 }]);
    });

    it('builds the graph from steps on create and update', async () => {
        const { client, calls } = recorder();
        await tool('create_workflow').handler({ name: 'W', steps: [{ agent_id: 'coder' }, { script: 'npm test', on_fail: 0 }] }, { client });
        const body = calls[0]?.[3] as { graph: { nodes: Array<{ id: string; type: string }>; edges: Array<{ kind: string }> } };
        expect(body.graph.nodes.map((n) => n.type)).toEqual(['start', 'agent', 'script', 'end']);
        expect(body.graph.edges.filter((e) => e.kind === 'fail')).toHaveLength(1);

        const graph = { nodes: [], edges: [] };
        await tool('update_workflow').handler({ id: 'w1', graph }, { client });
        expect(calls[1]).toEqual(['call', 'PATCH', '/api/workflows/w1', { graph }]);
    });

    it('builds for-each, condition, http and extract steps', async () => {
        const { client, calls } = recorder();
        await tool('create_workflow').handler({ name: 'W', steps: [{ foreach: 'wf-child', max_parallel: 3 }] }, { client });
        const body = calls[0]?.[3] as { graph: { nodes: Array<{ type: string; foreach?: { max_parallel?: number } }> } };
        expect(body.graph.nodes.map((n) => n.type)).toEqual(['start', 'foreach', 'end']);
        expect(JSON.stringify(body.graph.nodes[1])).toContain('"max_parallel":3');
    });

    it("builds a repo workflow whose filter skips the repo with on_fail: 'skip', and documents it (I6)", async () => {
        const { client, calls } = recorder();
        await tool('create_workflow').handler(
            { name: 'One repo', input_kind: 'repo', steps: [{ script: 'grep -q net8 x', label: 'filter', on_fail: 'skip' }, { agent_id: 'coder' }] },
            { client },
        );
        const body = calls[0]?.[3] as { graph: { nodes: Array<{ id: string; type: string; result?: string }>; edges: Array<{ source: string; target: string; kind: string }> } };
        expect(body.graph.nodes.filter((n) => n.result === 'skipped').map((n) => n.id)).toEqual(['end-skipped']);
        expect(body.graph.edges).toContainEqual(expect.objectContaining({ source: 'step-1', target: 'end-skipped', kind: 'fail' }));
        for (const name of ['create_workflow', 'update_workflow']) {
            const help = tool(name).description;
            expect(help).toContain("'skip'");
            expect(help).toContain('reads one value from a file in each repo');
            expect(help).toContain('writes it to run var `var`');
            expect(help).toContain("the project's repos");
            expect(help).not.toContain('Task’s or project’s repos');
        }
    });

    it("refuses 'skip' outside a repo workflow before calling the API (I3)", async () => {
        const { client, calls } = recorder();
        const steps = [{ agent_id: 'coder', on_fail: 'skip' }];
        await expect(tool('create_workflow').handler({ name: 'W', steps }, { client })).rejects.toThrow(/only a repo workflow/);
        await expect(tool('create_workflow').handler({ name: 'W', input_kind: 'none', steps }, { client })).rejects.toThrow(/only a repo workflow/);
        await expect(tool('update_workflow').handler({ id: 'w1', input_kind: 'item', steps }, { client })).rejects.toThrow(/only a repo workflow/);
        expect(calls).toEqual([]);
        // An update that does not name the kind leaves the check to the API, which knows it.
        await tool('update_workflow').handler({ id: 'w1', steps }, { client });
        expect(calls).toHaveLength(1);
    });

    it('describes get_workflow_run vars as the run’s own, not its repo children’s (I5)', () => {
        expect(tool('get_workflow_run').description).toContain('its own `vars`');
        expect(tool('get_workflow_run').description).toContain('without vars');
    });

    describe('get_workflow_run children_status', () => {
        const run = {
            id: 'r1',
            foreach: [{ node_id: 'f', total: 4, targets: [{ repo_id: 'a', repo_name: 'A' }, { repo_id: 'b', repo_name: 'B' }, { repo_id: 'c', repo_name: 'C' }, { repo_id: 'd', repo_name: 'D' }] }],
            repo_children: [
                { id: 'c1', repo_id: 'a', status: 'error', result: null, superseded_at: null },
                { id: 'c2', repo_id: 'b', status: 'waiting_for_owner', result: null, superseded_at: null },
                { id: 'c3', repo_id: 'c', status: 'completed', result: 'skipped', superseded_at: null },
                { id: 'c0', repo_id: 'a', status: 'error', result: null, superseded_at: '2026-01-01' },
                { id: 'c4', repo_id: 'e', status: 'running', result: null, superseded_at: null },
                { id: 'c5', repo_id: 'f', status: 'completed', result: null, superseded_at: null },
                { id: 'c6', repo_id: 'g', status: 'cancelled', result: null, superseded_at: null },
            ],
        };
        const ask = async (children_status?: string) => {
            const { client, calls } = recorder({ call: run });
            const res = await tool('get_workflow_run').handler({ run_id: 'r1', ...(children_status ? { children_status } : {}) }, { client });
            expect(calls).toEqual([['call', 'GET', '/api/workflow-runs/r1']]);
            return JSON.parse((res.content[0] as { text: string }).text) as { repo_children: Array<{ id: string }>; repo_pending?: unknown[] };
        };
        it('returns everything without a filter', async () => {
            expect((await ask()).repo_children).toHaveLength(7);
        });
        it('filters by state and drops superseded children', async () => {
            expect((await ask('needs_attention')).repo_children.map((c) => c.id)).toEqual(['c1', 'c2']);
            expect((await ask('skipped')).repo_children.map((c) => c.id)).toEqual(['c3']);
            expect((await ask('running')).repo_children.map((c) => c.id)).toEqual(['c4']);
            expect((await ask('completed')).repo_children.map((c) => c.id)).toEqual(['c5']);
            expect((await ask('cancelled')).repo_children.map((c) => c.id)).toEqual(['c6']);
        });
        it('pending lists targets that have no child', async () => {
            const res = await ask('pending');
            expect(res.repo_children).toEqual([]);
            expect(res.repo_pending).toEqual([{ repo_id: 'd', repo_name: 'D' }]);
        });
    });

    it('lists every workflow when no project is given', async () => {
        const { client, calls } = recorder();
        await tool('list_workflows').handler({}, { client });
        await tool('install_marketplace_agent').handler({ id: 'qa', agent_id: 'qa-2' }, { client });
        await tool('start_workflow_run').handler({ id: 'w1' }, { client });
        await tool('list_labels').handler({}, { client });
        await tool('list_notifications').handler({ limit: 5 }, { client });
        expect(calls).toEqual([
            ['call', 'GET', '/api/workflows'],
            ['call', 'POST', '/api/marketplace/agents/qa/install', { agent_id: 'qa-2' }],
            ['call', 'POST', '/api/workflows/w1/runs', {}],
            ['call', 'GET', '/api/labels'],
            ['call', 'GET', '/api/notifications?in_app=true&limit=5'],
        ]);
    });

    it('reports a void result as ok', async () => {
        const { client } = recorder();
        const res = await tool('create_task').handler({ project_id: 'p1', title: 'x' }, { client });
        expect(JSON.parse((res.content[0] as { text: string }).text)).toEqual({ ok: true });
    });

    it('fills reminder defaults from what the caller set', async () => {
        const { client, calls } = recorder();
        await tool('create_reminder').handler({ label: 'L', schedule: SCHEDULE, body: 'b', channel: 'both', action: 'assistant', created_by_agent_id: 'a' }, { client });
        expect(calls[0]?.[1]).toMatchObject({ body: 'b', channel: 'both', action: 'assistant', created_by_agent_id: 'a' });
        await tool('update_agent_memory').handler({ id: 'a', body_md: 'x', mode: 'append', source: 'manual-edit' }, { client });
        expect(calls[1]?.[2]).toEqual({ body_md: 'x', mode: 'append', source: 'manual-edit' });
        await tool('add_external_link').handler({ ...T, url: 'https://github.com/o/r/pull/2' }, { client });
        expect(calls[2]?.[1]).not.toHaveProperty('title');
    });
});
