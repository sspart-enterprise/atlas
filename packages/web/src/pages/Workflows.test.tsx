import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import type { IWorkflowTemplate } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeAgent, makeProject } from '../test-utils/factories.js';
import { makeTemplates, makeWorkflow } from '../test-utils/workflowFixtures.js';
import { Workflows } from './Workflows.js';

const BASE = 'http://localhost:3000/api';

// `PageFab` renders only on mobile. Flipping this drives the FAB path that
// the desktop tests never reach — the FAB is the only way to create a
// workflow on a phone, because the header button is `display: none` there.
let isMobile = false;
vi.mock('../hooks/useIsMobile.js', () => ({
    useIsMobile: () => isMobile,
}));

const DEV_TEMPLATE: IWorkflowTemplate = {
    id: 'dev',
    name: 'Development',
    description: 'Architect, coder and reviewer — one PR per story.',
    version: 1,
    input_kind: 'item',
    trigger: 'item_ready',
    use_worktree: true,
    push_code: true,
    raises_pr: true,
    graph: makeWorkflow().graph,
};

function mount(workflows = [makeWorkflow()], entry = '/workflows') {
    server.use(
        http.get(`${BASE}/workflows`, () => HttpResponse.json(workflows)),
        http.get(`${BASE}/workflows/templates`, () => HttpResponse.json([DEV_TEMPLATE])),
        http.get(`${BASE}/projects`, () =>
            HttpResponse.json([makeProject({ id: 'p1', name: 'Atlas' })])
        ),
        http.get(`${BASE}/agents`, () =>
            HttpResponse.json([makeAgent({ id: 'agent-coder', name: 'Coder' })])
        )
    );
    return renderWithProviders(
        <Routes>
            <Route path="/workflows" element={<Workflows />} />
            <Route path="/workflows/:id" element={<div>builder page</div>} />
        </Routes>,
        { initialEntries: [entry] }
    );
}

describe('Workflows page', () => {
    beforeEach(() => {
        isMobile = false;
    });

    it('opens the create flow with the repo input kind when sent from a For-each step', async () => {
        let body: unknown = null;
        server.use(
            http.post(`${BASE}/workflows`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeWorkflow({ id: 'wf-new' }), { status: 201 });
            })
        );
        mount([makeWorkflow()], '/workflows?new=repo');
        await userEvent.click(await screen.findByRole('combobox', { name: 'Project' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Atlas' }));
        await userEvent.click(screen.getByRole('button', { name: 'Create workflow' }));
        await screen.findByText('builder page');
        expect(body).toMatchObject({ project_id: 'p1', input_kind: 'repo', trigger: 'manual' });
    });

    it('renders a card per workflow', async () => {
        mount([
            makeWorkflow(),
            makeWorkflow({
                id: 'wf-2',
                name: 'Planning',
                status: 'inactive',
                input_kind: 'none',
                trigger: 'manual',
            }),
        ]);
        expect(screen.getByRole('heading', { name: 'Workflows' })).toBeInTheDocument();
        const dev = (await screen.findByText('Development')).closest(
            '[role="button"]'
        ) as HTMLElement;
        expect(within(dev).getByText('Active')).toBeInTheDocument();
        expect(within(dev).getByText('On item ready')).toBeInTheDocument();
        expect(within(dev).getByText('Per Task')).toBeInTheDocument();
        await waitFor(() => expect(within(dev).getByText(/Atlas/)).toBeInTheDocument());
        const planning = screen.getByText('Planning').closest('[role="button"]') as HTMLElement;
        expect(within(planning).getByText('Inactive')).toBeInTheDocument();
        expect(within(planning).getByText('Project run')).toBeInTheDocument();
    });

    it('counts one workflow in the singular', async () => {
        mount([makeWorkflow()]);
        await screen.findByText('Development');
        expect(screen.getByText(/^\s*workflow ·/)).toBeInTheDocument();
    });

    it('shows the empty state when there are no workflows', async () => {
        mount([]);
        expect(await screen.findByText('No workflows yet')).toBeInTheDocument();
    });

    // Both routes out, matching the Agents empty state. The header actions are
    // `display: none` below md, so on a phone this is the only surface offering
    // either one. "Create new" rather than "New workflow" keeps the exact-name
    // query in the template test below unambiguous.
    it('offers both Create new and Browse marketplace in the empty state', async () => {
        mount([]);
        expect(await screen.findByText('No workflows yet')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /create new/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /browse marketplace/i })).toBeInTheDocument();
    });

    it('creates a workflow from a template and opens the builder', async () => {
        const user = userEvent.setup();
        let sent: unknown = null;
        mount([]);
        server.use(
            http.post(`${BASE}/workflows/from-template`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json(makeWorkflow({ id: 'wf-new' }), { status: 201 });
            })
        );

        await user.click(await screen.findByRole('button', { name: 'New workflow' }));
        const dialog = await screen.findByRole('dialog');
        const create = within(dialog).getByRole('button', { name: 'Create workflow' });
        expect(create).toBeDisabled();

        await user.click(within(dialog).getByLabelText('Project'));
        await user.click(await screen.findByRole('option', { name: 'Atlas' }));
        const template = await within(dialog).findByRole('radio', { name: 'Development' });
        expect(within(template).getByText('Coder')).toBeInTheDocument();
        // Uninstalled catalog agents read as names and are flagged for install.
        expect(within(template).getByText('Reviewer')).toBeInTheDocument();
        await user.click(template);
        expect(
            within(dialog).getByText(/Installs from the marketplace: Reviewer/)
        ).toBeInTheDocument();

        await user.click(create);
        await waitFor(() => expect(sent).toEqual({ template_id: 'dev', project_id: 'p1' }));
        expect(await screen.findByText('builder page')).toBeInTheDocument();
    });

    // The dialog used to list only the SELECTED template's own graph, so
    // picking Delivery promised four agents while creating it installed ten —
    // the rest belong to its sub-templates. `agent-coder` here reaches the list
    // only through `template:build`.
    it('lists the sub-templates’ agents too, not just the parent graph’s', async () => {
        const user = userEvent.setup();
        server.use(
            http.get(`${BASE}/workflows`, () => HttpResponse.json([])),
            http.get(`${BASE}/workflows/templates`, () => HttpResponse.json(makeTemplates())),
            http.get(`${BASE}/projects`, () => HttpResponse.json([makeProject({ id: 'p1', name: 'Atlas' })])),
            // Nothing installed, so every referenced agent shows as "installs".
            http.get(`${BASE}/agents`, () => HttpResponse.json([]))
        );
        renderWithProviders(
            <Routes>
                <Route path="/workflows" element={<Workflows />} />
            </Routes>,
            { initialEntries: ['/workflows'] }
        );

        await user.click(await screen.findByRole('button', { name: 'New workflow' }));
        const dialog = await screen.findByRole('dialog');
        await user.click(await within(dialog).findByRole('radio', { name: 'Delivery' }));

        const installs = within(dialog).getByText(/Installs from the marketplace:/);
        expect(installs.textContent).toContain('PO Writer');
        expect(installs.textContent).toContain('Coder');
    });

    it('opens the builder when a card is clicked', async () => {
        mount([makeWorkflow({ id: 'wf-7', name: 'Release' })]);
        await userEvent.click(await screen.findByText('Release'));
        expect(await screen.findByText('builder page')).toBeInTheDocument();
    });

    it('opens the builder when a focused card is activated with Enter', async () => {
        // The card is a `role="button"` with `tabIndex={0}`, which promises
        // keyboard operability. Without the Enter handler that promise is a
        // lie to every screen-reader and keyboard-only user.
        mount([makeWorkflow({ id: 'wf-7', name: 'Release' })]);
        const card = (await screen.findByText('Release')).closest('[role="button"]') as HTMLElement;
        card.focus();
        await userEvent.keyboard('{Enter}');
        expect(await screen.findByText('builder page')).toBeInTheDocument();
    });

    it('leaves the card alone for other keys', async () => {
        mount([makeWorkflow({ id: 'wf-7', name: 'Release' })]);
        const card = (await screen.findByText('Release')).closest('[role="button"]') as HTMLElement;
        card.focus();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByText('builder page')).not.toBeInTheDocument();
    });

    // NOTE: the two header buttons are matched by regex, not exact name. Their
    // Material-Symbols ligature span is not `aria-hidden`, so their accessible
    // names are literally "addNew workflow" and "uploadImport" (see the A11Y
    // note in the report — systemic across all 152 icon spans, not this page's
    // doing). An exact-name query here would paper over that.
    it('opens the new-workflow dialog from the header button', async () => {
        mount([makeWorkflow()]);
        await screen.findByText('Development');
        await userEvent.click(screen.getByRole('button', { name: /New workflow/ }));
        expect(
            within(await screen.findByRole('dialog')).getByRole('button', {
                name: 'Create workflow',
            })
        ).toBeInTheDocument();
    });

    it('opens and dismisses the import dialog without leaving the list', async () => {
        // Import is destructive-adjacent (it installs agents), so backing out
        // of the dialog must return the Owner to the list untouched.
        mount([makeWorkflow()]);
        await screen.findByText('Development');
        await userEvent.click(screen.getByRole('button', { name: /Import/ }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText('Import workflow')).toBeInTheDocument();

        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByText('Import workflow')).not.toBeInTheDocument());
        expect(screen.getByText('Development')).toBeInTheDocument();
    });

    it('offers the create FAB on mobile, where the header button is hidden', async () => {
        // On a phone the header's "New workflow" button is `display: none`,
        // so the FAB is the only way to start one. If its handler regresses,
        // creating a workflow becomes impossible on mobile.
        isMobile = true;
        mount([makeWorkflow()]);
        await screen.findByText('Development');
        // Both the header button and the FAB are named "New workflow" — the
        // header one used to be "addNew workflow" only because its icon
        // ligature leaked into the name (G-015), which is not something to
        // rely on. jsdom applies no media query, so the header button is
        // still in the tree here even though a phone hides it with CSS.
        // `getByLabelText` matches the FAB's explicit aria-label and not the
        // header button, which is named by its text content.
        const fab = screen.getByLabelText('New workflow');
        await userEvent.click(fab);
        expect(
            within(await screen.findByRole('dialog')).getByRole('button', {
                name: 'Create workflow',
            })
        ).toBeInTheDocument();
    });
});

describe('Workflows page — edges', () => {
    beforeEach(() => {
        isMobile = false;
    });

    it('counts a one-agent workflow in the singular and names unknown or missing projects', async () => {
        const one = makeWorkflow().graph;
        mount([
            makeWorkflow({
                id: 'wf-a',
                name: 'Solo',
                project_id: 'p-gone',
                graph: { nodes: one.nodes.filter((n) => n.id !== 'review'), edges: [] },
            }),
            makeWorkflow({ id: 'wf-b', name: 'Orgwide', project_id: null }),
        ]);
        const solo = (await screen.findByText('Solo')).closest('[role="button"]') as HTMLElement;
        await waitFor(() => expect(within(solo).getByText(/Unknown project/)).toBeInTheDocument());
        expect(within(solo).getByText(/agent$/)).toBeInTheDocument();
        const org = screen.getByText('Orgwide').closest('[role="button"]') as HTMLElement;
        expect(within(org).getByText(/No project/)).toBeInTheDocument();
        expect(within(org).getByText(/agents$/)).toBeInTheDocument();
    });

    it('says when the workflows could not load', async () => {
        server.use(
            http.get(`${BASE}/workflows`, () =>
                HttpResponse.json({ error: 'Database is locked' }, { status: 500 })
            )
        );
        renderWithProviders(<Workflows />);
        expect(await screen.findByText(/Couldn.t load workflows: Database is locked/)).toBeInTheDocument();
    });

    it('browses the marketplace from the empty state', async () => {
        server.use(http.get(`${BASE}/workflows`, () => HttpResponse.json([])));
        renderWithProviders(
            <Routes>
                <Route path="/workflows" element={<Workflows />} />
                <Route path="/agents/marketplace" element={<p>Marketplace page</p>} />
            </Routes>,
            { initialEntries: ['/workflows'] }
        );
        await userEvent.click(await screen.findByRole('button', { name: 'Browse marketplace' }));
        expect(await screen.findByText('Marketplace page')).toBeInTheDocument();
    });

    it('closes the new-workflow dialog with Cancel', async () => {
        mount();
        await userEvent.click(await screen.findByRole('button', { name: /New workflow/ }));
        const dialog = await screen.findByRole('dialog');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });
});
