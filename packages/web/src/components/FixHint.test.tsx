// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { FixHint } from './FixHint.js';

const BASE = 'http://localhost:3000/api';

const HINT = {
    kind: 'cli_not_logged_in' as const,
    message: 'Claude Code is not logged in on alice-laptop',
    fix: 'Log in on that machine.',
    command: 'claude /login',
    link: { label: 'Open runner', href: '/runners/r1' },
};

let meServed = 0;
function render(hint: Parameters<typeof FixHint>[0]['hint'], role: 'admin' | 'member' = 'admin') {
    meServed = 0;
    server.use(
        http.get(`${BASE}/auth/me`, () => {
            meServed++;
            return HttpResponse.json(makeUser({ org_role: role }));
        })
    );
    return renderWithProviders(<FixHint hint={hint} />);
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('FixHint (W11 Task 12)', () => {
    it('renders nothing for a null hint', () => {
        const { container } = render(null);
        expect(container).toBeEmptyDOMElement();
    });

    it('renders the message, Fix: line, link and command', () => {
        render(HINT);
        expect(screen.getByText(HINT.message)).toBeInTheDocument();
        expect(screen.getByTestId('fix-hint')).toHaveTextContent('Fix: Log in on that machine. Open runner');
        expect(screen.getByRole('link', { name: 'Open runner' })).toHaveAttribute('href', '/runners/r1');
        expect(screen.getByText('claude /login')).toBeInTheDocument();
    });

    it('Copy command writes the command and the label flips to Copied, then back', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        vi.useFakeTimers({ shouldAdvanceTime: true });
        render(HINT);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
        });
        expect(writeText).toHaveBeenCalledWith('claude /login');
        expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
        await act(async () => {
            vi.advanceTimersByTime(1600);
        });
        expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    });

    it('a clipboard failure leaves the label alone', async () => {
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: vi.fn().mockRejectedValue(new Error('insecure')) },
            configurable: true,
        });
        render(HINT);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
        });
        expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    });

    it('F17: an /admin link shows for an org admin and is hidden for a member', async () => {
        const hint = { ...HINT, command: null, link: { label: 'Budgets', href: '/admin/budgets' } };
        const { unmount } = render(hint, 'admin');
        expect(await screen.findByRole('link', { name: 'Budgets' })).toBeInTheDocument();
        unmount();
        render(hint, 'member');
        expect(screen.getByText(HINT.message)).toBeInTheDocument();
        // Let the member's /auth/me answer land before asserting the link stays hidden.
        await waitFor(() => expect(meServed).toBeGreaterThan(0));
        await act(() => new Promise((r) => setTimeout(r, 50)));
        expect(screen.queryByRole('link', { name: 'Budgets' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull();
    });
});
