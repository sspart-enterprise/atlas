// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IWorkflowRunSummary } from '@atlas/shared';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeRunDetail, makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { makeUser } from '../../test-utils/factories.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { ItemWorkflowPanel } from './ItemWorkflowPanel.js';

const BASE = 'http://localhost:3000/api';

function summary(overrides: Partial<IWorkflowRunSummary> = {}): IWorkflowRunSummary {
    const { steps: _steps, workflow_name: _name, ...run } = makeRunDetail();
    return { ...run, ...overrides };
}

// A Task workflow whose Sub-tasks step builds each sub-task.
const delivery = makeWorkflow({
    id: 'wf-delivery',
    name: 'Delivery',
    graph: {
        nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 0 } },
            {
                id: 'build',
                type: 'subtasks',
                sub_workflow_id: 'wf-build',
                position: { x: 0, y: 130 },
            },
            { id: 'end', type: 'end', position: { x: 0, y: 260 } },
        ],
        edges: [
            { id: 'e1', source: 'start', target: 'build', kind: 'pass' },
            { id: 'e2', source: 'build', target: 'end', kind: 'pass' },
        ],
    },
});

function mount(opts: {
    workflowId: string | null;
    runs: IWorkflowRunSummary[];
    subTaskStatuses?: string[];
    taskStatus?: string;
    ownerUserId?: string;
}) {
    server.use(
        http.get(`${BASE}/tasks/ATL-7/full`, () =>
            HttpResponse.json({
                task: {
                    id: 'ATL-7',
                    workflow_id: opts.workflowId,
                    status: opts.taskStatus ?? 'ready',
                    owner_user_id: opts.ownerUserId ?? null,
                },
                sub_tasks: (opts.subTaskStatuses ?? []).map((status, i) => ({
                    id: `ATL-${10 + i}`,
                    status,
                })),
            })
        ),
        http.get(`${BASE}/workflows`, () =>
            HttpResponse.json([
                makeWorkflow(),
                makeWorkflow({ id: 'wf-scan', name: 'Stack scan', input_kind: 'none' }),
                delivery,
            ])
        ),
        http.get(`${BASE}/items/ATL-7/workflow-runs`, () => HttpResponse.json(opts.runs))
    );
    return renderWithProviders(<ItemWorkflowPanel itemId="ATL-7" projectId="p1" />);
}

describe('ItemWorkflowPanel', () => {
    it('assigns the task to one of the project’s item workflows', async () => {
        const user = userEvent.setup();
        let sent: unknown = null;
        mount({ workflowId: null, runs: [] });
        server.use(
            http.put(`${BASE}/items/ATL-7/workflow`, async ({ request }) => {
                sent = await request.json();
                return new HttpResponse(null, { status: 204 });
            })
        );

        await user.click(await screen.findByRole('combobox', { name: 'Workflow' }));
        expect(screen.queryByRole('option', { name: 'Stack scan' })).not.toBeInTheDocument();
        await user.click(await screen.findByRole('option', { name: 'Development' }));
        await waitFor(() => expect(sent).toEqual({ workflow_id: 'wf-1' }));
        expect(screen.queryByRole('button', { name: 'Start now' })).not.toBeInTheDocument();
    });

    it('links the latest run and hides Start now while it is live', async () => {
        mount({ workflowId: 'wf-1', runs: [summary({ status: 'waiting_for_owner' })] });
        const chip = await screen.findByText('Waiting for Task owner');
        expect(chip.closest('a')).toHaveAttribute('href', '/workflows/wf-1/runs/wfr-1');
        expect(screen.getByRole('link', { name: 'View changes' })).toHaveAttribute(
            'href',
            '/workflows/wf-1/runs/wfr-1#changes'
        );
        expect(screen.queryByRole('button', { name: 'Start now' })).not.toBeInTheDocument();
    });

    it('starts the workflow when no run is live', async () => {
        const user = userEvent.setup();
        let sent: unknown = null;
        mount({ workflowId: 'wf-1', runs: [summary({ status: 'completed' })] });
        server.use(
            http.post(`${BASE}/workflows/wf-1/runs`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ run_id: 'wfr-2' }, { status: 202 });
            })
        );
        await user.click(await screen.findByRole('button', { name: 'Start now' }));
        await waitFor(() => expect(sent).toEqual({ item_id: 'ATL-7' }));
    });

    it('continues a reviewed Task with its open sub-tasks when its workflow has a Sub-tasks step', async () => {
        const user = userEvent.setup();
        let sent: unknown = null;
        mount({
            workflowId: 'wf-delivery',
            runs: [summary({ status: 'completed', workflow_id: 'wf-delivery' })],
            subTaskStatuses: ['in_review', 'ready'],
        });
        server.use(
            http.post(`${BASE}/workflows/wf-delivery/runs`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ run_id: 'wfr-3' }, { status: 202 });
            })
        );
        await user.click(await screen.findByRole('button', { name: 'Continue · 1 open' }));
        await waitFor(() => expect(sent).toEqual({ item_id: 'ATL-7', from_subtasks: true }));
    });

    it('offers no Continue when every sub-task is in review or done', async () => {
        mount({
            workflowId: 'wf-delivery',
            runs: [summary({ status: 'completed', workflow_id: 'wf-delivery' })],
            subTaskStatuses: ['in_review', 'done'],
        });
        expect(await screen.findByRole('button', { name: 'Start now' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Continue/ })).not.toBeInTheDocument();
    });

    // Start now is a RESTART: the engine re-enters after Start and re-provisions
    // the worktree (reset --hard). Only `done` is refused server-side, so an item
    // in review would silently lose uncommitted work. The Owner keeps the escape
    // hatch, but has to mean it.
    it('makes you confirm before restarting an item that is in review', async () => {
        const user = userEvent.setup();
        let started = false;
        mount({
            workflowId: 'wf-1',
            runs: [summary({ status: 'completed' })],
            taskStatus: 'in_review',
        });
        server.use(
            http.post(`${BASE}/workflows/wf-1/runs`, () => {
                started = true;
                return HttpResponse.json({ run_id: 'wfr-9' }, { status: 202 });
            })
        );

        // The label stops claiming it resumes.
        await user.click(await screen.findByRole('button', { name: 'Restart' }));
        expect(
            await screen.findByText(/runs the whole workflow again from the first step/i)
        ).toBeInTheDocument();
        expect(screen.getByText(/uncommitted work in its worktree is discarded/i)).toBeInTheDocument();
        // No Continue is offered here, so the dialog doesn't point at one.
        expect(screen.queryByText(/use "Continue"/)).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(started).toBe(false);

        await user.click(await screen.findByRole('button', { name: 'Restart' }));
        await user.click(screen.getByRole('button', { name: 'Restart from the beginning' }));
        await waitFor(() => expect(started).toBe(true));
    });

    it('offers no Start now on a Done Task (the engine refuses it)', async () => {
        mount({ workflowId: 'wf-1', runs: [summary({ status: 'completed' })], taskStatus: 'done' });
        expect(await screen.findByText('Workflow run')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Start now' })).not.toBeInTheDocument();
        expect(screen.queryByText('Actions')).not.toBeInTheDocument();
    });

    it('the Restart confirm points at Continue only when Continue is offered', async () => {
        const user = userEvent.setup();
        mount({
            workflowId: 'wf-delivery',
            runs: [summary({ status: 'completed', workflow_id: 'wf-delivery' })],
            subTaskStatuses: ['ready'],
            taskStatus: 'in_review',
        });
        await user.click(await screen.findByRole('button', { name: 'Restart' }));
        expect(await screen.findByText(/use "Continue"/)).toBeInTheDocument();
    });
});

// A viewer reads the workflow but cannot queue or start it;
// a member starts runs only on Tasks they own.
describe('ItemWorkflowPanel role gating', () => {
    function as(userId: string, role: 'viewer' | 'member') {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ id: userId, org_role: 'member' }))),
            http.get(`${BASE}/projects/p1/members`, () =>
                HttpResponse.json([
                    { project_id: 'p1', user_id: userId, role, display_name: 'B', email: 'b@x.io', accent_color: '#000', status: 'active' },
                ])
            )
        );
    }

    it('shows a viewer the workflow as text, with no picker and no Start now', async () => {
        as('u-viewer', 'viewer');
        mount({ workflowId: 'wf-1', runs: [summary({ status: 'completed' })] });
        expect(await screen.findByText('Development')).toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: 'Workflow' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Start now' })).not.toBeInTheDocument();
    });

    it('lets a member queue someone else’s Task but not start it', async () => {
        as('u-member', 'member');
        mount({ workflowId: 'wf-1', runs: [summary({ status: 'completed' })], ownerUserId: 'u-someone' });
        expect(await screen.findByRole('combobox', { name: 'Workflow' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Start now' })).not.toBeInTheDocument();
    });

    it('lets a member start their own Task', async () => {
        as('u-member', 'member');
        mount({ workflowId: 'wf-1', runs: [summary({ status: 'completed' })], ownerUserId: 'u-member' });
        expect(await screen.findByRole('button', { name: 'Start now' })).toBeInTheDocument();
    });
});

describe('ItemWorkflowPanel edges', () => {
    function asViewer() {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ id: 'u-v', org_role: 'member' }))),
            http.get(`${BASE}/projects/p1/members`, () =>
                HttpResponse.json([
                    { project_id: 'p1', user_id: 'u-v', role: 'viewer', display_name: 'V', email: 'v@x.io', accent_color: '#000', status: 'active' },
                ])
            )
        );
    }

    /** `mount`, plus the toast host so failures can be read. */
    function mountWithToasts(opts: Parameters<typeof mount>[0]) {
        const view = mount(opts);
        view.rerender(
            <>
                <SspartToaster />
                <ItemWorkflowPanel itemId="ATL-7" projectId="p1" />
            </>
        );
        return view;
    }

    it('shows a viewer "Current workflow" for one outside the list, and "None" for none', async () => {
        asViewer();
        const view = mount({ workflowId: 'wf-gone', runs: [] });
        expect(await screen.findByText('Current workflow')).toBeInTheDocument();
        view.unmount();
        asViewer();
        mount({ workflowId: null, runs: [] });
        expect(await screen.findByText('None')).toBeInTheDocument();
    });

    it('offers the current non-item workflow, unassigns with None, and toasts a failure', async () => {
        const user = userEvent.setup();
        let sent: unknown = null;
        mountWithToasts({ workflowId: 'wf-scan', runs: [] });
        server.use(
            http.put(`${BASE}/items/ATL-7/workflow`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ error: 'Task is locked' }, { status: 409 });
            })
        );
        await user.click(await screen.findByRole('combobox', { name: 'Workflow' }));
        expect(await screen.findByRole('option', { name: 'Current workflow' })).toBeInTheDocument();
        await user.click(screen.getByRole('option', { name: 'None' }));
        await waitFor(() => expect(sent).toEqual({ workflow_id: null }));
        expect(await screen.findByText('Could not change workflow')).toBeInTheDocument();
        expect(screen.getByText('Task is locked')).toBeInTheDocument();
    });

    it('toasts when a run cannot start', async () => {
        const user = userEvent.setup();
        mountWithToasts({ workflowId: 'wf-1', runs: [] });
        server.use(
            http.post(`${BASE}/workflows/wf-1/runs`, () =>
                HttpResponse.json({ error: 'Runner offline' }, { status: 503 })
            )
        );
        await user.click(await screen.findByRole('button', { name: 'Start now' }));
        expect(await screen.findByText('Could not start workflow')).toBeInTheDocument();
    });
});
