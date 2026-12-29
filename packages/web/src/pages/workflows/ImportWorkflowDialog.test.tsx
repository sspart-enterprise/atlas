// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import type { IWorkflowImportResult } from '@atlas/shared';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeProject } from '../../test-utils/factories.js';
import { makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { ImportWorkflowDialog, importDetail } from './ImportWorkflowDialog.js';

const BASE = 'http://localhost:3000/api';

function mount(onClose = vi.fn()) {
    server.use(
        http.get(`${BASE}/projects`, () =>
            HttpResponse.json([makeProject({ id: 'p1', name: 'Atlas' })])
        )
    );
    renderWithProviders(
        <>
            <SspartToaster />
            <Routes>
                <Route path="/workflows" element={<ImportWorkflowDialog open onClose={onClose} />} />
                <Route path="/workflows/:id" element={<p>Builder page</p>} />
            </Routes>
        </>,
        { initialEntries: ['/workflows'] }
    );
    return onClose;
}

async function fill() {
    await userEvent.click(await screen.findByRole('combobox', { name: 'Project' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Atlas' }));
    const file = new File(['zip'], 'delivery.zip', { type: 'application/zip' });
    fireEvent.change(screen.getByTestId('workflow-zip-input'), { target: { files: [file] } });
}

describe('ImportWorkflowDialog', () => {
    // An import can upgrade a stale agent and can decline to touch an edited
    // one. Both have to be visible: silently changing the Owner's agents, or
    // silently not changing them, are each their own kind of surprise.
    it('names upgraded agents and the edited ones it deliberately left alone', () => {
        const detail = importDetail({
            workflow: makeWorkflow({ id: 'wf-1', name: 'Delivery' }),
            sub_workflows: [],
            installed_agents: [],
            reused_agents: [],
            agents: {
                installed: [],
                upgraded: ['agent-coder'],
                skipped_edited: ['agent-qa-writer'],
                unchanged: [],
                paused: [],
            },
            workflows: { created: [], upgraded: [], reused: [], skipped_edited: [] },
        });
        expect(detail).toContain('Upgraded agent-coder');
        expect(detail).toContain('Kept your edits to agent-qa-writer');
    });

    it('needs a project and a file, uploads them, then opens the imported workflow', async () => {
        const result: IWorkflowImportResult = {
            workflow: makeWorkflow({ id: 'wf-new', name: 'Delivery' }),
            sub_workflows: [],
            installed_agents: ['agent-coder'],
            reused_agents: [],
            agents: { installed: ['agent-coder'], upgraded: [], skipped_edited: [], unchanged: [], paused: [] },
            workflows: { created: ['wf-new'], upgraded: [], reused: [], skipped_edited: [] },
        };
        let hit = false;
        server.use(
            http.post(`${BASE}/workflows/import`, () => {
                hit = true;
                return HttpResponse.json(result, { status: 201 });
            })
        );
        const onClose = mount();
        const importButton = screen.getByRole('button', { name: 'Import' });
        expect(importButton).toBeDisabled();

        await fill();
        expect(screen.getByText('delivery.zip')).toBeInTheDocument();
        expect(importButton).toBeEnabled();
        await userEvent.click(importButton);

        expect(await screen.findByText('Builder page')).toBeInTheDocument();
        expect(hit).toBe(true);
        expect(onClose).toHaveBeenCalled();
    });

    it('shows why an import was rejected', async () => {
        server.use(
            http.post(`${BASE}/workflows/import`, () =>
                HttpResponse.json(
                    { error: 'Workflow bundle: missing workflow.json', kind: 'validation_error' },
                    { status: 400 }
                )
            )
        );
        mount();
        await fill();
        await userEvent.click(screen.getByRole('button', { name: 'Import' }));
        expect(
            await screen.findByText('Workflow bundle: missing workflow.json')
        ).toBeInTheDocument();
    });

    // A delivery bundle brings its build/test sub-workflows with it. They are
    // created silently otherwise, and the Owner finds workflows they did not
    // make.
    it('names the sub-workflows the bundle brought along', () => {
        const detail = importDetail({
            workflow: makeWorkflow({ id: 'wf-1', name: 'Delivery' }),
            sub_workflows: [
                makeWorkflow({ id: 'wf-build', name: 'Build sub-task' }),
                makeWorkflow({ id: 'wf-test', name: 'Test sub-task' }),
            ],
            installed_agents: [],
            reused_agents: [],
            agents: {
                installed: [],
                upgraded: [],
                skipped_edited: [],
                unchanged: [],
                paused: [],
            },
            workflows: { created: [], upgraded: [], reused: [], skipped_edited: [] },
        });
        expect(detail).toContain('Sub-workflows Build sub-task, Test sub-task');
    });

    it('names installed, reused and paused agents, singular and plural', () => {
        const base: IWorkflowImportResult = {
            workflow: makeWorkflow({ id: 'wf-1', name: 'Delivery' }),
            sub_workflows: [],
            installed_agents: ['agent-a'],
            reused_agents: ['agent-b'],
            agents: { installed: [], upgraded: [], skipped_edited: [], unchanged: [], paused: ['agent-b'] },
            workflows: { created: [], upgraded: [], reused: [], skipped_edited: [] },
        };
        expect(importDetail(base)).toBe(
            'Installed agent-a · Reused agent-b · agent-b is paused — runs will wait there until you enable it'
        );
        expect(
            importDetail({ ...base, installed_agents: [], reused_agents: [], agents: { ...base.agents, paused: ['x', 'y'] } })
        ).toBe('x, y are paused — runs will wait there until you enable them');
        expect(
            importDetail({ ...base, installed_agents: [], reused_agents: [], agents: { ...base.agents, paused: [] } })
        ).toBe('');
    });

    it('imports without a detail line, shows Importing… while pending, and clears a deselected file', async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => {
            release = r;
        });
        server.use(
            http.post(`${BASE}/workflows/import`, async () => {
                await gate;
                return HttpResponse.json(
                    {
                        workflow: makeWorkflow({ id: 'wf-new', name: 'Delivery' }),
                        sub_workflows: [],
                        installed_agents: [],
                        reused_agents: [],
                        agents: { installed: [], upgraded: [], skipped_edited: [], unchanged: [], paused: [] },
                        workflows: { created: [], upgraded: [], reused: [], skipped_edited: [] },
                    },
                    { status: 201 }
                );
            })
        );
        mount();
        await fill();
        const input = screen.getByTestId('workflow-zip-input');
        fireEvent.change(input, { target: { files: [] } });
        expect(screen.getByText('Click to choose a .zip file')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();

        fireEvent.change(input, {
            target: { files: [new File(['zip'], 'delivery.zip', { type: 'application/zip' })] },
        });
        await userEvent.click(screen.getByRole('button', { name: 'Import' }));
        expect(await screen.findByRole('button', { name: 'Importing…' })).toBeDisabled();
        release();
        expect(await screen.findByText('Builder page')).toBeInTheDocument();
        expect(await screen.findByText('Imported Delivery')).toBeInTheDocument();
    });

    // The drop zone is a div with role="button", so the keyboard path is hand
    // written rather than free. Enter and Space both have to reach the picker
    // or the dialog is mouse-only.
    it('opens the file picker by click, Enter and Space', async () => {
        mount();
        const input = screen.getByTestId('workflow-zip-input');
        const click = vi.spyOn(input, 'click').mockImplementation(() => undefined);
        const zone = await screen.findByRole('button', { name: 'Choose a .zip file' });

        await userEvent.click(zone);
        expect(click).toHaveBeenCalledTimes(1);

        fireEvent.keyDown(zone, { key: 'Enter' });
        expect(click).toHaveBeenCalledTimes(2);

        fireEvent.keyDown(zone, { key: ' ' });
        expect(click).toHaveBeenCalledTimes(3);

        // Any other key is inert — Tab must still move focus off the zone.
        fireEvent.keyDown(zone, { key: 'Tab' });
        expect(click).toHaveBeenCalledTimes(3);
    });
});
