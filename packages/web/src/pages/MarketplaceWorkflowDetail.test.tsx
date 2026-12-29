// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { beforeAll, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeAgent, makeProject } from '../test-utils/factories.js';
import {
    makePublishedWorkflow,
    makeTemplates,
    makeWorkflow,
    stubReactFlowDom,
} from '../test-utils/workflowFixtures.js';
import type { IPublishedWorkflowDetail } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { MarketplaceWorkflowDetail } from './MarketplaceWorkflowDetail.js';

const BASE = 'http://localhost:3000/api';

beforeAll(stubReactFlowDom);

function mount(templateId: string) {
    server.use(
        http.get(`${BASE}/workflows/templates`, () => HttpResponse.json(makeTemplates())),
        http.get(`${BASE}/agents`, () =>
            HttpResponse.json([makeAgent({ id: 'agent-coder', name: 'Coder' })])
        ),
        http.get(`${BASE}/marketplace/agents`, () => HttpResponse.json([])),
        http.get(`${BASE}/projects`, () =>
            HttpResponse.json([makeProject({ id: 'p1', name: 'Atlas' })])
        )
    );
    renderWithProviders(
        <Routes>
            <Route
                path="/agents/marketplace/workflows/:templateId"
                element={<MarketplaceWorkflowDetail />}
            />
            <Route path="/workflows/:id" element={<p>Builder page</p>} />
        </Routes>,
        { initialEntries: [`/agents/marketplace/workflows/${templateId}`] }
    );
}

describe('MarketplaceWorkflowDetail', () => {
    it('previews the graph and lists the agents it installs', async () => {
        mount('delivery');
        expect(await screen.findByRole('heading', { name: 'Delivery' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /export/i })).toHaveAttribute(
            'href',
            '/api/workflows/templates/delivery/export'
        );

        const agents = screen.getByRole('list', { name: 'Agents' });
        const po = within(agents).getByText('PO Writer').closest('li') as HTMLElement;
        expect(within(po).getByText('Installs from the marketplace')).toBeInTheDocument();
        const coder = within(agents).getByText('Coder').closest('li') as HTMLElement;
        expect(await within(coder).findByText('Installed')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Build sub-task' })).toBeInTheDocument();

        // The read-only canvas names the Sub-tasks step's template.
        const canvas = await screen.findByTestId('workflow-canvas');
        expect(await within(canvas).findByText('Build sub-task')).toBeInTheDocument();
    });

    it('creates the workflow in a project from “Use in a project”', async () => {
        let body: unknown = null;
        server.use(
            http.post(`${BASE}/workflows/from-template`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeWorkflow({ id: 'wf-new' }), { status: 201 });
            })
        );
        mount('delivery');
        await userEvent.click(await screen.findByRole('button', { name: 'Use in a project' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByRole('radio', { name: 'Delivery' })).toHaveAttribute(
            'aria-checked',
            'true'
        );
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'Project' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Atlas' }));
        await userEvent.click(within(dialog).getByRole('button', { name: 'Create workflow' }));

        expect(await screen.findByText('Builder page')).toBeInTheDocument();
        expect(body).toEqual({ template_id: 'delivery', project_id: 'p1' });
    });

    it('says so when the template does not exist', async () => {
        mount('nope');
        expect(await screen.findByText('Marketplace workflow not found.')).toBeInTheDocument();
    });
});

describe('MarketplaceWorkflowDetail — published by you', () => {
    function mountPublished(found = true) {
        server.use(
            http.get(`${BASE}/marketplace/workflows/pw-1`, () =>
                found
                    ? HttpResponse.json(makePublishedWorkflow())
                    : HttpResponse.json({ error: 'Published workflow not found' }, { status: 404 })
            ),
            http.get(`${BASE}/agents`, () =>
                HttpResponse.json([makeAgent({ id: 'agent-coder', name: 'My Coder' })])
            ),
            http.get(`${BASE}/marketplace/agents`, () => HttpResponse.json([])),
            http.get(`${BASE}/projects`, () =>
                HttpResponse.json([makeProject({ id: 'p1', name: 'Atlas' })])
            )
        );
        renderWithProviders(
            <Routes>
                <Route
                    path="/agents/marketplace/workflows/published/:publishedId"
                    element={<MarketplaceWorkflowDetail />}
                />
                <Route path="/agents/marketplace" element={<p>Marketplace page</p>} />
                <Route path="/workflows/:id" element={<p>Builder page</p>} />
            </Routes>,
            { initialEntries: ['/agents/marketplace/workflows/published/pw-1'] }
        );
    }

    it('previews the graph, lists its agents and sub-workflows, and exports the stored bundle', async () => {
        mountPublished();
        expect(await screen.findByRole('heading', { name: 'My delivery' })).toBeInTheDocument();
        expect(screen.getByText('Published Sep 14', { exact: false })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /export/i })).toHaveAttribute(
            'href',
            '/api/marketplace/workflows/pw-1/export'
        );

        const agents = screen.getByRole('list', { name: 'Agents' });
        const coder = (await within(agents).findByText('My Coder')).closest('li') as HTMLElement;
        expect(within(coder).getByText('Installed')).toBeInTheDocument();
        const po = within(agents).getByText('PO Writer').closest('li') as HTMLElement;
        expect(within(po).getByText('Installs with this workflow')).toBeInTheDocument();
        expect(screen.getByText('Created with this workflow.')).toBeInTheDocument();

        const canvas = await screen.findByTestId('workflow-canvas');
        expect(await within(canvas).findByText('My build')).toBeInTheDocument();
    });

    it('adds it to a project from “Use in a project”', async () => {
        let body: unknown = null;
        server.use(
            http.post(`${BASE}/marketplace/workflows/pw-1/use`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(
                    {
                        workflow: makeWorkflow({ id: 'wf-new' }),
                        sub_workflows: [],
                        installed_agents: [],
                        reused_agents: [],
                        agents: { installed: [], upgraded: [], skipped_edited: [], unchanged: [], paused: [] },
                    },
                    { status: 201 }
                );
            })
        );
        mountPublished();
        await userEvent.click(await screen.findByRole('button', { name: 'Use in a project' }));
        const dialog = await screen.findByRole('dialog');
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'Project' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Atlas' }));
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add workflow' }));

        expect(await screen.findByText('Builder page')).toBeInTheDocument();
        expect(body).toEqual({ project_id: 'p1' });
    });

    it('unpublishes after a confirm', async () => {
        let deleted = false;
        server.use(
            http.delete(`${BASE}/marketplace/workflows/pw-1`, () => {
                deleted = true;
                return new HttpResponse(null, { status: 204 });
            })
        );
        mountPublished();
        await userEvent.click(await screen.findByRole('button', { name: 'Unpublish' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText('Unpublish My delivery?')).toBeInTheDocument();
        // The entry is gone after this: it must not be fetched again (a 404 in the console).
        let refetched = 0;
        const count = ({ request }: { request: Request }) => {
            if (request.method === 'GET' && request.url.endsWith('/marketplace/workflows/pw-1')) refetched++;
        };
        server.events.on('request:start', count);
        await userEvent.click(within(dialog).getByRole('button', { name: 'Unpublish' }));

        expect(await screen.findByText('Marketplace page')).toBeInTheDocument();
        expect(deleted).toBe(true);
        await new Promise((r) => setTimeout(r, 50));
        server.events.removeListener('request:start', count);
        expect(refetched).toBe(0);
    });

    it('says so when the entry does not exist', async () => {
        mountPublished(false);
        expect(await screen.findByText('Marketplace workflow not found.')).toBeInTheDocument();
    });
});

describe('MarketplaceWorkflowDetail — edges', () => {
    const CATALOG = [
        { id: 'agent-po-writer', name: 'PO Writer', accent_color: '#123456', cli: 'claude' },
    ];

    function mountAt(path: string, cli: unknown[] = [], published: Partial<IPublishedWorkflowDetail> = {}) {
        server.use(
            http.get(`${BASE}/workflows/templates`, () => HttpResponse.json(makeTemplates())),
            http.get(`${BASE}/agents`, () =>
                HttpResponse.json([makeAgent({ id: 'agent-coder', name: 'Coder', cli: 'claude' })])
            ),
            http.get(`${BASE}/marketplace/agents`, () => HttpResponse.json(CATALOG)),
            http.get(`${BASE}/cli/availability`, () => HttpResponse.json(cli)),
            http.get(`${BASE}/projects`, () =>
                HttpResponse.json([makeProject({ id: 'p1', name: 'Atlas' })])
            ),
            http.get(`${BASE}/marketplace/workflows/pw-1`, () =>
                HttpResponse.json(makePublishedWorkflow(published))
            )
        );
        renderWithProviders(
            <>
                <SspartToaster />
                <Routes>
                    <Route
                        path="/agents/marketplace/workflows/:templateId"
                        element={<MarketplaceWorkflowDetail />}
                    />
                    <Route
                        path="/agents/marketplace/workflows/published/:publishedId"
                        element={<MarketplaceWorkflowDetail />}
                    />
                    <Route path="/agents/marketplace" element={<p>Marketplace page</p>} />
                    <Route path="/workflows/:id" element={<p>Builder page</p>} />
                </Routes>
            </>,
            { initialEntries: [path] }
        );
    }

    const CLAUDE_MISSING = [
        { cli: 'claude', binary: 'claude', available: false, version: null },
        { cli: 'codex', binary: 'codex', available: true, version: '1.0' },
    ];

    it('warns when one roster agent runs on a CLI this machine lacks', async () => {
        mountAt('/agents/marketplace/workflows/build', CLAUDE_MISSING);
        expect(
            await screen.findByText(/Coder runs on claude\. No connected machine has claude installed/)
        ).toBeInTheDocument();
        expect(screen.getByText(/switch the agent to codex after installing/)).toBeInTheDocument();
    });

    it('counts the agents on a missing CLI when there are several', async () => {
        mountAt('/agents/marketplace/workflows/delivery', CLAUDE_MISSING);
        expect(
            await screen.findByText(/2 of these agents run on a CLI that isn.t installed/)
        ).toBeInTheDocument();
    });

    it('opens a starter sub-workflow from the list', async () => {
        mountAt('/agents/marketplace/workflows/delivery');
        await userEvent.click(await screen.findByRole('button', { name: 'Build sub-task' }));
        expect(await screen.findByRole('heading', { name: 'Build sub-task' })).toBeInTheDocument();
        expect(screen.getByText('Coder builds one sub-task.')).toBeInTheDocument();
    });

    it('keeps the entry and says why when unpublishing fails; Cancel closes the confirm', async () => {
        server.use(
            http.delete(`${BASE}/marketplace/workflows/pw-1`, () =>
                HttpResponse.json({ error: 'Still in use' }, { status: 409 })
            )
        );
        mountAt('/agents/marketplace/workflows/published/pw-1', [], { description: null });
        await userEvent.click(await screen.findByRole('button', { name: 'Unpublish' }));
        let dialog = await screen.findByRole('dialog');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.queryByText('Plans, then builds.')).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'Unpublish' }));
        dialog = await screen.findByRole('dialog');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Unpublish' }));
        expect(await screen.findByText('Could not unpublish workflow')).toBeInTheDocument();
        expect(screen.getByText(/Still in use/)).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.getByRole('heading', { name: 'My delivery' })).toBeInTheDocument();
    });

    it('shows why adding a published workflow failed, and Cancel closes the dialog', async () => {
        server.use(
            http.post(`${BASE}/marketplace/workflows/pw-1/use`, () =>
                HttpResponse.json({ error: 'Project not found' }, { status: 404 })
            )
        );
        mountAt('/agents/marketplace/workflows/published/pw-1');
        await userEvent.click(await screen.findByRole('button', { name: 'Use in a project' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByRole('button', { name: 'Add workflow' })).toBeDisabled();
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'Project' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Atlas' }));
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add workflow' }));
        expect(await within(dialog).findByText('Project not found')).toBeInTheDocument();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('toasts what an added published workflow installed, saying Adding… meanwhile', async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => {
            release = r;
        });
        server.use(
            http.post(`${BASE}/marketplace/workflows/pw-1/use`, async () => {
                await gate;
                return HttpResponse.json(
                    {
                        workflow: makeWorkflow({ id: 'wf-new', name: 'My delivery' }),
                        sub_workflows: [],
                        installed_agents: ['agent-po-writer'],
                        reused_agents: [],
                        agents: { installed: [], upgraded: [], skipped_edited: [], unchanged: [], paused: [] },
                    },
                    { status: 201 }
                );
            })
        );
        mountAt('/agents/marketplace/workflows/published/pw-1');
        await userEvent.click(await screen.findByRole('button', { name: 'Use in a project' }));
        const dialog = await screen.findByRole('dialog');
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'Project' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Atlas' }));
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add workflow' }));
        expect(await within(dialog).findByRole('button', { name: 'Adding…' })).toBeDisabled();
        expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
        release();
        expect(await screen.findByText('Builder page')).toBeInTheDocument();
        expect(await screen.findByText('Imported My delivery')).toBeInTheDocument();
        expect(screen.getByText('Installed agent-po-writer')).toBeInTheDocument();
    });

    it('closes the template "Use in a project" dialog with Cancel', async () => {
        mountAt('/agents/marketplace/workflows/delivery');
        await userEvent.click(await screen.findByRole('button', { name: 'Use in a project' }));
        const dialog = await screen.findByRole('dialog');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('goes back to the marketplace from a missing entry', async () => {
        mountAt('/agents/marketplace/workflows/nope');
        await userEvent.click(await screen.findByRole('button', { name: 'Back to marketplace' }));
        expect(await screen.findByText('Marketplace page')).toBeInTheDocument();
    });
});
