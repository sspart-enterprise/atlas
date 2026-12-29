// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { AcceptUpgradeModal } from './AcceptUpgradeModal.js';
import { api } from '../../api/api.js';

const BASE = 'http://localhost:3000/api';

const diff = {
    marketplace_version: 4,
    local_pulled_version: 2,
    fields: {
        prompt_md: { changed: true, from: 'old prompt', to: 'new prompt' },
        settings_json: { changed: false, from: {}, to: {} },
        checklists: { changed: false, from: [], to: [] },
    },
};

const diffMultiChange = {
    marketplace_version: 5,
    local_pulled_version: 3,
    fields: {
        prompt_md: { changed: true, from: 'old prompt', to: 'new prompt' },
        settings_json: { changed: true, from: { a: 1 }, to: { a: 2 } },
        checklists: { changed: false, from: [], to: [] },
    },
};

const diffNoChange = {
    marketplace_version: 4,
    local_pulled_version: 4,
    fields: {
        prompt_md: { changed: false, from: 'same', to: 'same' },
        settings_json: { changed: false, from: {}, to: {} },
        checklists: { changed: false, from: [], to: [] },
    },
};

describe('AcceptUpgradeModal', () => {
    it('does not render content when open=false', () => {
        renderWithProviders(
            <AcceptUpgradeModal
                open={false}
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={() => {}}
                onDismissed={() => {}}
            />
        );
        expect(screen.queryByText(/review marketplace upgrade/i)).not.toBeInTheDocument();
    });

    it('renders the loading state then the diff body', async () => {
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json(diff)
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={() => {}}
                onDismissed={() => {}}
            />
        );
        await waitFor(() => {
            expect(screen.getByText(/marketplace v4/i)).toBeInTheDocument();
        });
        expect(screen.getByText('Apply Prompt')).toBeInTheDocument();
    });

    it('shows an error state on diff fetch failure', async () => {
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json({ error: 'boom' }, { status: 500 })
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={() => {}}
                onDismissed={() => {}}
            />
        );
        await waitFor(() => {
            expect(screen.queryByText(/loading diff/i)).not.toBeInTheDocument();
        });
    });

    it('fires onClose from the Cancel button', async () => {
        const onClose = vi.fn();
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json(diff)
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={onClose}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={() => {}}
                onDismissed={() => {}}
            />
        );
        await waitFor(() => {
            expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
        });
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(onClose).toHaveBeenCalled();
    });

    it('toggles a changed field checkbox to deselect it', async () => {
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json(diff)
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={() => {}}
                onDismissed={() => {}}
            />
        );
        const cb = (await screen.findByRole('checkbox')) as HTMLInputElement;
        // Initially checked because prompt_md is changed.
        expect(cb.checked).toBe(true);
        fireEvent.click(cb);
        expect(cb.checked).toBe(false);
        // Re-click to flip back on, exercising the add path of toggle().
        fireEvent.click(cb);
        expect(cb.checked).toBe(true);
    });

    it('renders the "no changes" message when nothing is different', async () => {
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json(diffNoChange)
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={() => {}}
                onDismissed={() => {}}
            />
        );
        await waitFor(() => {
            expect(screen.getByText(/catalog version is identical/i)).toBeInTheDocument();
        });
    });

    it('opens then confirms the Accept flow → fires onAccepted', async () => {
        const onAccepted = vi.fn();
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json(diff)
            ),
            http.post(`${BASE}/agents/agent-coder/accept-upgrade`, () =>
                HttpResponse.json({ id: 'agent-coder' })
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={onAccepted}
                onDismissed={() => {}}
            />
        );
        const acceptBtn = await screen.findByRole('button', { name: /Accept selected/i });
        fireEvent.click(acceptBtn);
        // ConfirmActionModal opens; find its primary action and click.
        const confirmBtn = await screen.findByRole('button', { name: /Apply selected/i });
        fireEvent.click(confirmBtn);
        await waitFor(() => expect(onAccepted).toHaveBeenCalled());
    });

    it.each([
        ['accept-upgrade', /Accept selected/i, /Apply selected/i],
        ['dismiss-upgrade', /Dismiss upgrade/i, 'Dismiss'],
    ] as const)('shows the error when %s fails instead of swallowing it', async (route, open, confirm) => {
        const onAccepted = vi.fn();
        const onDismissed = vi.fn();
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json(diff)
            ),
            http.post(`${BASE}/agents/agent-coder/${route}`, () =>
                HttpResponse.json({ error: 'Upgrade went stale', kind: 'conflict' }, { status: 409 })
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={onAccepted}
                onDismissed={onDismissed}
            />
        );
        fireEvent.click(await screen.findByRole('button', { name: open }));
        fireEvent.click(await screen.findByRole('button', { name: confirm }));
        await waitFor(() =>
            expect(screen.queryByRole('button', { name: confirm })).not.toBeInTheDocument()
        );
        expect(await screen.findByText(/Upgrade went stale/)).toBeInTheDocument();
        expect(onAccepted).not.toHaveBeenCalled();
        expect(onDismissed).not.toHaveBeenCalled();
    });

    it('opens then confirms the Dismiss flow → fires onDismissed', async () => {
        const onDismissed = vi.fn();
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json(diff)
            ),
            http.post(`${BASE}/agents/agent-coder/dismiss-upgrade`, () =>
                HttpResponse.json({ id: 'agent-coder' })
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={() => {}}
                onDismissed={onDismissed}
            />
        );
        const dismissBtn = await screen.findByRole('button', { name: /Dismiss upgrade/i });
        fireEvent.click(dismissBtn);
        const confirmBtn = await screen.findByRole('button', { name: 'Dismiss' });
        fireEvent.click(confirmBtn);
        await waitFor(() => expect(onDismissed).toHaveBeenCalled());
    });

    it('renders all changed JSON/text fields with their checkboxes', async () => {
        server.use(
            http.get(`${BASE}/marketplace/agents/agent-coder/diff/agent-coder`, () =>
                HttpResponse.json(diffMultiChange)
            )
        );
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={() => {}}
                onDismissed={() => {}}
            />
        );
        await waitFor(() => {
            expect(screen.getByText('Apply Prompt')).toBeInTheDocument();
        });
        expect(screen.getByText('Apply Settings')).toBeInTheDocument();
    });
});

describe('AcceptUpgradeModal — fallbacks and backing out', () => {
    const DIFF_URL = `${BASE}/marketplace/agents/agent-coder/diff/agent-coder`;
    function mount(onAccepted = vi.fn(), onDismissed = vi.fn()) {
        renderWithProviders(
            <AcceptUpgradeModal
                open
                onClose={() => {}}
                agentId="agent-coder"
                marketplaceId="agent-coder"
                onAccepted={onAccepted}
                onDismissed={onDismissed}
            />
        );
    }

    it('says the diff failed to load when the rejection is not an Error', async () => {
        const spy = vi.spyOn(api.marketplace, 'diff').mockRejectedValueOnce('offline');
        try {
            mount();
            expect(await screen.findByText('Failed to load diff')).toBeInTheDocument();
        } finally {
            spy.mockRestore();
        }
    });

    it('shows "?" for a local copy with no recorded version', async () => {
        server.use(http.get(DIFF_URL, () => HttpResponse.json({ ...diff, local_pulled_version: null })));
        mount();
        expect(await screen.findByText(/your version v\s*\?/)).toBeInTheDocument();
    });

    it('backs out of both confirmations without changing anything', async () => {
        const onAccepted = vi.fn();
        const onDismissed = vi.fn();
        server.use(http.get(DIFF_URL, () => HttpResponse.json(diff)));
        mount(onAccepted, onDismissed);

        fireEvent.click(await screen.findByRole('button', { name: /Accept selected/i }));
        expect(await screen.findByRole('button', { name: /Apply selected/i })).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1)!);
        await waitFor(() => expect(screen.queryByRole('button', { name: /Apply selected/i })).not.toBeInTheDocument());

        fireEvent.click(screen.getByRole('button', { name: /Dismiss upgrade/i }));
        expect(await screen.findByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1)!);
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument());

        expect(onAccepted).not.toHaveBeenCalled();
        expect(onDismissed).not.toHaveBeenCalled();
    });
});
