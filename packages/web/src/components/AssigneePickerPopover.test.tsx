// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeAgent } from '../test-utils/factories.js';
import { AssigneePickerPopover } from './AssigneePickerPopover.js';
import { makeUser } from '../test-utils/factories.js';

const BASE = 'http://localhost:3000/api';

function makeAnchor(): HTMLElement {
    const el = document.createElement('button');
    document.body.appendChild(el);
    return el;
}

const ACTIVE_AGENT = makeAgent({
    id: 'agent-coder',
    name: 'Coder',
    status: 'active',
    accent_color: '#31AB46',
});

describe('AssigneePickerPopover', () => {
    it('mounts without crashing in closed state', () => {
        server.use(...defaultHandlers);
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={null}
                open={false}
                onClose={vi.fn()}
                assigneeAgentId={null}
                onAssign={vi.fn()}
            />
        );
    });

    it('open=true — owner menu item is visible', async () => {
        server.use(...defaultHandlers);
        const anchor = makeAnchor();
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={anchor}
                open
                onClose={vi.fn()}
                assigneeAgentId={null}
                onAssign={vi.fn()}
            />
        );
        await waitFor(
            () => {
                const items = screen.queryAllByRole('menuitemradio');
                expect(items.length).toBeGreaterThan(0);
                expect(items.some((el) => el.textContent?.includes('Owner'))).toBe(true);
            },
            { timeout: 5000 }
        );
    });

    it('open=true — active agents from API are listed', async () => {
        server.use(
            http.get(`${BASE}/agents`, () => HttpResponse.json([ACTIVE_AGENT])),
            ...defaultHandlers
        );
        const anchor = makeAnchor();
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={anchor}
                open
                onClose={vi.fn()}
                assigneeAgentId={null}
                onAssign={vi.fn()}
            />
        );
        await waitFor(
            () => {
                const items = screen.queryAllByRole('menuitemradio');
                expect(items.some((el) => el.textContent?.includes('Coder'))).toBe(true);
            },
            { timeout: 5000 }
        );
    });

    it('assigneeAgentId === null — the Owner row is checked', async () => {
        server.use(...defaultHandlers);
        const anchor = makeAnchor();
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={anchor}
                open
                onClose={vi.fn()}
                assigneeAgentId={null}
                onAssign={vi.fn()}
            />
        );
        await waitFor(
            () => {
                const items = screen.queryAllByRole('menuitemradio');
                expect(items.length).toBeGreaterThan(0);
            },
            { timeout: 5000 }
        );
        expect(
            screen.getAllByRole('menuitemradio', { checked: true }).map((el) => el.textContent)
        ).toEqual([expect.stringMatching(/Owner$/)]);
    });

    it('assigneeAgentId === agent id — only the row of that agent is checked', async () => {
        server.use(
            http.get(`${BASE}/agents`, () => HttpResponse.json([ACTIVE_AGENT])),
            ...defaultHandlers
        );
        const anchor = makeAnchor();
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={anchor}
                open
                onClose={vi.fn()}
                assigneeAgentId="agent-coder"
                onAssign={vi.fn()}
            />
        );
        await waitFor(
            () => {
                const items = screen.queryAllByRole('menuitemradio');
                expect(items.some((el) => el.textContent?.includes('Coder'))).toBe(true);
            },
            { timeout: 5000 }
        );
        expect(
            screen.getAllByRole('menuitemradio', { checked: true }).map((el) => el.textContent)
        ).toEqual([expect.stringContaining('Coder')]);
    });

    it('onAssign(null) called when clicking Owner row', async () => {
        server.use(...defaultHandlers);
        const anchor = makeAnchor();
        const onAssign = vi.fn();
        const onClose = vi.fn();
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={anchor}
                open
                onClose={onClose}
                assigneeAgentId="agent-coder"
                onAssign={onAssign}
            />
        );
        await waitFor(
            () => {
                const items = screen.queryAllByRole('menuitemradio');
                expect(items.some((el) => el.textContent?.includes('Owner'))).toBe(true);
            },
            { timeout: 5000 }
        );
        const ownerItem = screen
            .getAllByRole('menuitemradio')
            .find((el) => el.textContent?.includes('Owner'))!;
        fireEvent.click(ownerItem);
        expect(onAssign).toHaveBeenCalledWith(null);
        expect(onClose).toHaveBeenCalled();
    });

    it('onAssign(w.id) called when clicking an agent row', async () => {
        server.use(
            http.get(`${BASE}/agents`, () => HttpResponse.json([ACTIVE_AGENT])),
            ...defaultHandlers
        );
        const anchor = makeAnchor();
        const onAssign = vi.fn();
        const onClose = vi.fn();
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={anchor}
                open
                onClose={onClose}
                assigneeAgentId={null}
                onAssign={onAssign}
            />
        );
        await waitFor(
            () => {
                const items = screen.queryAllByRole('menuitemradio');
                expect(items.some((el) => el.textContent?.includes('Coder'))).toBe(true);
            },
            { timeout: 5000 }
        );
        const coderItem = screen
            .getAllByRole('menuitemradio')
            .find((el) => el.textContent?.includes('Coder'))!;
        fireEvent.click(coderItem);
        expect(onAssign).toHaveBeenCalledWith('agent-coder');
        expect(onClose).toHaveBeenCalled();
    });

    it('inactive agents are NOT listed', async () => {
        const inactiveAgent = makeAgent({
            id: 'agent-inactive',
            name: 'InactiveBot',
            status: 'inactive',
        });
        server.use(
            http.get(`${BASE}/agents`, () => HttpResponse.json([inactiveAgent])),
            ...defaultHandlers
        );
        const anchor = makeAnchor();
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={anchor}
                open
                onClose={vi.fn()}
                assigneeAgentId={null}
                onAssign={vi.fn()}
            />
        );
        await waitFor(
            () => {
                const items = screen.queryAllByRole('menuitemradio');
                expect(items.length).toBeGreaterThan(0);
            },
            { timeout: 5000 }
        );
        const items = screen.getAllByRole('menuitemradio');
        expect(items.some((el) => el.textContent?.includes('InactiveBot'))).toBe(false);
    });

    it('suggestedRole="po" lists PO-role agents first under a "Suggested" header', async () => {
        server.use(
            http.get(`${BASE}/agents`, () =>
                HttpResponse.json([
                    makeAgent({ id: 'eng', name: 'EngBot', status: 'active', role_id: 'engineer' }),
                    makeAgent({ id: 'po', name: 'PoBot', status: 'active', role_id: 'po' }),
                ])
            ),
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ display_name: 'Alex' })))
        );
        renderWithProviders(
            <AssigneePickerPopover
                anchorEl={makeAnchor()}
                open
                onClose={vi.fn()}
                assigneeAgentId={null}
                onAssign={vi.fn()}
                suggestedRole="po"
            />
        );
        expect(await screen.findByText('Suggested')).toBeInTheDocument();
        await waitFor(() => {
            const names = screen.getAllByRole('menuitemradio').map((el) => el.textContent ?? '');
            expect(names[0]).toContain('PoBot');
            expect(names[1]).toContain('Alex');
            expect(names[2]).toContain('EngBot');
        });
    });
});
