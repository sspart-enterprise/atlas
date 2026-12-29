// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { defaultHandlers } from '../../test-utils/mock-handlers.js';
import { QualityChecklistCard } from './QualityChecklistCard.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { api } from '../../api/api.js';

const BASE = 'http://localhost:3000/api';

function labelInputs(): HTMLInputElement[] {
    return screen.queryAllByRole('textbox') as HTMLInputElement[];
}

describe('QualityChecklistCard', () => {
    it('shows the empty state and explains the fail path', async () => {
        server.use(...defaultHandlers);
        renderWithProviders(<QualityChecklistCard agentId="agent-coder" />);
        expect(await screen.findByText(/No checks yet/i)).toBeInTheDocument();
        expect(screen.getByText(/workflow's fail path/i)).toBeInTheDocument();
    });

    it('keeps Save disabled until the checklist differs from what is saved', async () => {
        server.use(
            http.get(`${BASE}/agents/agent-coder/checklists`, () =>
                HttpResponse.json([
                    { id: 1, agent_id: 'agent-coder', label: 'Tests pass', sort_order: 0, required: true },
                ])
            ),
            ...defaultHandlers
        );
        renderWithProviders(<QualityChecklistCard agentId="agent-coder" />);
        await waitFor(() => expect(labelInputs().map((i) => i.value)).toEqual(['Tests pass']));
        expect(screen.getByRole('button', { name: /Save checklist/i })).toBeDisabled();

        await userEvent.type(labelInputs()[0]!, '!');
        expect(screen.getByRole('button', { name: /Save checklist/i })).toBeEnabled();
    });

    it('hydrates persisted checks, adds, removes via confirm, and saves the result', async () => {
        let saved: unknown = null;
        server.use(
            http.get(`${BASE}/agents/agent-coder/checklists`, () =>
                HttpResponse.json([
                    {
                        id: 1,
                        agent_id: 'agent-coder',
                        label: 'Tests pass',
                        sort_order: 0,
                        required: true,
                    },
                    {
                        id: 2,
                        agent_id: 'agent-coder',
                        label: 'Lint clean',
                        sort_order: 1,
                        required: false,
                    },
                ])
            ),
            http.put(`${BASE}/agents/agent-coder/checklists`, async ({ request }) => {
                saved = await request.json();
                return HttpResponse.json([]);
            }),
            ...defaultHandlers
        );
        renderWithProviders(<QualityChecklistCard agentId="agent-coder" />);
        await waitFor(() =>
            expect(labelInputs().map((i) => i.value)).toEqual(['Tests pass', 'Lint clean'])
        );

        await userEvent.click(screen.getByRole('button', { name: /Add check/i }));
        const added = labelInputs()[2];
        await userEvent.clear(added!);
        await userEvent.type(added!, 'Docs updated');

        await userEvent.click(
            screen.getByRole('button', { name: /Remove checklist item: Lint clean/i })
        );
        expect(await screen.findByText(/Delete this checklist item/i)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: /Delete item/i }));
        await waitFor(() =>
            expect(labelInputs().map((i) => i.value)).toEqual(['Tests pass', 'Docs updated'])
        );

        await userEvent.click(screen.getByRole('button', { name: /Save checklist/i }));
        await waitFor(() =>
            expect(saved).toEqual({
                items: [
                    { label: 'Tests pass', sort_order: 0, required: true },
                    { label: 'Docs updated', sort_order: 1, required: true },
                ],
            })
        );
    });

    it('Cancel in the confirm dialog keeps the check', async () => {
        server.use(
            http.get(`${BASE}/agents/agent-coder/checklists`, () =>
                HttpResponse.json([
                    {
                        id: 1,
                        agent_id: 'agent-coder',
                        label: 'Tests pass',
                        sort_order: 0,
                        required: true,
                    },
                ])
            ),
            ...defaultHandlers
        );
        renderWithProviders(<QualityChecklistCard agentId="agent-coder" />);
        await userEvent.click(
            await screen.findByRole('button', { name: /Remove checklist item: Tests pass/i })
        );
        await userEvent.click(await screen.findByRole('button', { name: /Cancel/i }));
        await waitFor(() =>
            expect(screen.queryByText(/Delete this checklist item/i)).not.toBeInTheDocument()
        );
        expect(labelInputs().map((i) => i.value)).toEqual(['Tests pass']);
    });
});

describe('QualityChecklistCard — failed saves and closing the confirm', () => {
    const one = [{ id: 1, agent_id: 'agent-coder', label: 'Tests pass', sort_order: 0, required: true }];

    function mount() {
        server.use(
            http.get(`${BASE}/agents/agent-coder/checklists`, () => HttpResponse.json(one)),
            ...defaultHandlers
        );
        renderWithProviders(
            <>
                <QualityChecklistCard agentId="agent-coder" />
                <SspartToaster />
            </>
        );
    }

    async function addAndSave() {
        await userEvent.click(await screen.findByRole('button', { name: /add check/i }));
        await userEvent.click(screen.getByRole('button', { name: 'Save checklist' }));
    }

    it('says why a save failed', async () => {
        server.use(
            http.put(`${BASE}/agents/agent-coder/checklists`, () =>
                HttpResponse.json({ error: 'label too long' }, { status: 400 })
            )
        );
        mount();
        await addAndSave();
        expect(await screen.findByText('Save failed')).toBeInTheDocument();
        expect(screen.getByText('label too long')).toBeInTheDocument();
    });

    it('shows a non-Error save rejection as text', async () => {
        const spy = vi.spyOn(api.agents, 'setChecklists').mockRejectedValueOnce('offline');
        try {
            mount();
            await addAndSave();
            expect(await screen.findByText('offline')).toBeInTheDocument();
        } finally {
            spy.mockRestore();
        }
    });

    it('closes the confirm with its X and with Escape, keeping the check', async () => {
        mount();
        const remove = await screen.findByRole('button', { name: /Remove checklist item: Tests pass/i });
        await userEvent.click(remove);
        await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByText(/Delete this checklist item/i)).not.toBeInTheDocument());
        await userEvent.click(remove);
        expect(await screen.findByText(/Delete this checklist item/i)).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByText(/Delete this checklist item/i)).not.toBeInTheDocument());
        expect(labelInputs().map((i) => i.value)).toEqual(['Tests pass']);
    });
});

describe('QualityChecklistCard — double-clicking Delete', () => {
    it('removes only the one item even if Delete is clicked again while the dialog closes', async () => {
        server.use(
            http.get(`${BASE}/agents/agent-coder/checklists`, () =>
                HttpResponse.json([
                    { id: 1, agent_id: 'agent-coder', label: 'Tests pass', sort_order: 0, required: true },
                    { id: 2, agent_id: 'agent-coder', label: 'Lint clean', sort_order: 1, required: false },
                ])
            ),
            ...defaultHandlers
        );
        renderWithProviders(<QualityChecklistCard agentId="agent-coder" />);
        await userEvent.click(
            await screen.findByRole('button', { name: /Remove checklist item: Tests pass/i })
        );
        const del = await screen.findByRole('button', { name: 'Delete item' });
        fireEvent.click(del);
        fireEvent.click(del);
        await waitFor(() => expect(labelInputs().map((i) => i.value)).toEqual(['Lint clean']));
    });
});
