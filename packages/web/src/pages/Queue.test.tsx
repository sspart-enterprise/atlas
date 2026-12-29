// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IWorkflowQueue, IWorkflowQueueEntry, IWorkflowRunSummary } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { defaultHandlers, handlers } from '../test-utils/mock-handlers.js';
import { makeAgent, makeProject, makeTask } from '../test-utils/factories.js';
import { makeRunDetail, makeWorkflow } from '../test-utils/workflowFixtures.js';
import { Queue } from './Queue.js';

const BASE = 'http://localhost:3000/api';

function run(overrides: Partial<IWorkflowRunSummary>): IWorkflowRunSummary {
    return { ...makeRunDetail(), ...overrides };
}

function entry(overrides: Partial<IWorkflowQueueEntry> = {}): IWorkflowQueueEntry {
    return {
        workflow: makeWorkflow({ max_parallel_runs: 2 }),
        running: [],
        waiting: [],
        queued: [],
        ...overrides,
    };
}

const subtasksGraph = {
    nodes: [
        { id: 'start', type: 'start' as const, position: { x: 0, y: 0 } },
        {
            id: 'subs',
            type: 'subtasks' as const,
            sub_workflow_id: 'wf-build',
            position: { x: 1, y: 0 },
        },
        { id: 'end', type: 'end' as const, position: { x: 2, y: 0 } },
    ],
    edges: [],
};

const busy: IWorkflowQueue = {
    workflows: [
        entry({
            running: [
                run({
                    id: 'wfr-1',
                    item_id: 'ATL-7',
                    item_title: 'Add login',
                    current_node_id: 'coder',
                }),
                run({
                    id: 'wfr-3',
                    item_id: 'ATL-8',
                    item_title: 'Fix bugs',
                    current_node_id: 'subs',
                    graph_snapshot: subtasksGraph,
                }),
            ],
            waiting: [
                run({
                    id: 'wfr-2',
                    item_id: 'ATL-5',
                    item_title: 'Pick a DB',
                    status: 'waiting_for_owner',
                    park_reason: 'Postgres or SQLite?',
                }),
            ],
            queued: [
                makeTask({ id: 'ATL-3', title: 'Oldest', status: 'ready', workflow_id: 'wf-1' }),
                makeTask({ id: 'ATL-4', title: 'Next', status: 'ready', workflow_id: 'wf-1' }),
            ],
        }),
    ],
    unassigned: [],
};

function setup(queue: IWorkflowQueue, ...extra: Parameters<typeof server.use>) {
    // Earlier handlers win, so per-test overrides go first.
    server.use(
        ...extra,
        handlers.listProjects([
            makeProject({ id: 'p1', name: 'Atlas' }),
            makeProject({ id: 'p2', name: 'Blog' }),
        ]),
        handlers.listAgents([makeAgent({ id: 'agent-coder', name: 'Coder' })]),
        handlers.workflowQueue(queue),
        ...defaultHandlers
    );
    return { user: userEvent.setup(), ...renderWithProviders(<Queue />) };
}

describe('Queue page', () => {
    it('names the owner without calling the runner theirs', async () => {
        setup(
            { ...busy, owners_without_runner: ['u-bob'], runner_wait_reasons: { 'u-bob': 'missing CLI copilot' } },
            http.get(`${BASE}/users`, () => HttpResponse.json([{ id: 'u-bob', display_name: 'Bob', email: 'b@x.io', accent_color: '#000000', org_role: 'member', status: 'active', has_password: false, has_sso: true, last_login_at: null, created_at: '' }])),
        );
        // W11 Task 12 (9f6fd34e / 756de288): the reason line ends without a period; a fix hint follows.
        const line = await screen.findByText(/Waiting for a runner for Bob: missing CLI copilot/);
        const alert = line.closest('[role="alert"]')!;
        expect(alert).toHaveTextContent('Their queued Tasks start when one of their runners, or a shared runner the project allows, is online and free');
        expect(alert).not.toHaveTextContent(/your runner/i);
        expect(screen.getByRole('link', { name: 'My runners' })).toHaveAttribute('href', '/runners');
    });

    const HINT = (message: string, href: string | null = null) => ({
        kind: 'tool_missing' as const,
        message,
        fix: `Fix for ${message}`,
        command: null,
        link: href ? { label: 'Open', href } : null,
    });

    it('W11 T12: shows the owner hint, a queued Task hint and a waiting run park_hint as sent', async () => {
        const queue: IWorkflowQueue = {
            ...busy,
            workflows: [
                {
                    ...busy.workflows[0]!,
                    waiting: [{ ...busy.workflows[0]!.waiting[0]!, park_hint: HINT('Runner has no java') }],
                },
            ],
            owners_without_runner: ['u-bob'],
            runner_wait_hints: { 'u-bob': HINT("Bob's runner is offline") },
            task_wait_hints: { 'ATL-3': HINT('The org budget is spent', '/admin/budgets') },
        };
        setup(queue);
        expect(await screen.findByText("Bob's runner is offline")).toBeInTheDocument();
        expect(screen.getByText("Fix for Bob's runner is offline")).toBeInTheDocument();
        const card = within(await screen.findByRole('region', { name: 'Development' }));
        expect(card.getByText('Runner has no java')).toBeInTheDocument();
        expect(card.getByText('The org budget is spent')).toBeInTheDocument();
        expect(card.getAllByTestId('fix-hint')).toHaveLength(2);
    });

    it('shows the counter strip and points me at workflows when there are none', async () => {
        setup({ workflows: [], unassigned: [] });
        expect(screen.getByRole('heading', { name: 'Queue' })).toBeInTheDocument();
        expect(await screen.findByText('No workflows yet')).toBeInTheDocument();
        expect(
            screen.getByText('0 running · 0 queued · 0 waiting on you · 0 need a workflow')
        ).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Go to workflows' })).toHaveAttribute(
            'href',
            '/workflows'
        );
    });

    it('renders a card per workflow with its slots, running, waiting and queued Tasks', async () => {
        setup(busy);
        const card = await screen.findByRole('region', { name: 'Development' });
        const c = within(card);
        expect(c.getByRole('link', { name: 'Development' })).toHaveAttribute(
            'href',
            '/workflows/wf-1'
        );
        expect(c.getByText('Atlas · On item ready')).toBeInTheDocument();
        expect(c.getByText('2 / 2')).toBeInTheDocument();
        expect(c.getByRole('progressbar', { name: 'Development running slots' })).toHaveAttribute(
            'aria-valuenow',
            '100'
        );

        // Running: the step's agent name from the graph snapshot, or Sub-tasks.
        expect(c.getByRole('link', { name: /ATL-7\s*Add login/ })).toHaveAttribute(
            'href',
            '/tasks/ATL-7'
        );
        expect(c.getByText('Coder')).toBeInTheDocument();
        expect(c.getByText('Sub-tasks')).toBeInTheDocument();
        const runLinks = c
            .getAllByRole('link', { name: 'Open run' })
            .map((a) => a.getAttribute('href'));
        expect(runLinks).toEqual([
            '/workflows/wf-1/runs/wfr-1',
            '/workflows/wf-1/runs/wfr-3',
            '/workflows/wf-1/runs/wfr-2',
        ]);

        // Waiting on the Owner, with the reason.
        expect(c.getByText('Waiting for Task owner')).toBeInTheDocument();
        expect(c.getByText('Postgres or SQLite?')).toBeInTheDocument();

        // Queued in dispatch order; no free slot → no Start now.
        const queued = c.getAllByRole('link', { name: /ATL-[34]/ }).map((a) => a.textContent);
        expect(queued).toEqual(['ATL-3Oldest', 'ATL-4Next']);
        expect(c.queryByRole('button', { name: 'Start now' })).not.toBeInTheDocument();
        expect(
            screen.getByText('2 running · 2 queued · 1 waiting on you · 0 need a workflow')
        ).toBeInTheDocument();
    });

    it('shows the priority chip on queued urgent and high Tasks, not low ones', async () => {
        setup({
            ...busy,
            workflows: [
                {
                    ...busy.workflows[0]!,
                    queued: [
                        makeTask({ id: 'ATL-3', title: 'Hot', status: 'ready', workflow_id: 'wf-1', priority: 'urgent' }),
                        makeTask({ id: 'ATL-4', title: 'Cold', status: 'ready', workflow_id: 'wf-1', priority: 'low' }),
                    ],
                },
            ],
        });
        const card = within(await screen.findByRole('region', { name: 'Development' }));
        expect(card.getByText('Urgent')).toBeInTheDocument();
        expect(card.queryByText('Low')).not.toBeInTheDocument();
    });

    it('says under a queued Task why dispatch skips it, and nothing under one that only waits its turn', async () => {
        setup({ ...busy, task_wait_reasons: { 'ATL-3': 'Waiting for ATL-1 to be done' } });
        const card = within(await screen.findByRole('region', { name: 'Development' }));
        const row = (id: string) => within(card.getByText(id).closest('li') as HTMLElement);
        expect(row('ATL-3').getByText('Waiting for ATL-1 to be done')).toBeInTheDocument();
        expect(row('ATL-4').queryByText(/^Waiting for/)).not.toBeInTheDocument();
    });

    it('starts a queued Task when a slot is free', async () => {
        let body: unknown;
        const { user } = setup(
            {
                workflows: [
                    entry({
                        queued: [makeTask({ id: 'ATL-3', status: 'ready', workflow_id: 'wf-1' })],
                    }),
                ],
                unassigned: [],
            },
            http.post(`${BASE}/workflows/wf-1/runs`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json({ run_id: 'wfr-9' }, { status: 202 });
            })
        );
        await user.click(await screen.findByRole('button', { name: 'Start now' }));
        await waitFor(() => expect(body).toEqual({ item_id: 'ATL-3' }));
    });

    it('explains why queued Tasks wait on a paused workflow, and resumes it from the switch', async () => {
        let body: unknown;
        const paused = makeWorkflow({ status: 'inactive' });
        const { user } = setup(
            {
                workflows: [
                    entry({
                        workflow: paused,
                        queued: [makeTask({ id: 'ATL-3', status: 'ready', workflow_id: 'wf-1' })],
                    }),
                ],
                unassigned: [],
            },
            http.patch(`${BASE}/workflows/wf-1`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeWorkflow());
            })
        );
        expect(
            await screen.findByText('Paused: these wait until you turn it back on.')
        ).toBeInTheDocument();
        expect(screen.getByText('Paused')).toBeInTheDocument();
        await user.click(screen.getByLabelText('Development active'));
        await waitFor(() => expect(body).toEqual({ status: 'active' }));
    });

    it('shows an empty card for an idle workflow', async () => {
        setup({ workflows: [entry()], unassigned: [] });
        expect(
            await screen.findByText(
                'Nothing running or queued. Set a ready Task’s workflow to this one to queue it.'
            )
        ).toBeInTheDocument();
    });

    it('queues a ready Task that no workflow will pick up', async () => {
        let body: unknown;
        const { user } = setup(
            {
                workflows: [entry()],
                unassigned: [
                    makeTask({ id: 'ATL-9', title: 'Loose', status: 'ready' }),
                    makeTask({ id: 'BLG-1', project_id: 'p2', title: 'Other', status: 'ready' }),
                ],
            },
            http.put(`${BASE}/items/ATL-9/workflow`, async ({ request }) => {
                body = await request.json();
                return new HttpResponse(null, { status: 204 });
            })
        );
        const section = await screen.findByRole('region', { name: 'Needs a workflow' });
        // Blog has no workflow that takes Tasks.
        expect(within(section).getByRole('link', { name: 'Create a workflow' })).toHaveAttribute(
            'href',
            '/workflows'
        );
        await user.click(within(section).getByRole('combobox', { name: 'Workflow for ATL-9' }));
        await user.click(await screen.findByRole('option', { name: 'Development' }));
        await waitFor(() => expect(body).toEqual({ workflow_id: 'wf-1' }));
    });

    it('filters by project', async () => {
        const urls: string[] = [];
        const { user } = setup(
            { workflows: [], unassigned: [] },
            http.get(`${BASE}/workflow-queue`, ({ request }) => {
                urls.push(new URL(request.url).search);
                return HttpResponse.json({ workflows: [], unassigned: [] });
            })
        );
        await user.click(await screen.findByRole('combobox', { name: 'Project' }));
        await user.click(await screen.findByRole('option', { name: 'Blog' }));
        await waitFor(() => expect(urls).toContain('?project_id=p2'));
    });

    it('shows an error when the queue fails to load', async () => {
        setup(
            { workflows: [], unassigned: [] },
            http.get(`${BASE}/workflow-queue`, () =>
                HttpResponse.json({ error: 'boom' }, { status: 500 })
            )
        );
        expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the queue");
    });
});

describe('Queue page — workflow card edges', () => {
    it('names the step of odd runs, shows the next scheduled fire, and explains a manual queue', async () => {
        const bareAgentGraph = {
            nodes: [
                { id: 'start', type: 'start' as const, position: { x: 0, y: 0 } },
                { id: 'anon', type: 'agent' as const, position: { x: 0, y: 1 } },
            ],
            edges: [],
        };
        setup({
            workflows: [
                entry({
                    workflow: makeWorkflow({
                        trigger: 'schedule',
                        schedule_preset: 'daily',
                        next_run_at: '2026-09-15T09:00:00.000Z',
                        max_parallel_runs: 3,
                    }),
                    running: [
                        run({ id: 'wfr-a', item_id: 'ATL-1', item_title: 'One', current_node_id: 'gone' }),
                        run({
                            id: 'wfr-b',
                            item_id: null,
                            item_title: null,
                            current_node_id: 'anon',
                            graph_snapshot: bareAgentGraph,
                        }),
                    ],
                }),
                entry({
                    workflow: makeWorkflow({ id: 'wf-m', name: 'Hand run', trigger: 'manual' }),
                    queued: [makeTask({ id: 'ATL-9', title: 'Later', status: 'ready', workflow_id: 'wf-m' })],
                }),
            ],
            unassigned: [],
        });
        const scheduled = await screen.findByRole('region', { name: 'Development' });
        expect(within(scheduled).getByText(/Scheduled · next/)).toBeInTheDocument();
        expect(within(scheduled).getByText('Starting')).toBeInTheDocument();
        expect(within(scheduled).getByText('Project run')).toBeInTheDocument();
        expect(within(scheduled).getByText('Agent')).toBeInTheDocument();
        const manual = screen.getByRole('region', { name: 'Hand run' });
        expect(
            within(manual).getByText('Manual: these wait until you start them.')
        ).toBeInTheDocument();
    });
});
