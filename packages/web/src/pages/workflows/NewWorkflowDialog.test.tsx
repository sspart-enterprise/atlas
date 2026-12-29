// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeAgent, makeProject } from '../../test-utils/factories.js';
import { makeTemplates, makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { NewWorkflowDialog } from './NewWorkflowDialog.js';

const BASE = 'http://localhost:3000/api';

function mount(templateId?: string, inputKind?: 'repo') {
    const onClose = vi.fn();
    server.use(
        http.get(`${BASE}/workflows/templates`, () => HttpResponse.json(makeTemplates())),
        http.get(`${BASE}/agents`, () =>
            HttpResponse.json([makeAgent({ id: 'agent-coder', name: 'Coder' })])
        ),
        http.get(`${BASE}/projects`, () =>
            HttpResponse.json([makeProject({ id: 'p1', name: 'Atlas' })])
        )
    );
    const dialog = <NewWorkflowDialog open onClose={onClose} {...(templateId ? { templateId } : {})} {...(inputKind ? { inputKind } : {})} />;
    renderWithProviders(
        <Routes>
            <Route path="/workflows" element={dialog} />
            <Route path="/workflows/:id" element={<p>Builder page</p>} />
        </Routes>,
        { initialEntries: ['/workflows'] }
    );
    return onClose;
}

async function pickProject() {
    await userEvent.click(await screen.findByRole('combobox', { name: 'Project' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Atlas' }));
}

describe('NewWorkflowDialog', () => {
    it('scrolls to the template the marketplace picked', async () => {
        const seen: Array<string | null> = [];
        const original = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element) {
            seen.push(this.getAttribute('aria-label'));
        };
        try {
            const picked = makeTemplates()[0]!;
            mount(picked.id);
            await screen.findByRole('radio', { name: picked.name, checked: true });
            expect(seen).toContain(picked.name);
        } finally {
            Element.prototype.scrollIntoView = original;
        }
    });

    it('creates a blank loop workflow with the repo input kind and a manual trigger', async () => {
        let body: unknown = null;
        server.use(
            http.post(`${BASE}/workflows`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeWorkflow({ id: 'wf-new' }), { status: 201 });
            })
        );
        mount(undefined, 'repo');
        await pickProject();
        // Only Blank: no template is a loop workflow, and a loop has no trigger to pick.
        const options = within(screen.getByRole('radiogroup', { name: 'Start from' })).getAllByRole('radio');
        expect(options).toHaveLength(1);
        expect(screen.getByRole('radio', { name: /Blank loop workflow/ })).toHaveAttribute('aria-checked', 'true');
        expect(screen.queryByRole('combobox', { name: 'Runs when' })).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Create workflow' }));
        expect(await screen.findByText('Builder page')).toBeInTheDocument();
        expect(body).toEqual({
            name: 'Untitled workflow',
            project_id: 'p1',
            trigger: 'manual',
            input_kind: 'repo',
        });
    });

    it('creates a blank scheduled workflow seeded with a daily preset', async () => {
        let body: unknown = null;
        server.use(
            http.post(`${BASE}/workflows`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeWorkflow({ id: 'wf-new' }), { status: 201 });
            })
        );
        const onClose = mount('delivery');
        // Pre-selected template → switch back to Blank by click.
        const blank = await screen.findByRole('radio', { name: 'Blank' });
        expect(blank).toHaveAttribute('aria-checked', 'false');
        expect(screen.queryByRole('combobox', { name: 'Runs when' })).not.toBeInTheDocument();
        await userEvent.click(blank);
        expect(blank).toHaveAttribute('aria-checked', 'true');

        await pickProject();
        await userEvent.click(screen.getByRole('combobox', { name: 'Runs when' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Scheduled' }));
        await userEvent.click(screen.getByRole('button', { name: 'Create workflow' }));

        expect(await screen.findByText('Builder page')).toBeInTheDocument();
        expect(onClose).toHaveBeenCalled();
        expect(body).toEqual({
            name: 'Untitled workflow',
            project_id: 'p1',
            trigger: 'schedule',
            schedule_preset: 'daily',
            schedule_time_of_day: '09:00',
        });
    });

    it('selects a template from the keyboard and names the agents it will install', async () => {
        mount();
        const delivery = await screen.findByRole('radio', { name: 'Delivery' });
        // Agent chips: an installed agent reads by name, a missing one by its id label.
        expect(within(delivery).getByText('Coder')).toBeInTheDocument();
        fireEvent.keyDown(delivery, { key: 'Tab' });
        expect(delivery).toHaveAttribute('aria-checked', 'false');
        fireEvent.keyDown(delivery, { key: 'Enter' });
        expect(delivery).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByText(/Installs from the marketplace:/)).toBeInTheDocument();

        fireEvent.keyDown(screen.getByRole('radio', { name: 'Blank' }), { key: ' ' });
        expect(screen.getByRole('radio', { name: 'Blank' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.queryByText(/Installs from the marketplace:/)).not.toBeInTheDocument();
    });

    it('shows Creating… while pending and the error when creation fails', async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => {
            release = r;
        });
        server.use(
            http.post(`${BASE}/workflows`, async () => {
                await gate;
                return HttpResponse.json({ error: 'Project is archived' }, { status: 409 });
            })
        );
        const onClose = mount();
        await pickProject();
        await userEvent.click(screen.getByRole('button', { name: 'Create workflow' }));
        expect(await screen.findByRole('button', { name: 'Creating…' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
        release();
        expect(await screen.findByText('Project is archived')).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('creates from the picked template', async () => {
        let body: unknown = null;
        server.use(
            http.post(`${BASE}/workflows/from-template`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeWorkflow({ id: 'wf-t' }), { status: 201 });
            })
        );
        mount();
        await userEvent.click(await screen.findByRole('radio', { name: 'Build sub-task' }));
        await pickProject();
        await userEvent.click(screen.getByRole('button', { name: 'Create workflow' }));
        expect(await screen.findByText('Builder page')).toBeInTheDocument();
        expect(body).toEqual({ template_id: 'build', project_id: 'p1' });
    });
});
