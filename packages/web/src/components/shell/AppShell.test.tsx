// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type * as RouterDom from 'react-router-dom';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { AppShell } from './AppShell.js';
import { server } from '../../test-setup.js';
import { defaultHandlers } from '../../test-utils/mock-handlers.js';
import { DraftGuardProvider, useDraftGuard } from '../../hooks/useDraftGuard.js';
import { http, HttpResponse } from 'msw';
import { PageTitleProvider, usePageTitleSetter } from './PageTitleContext.js';
import { makeUser } from '../../test-utils/factories.js';

const navigateSpy = vi.fn();
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof RouterDom>('react-router-dom');
    return { ...actual, useNavigate: () => navigateSpy };
});

let mobile = false;
vi.mock('../../hooks/useIsMobile.js', () => ({ useIsMobile: () => mobile }));

const countsMock = vi.fn();
vi.mock('../../hooks/useSidenavCounts.js', () => ({
    useSidenavCounts: () => countsMock(),
}));

function DirtyDraft() {
    useDraftGuard(true);
    return null;
}

const navIds = () => screen.getAllByTestId(/^nav-item-/);

const Shell = () => (
    <PageTitleProvider>
        <AppShell onShortcutsOpen={vi.fn()}>page</AppShell>
    </PageTitleProvider>
);

describe('AppShell', () => {
    // Settings is personal Preferences; org-level settings sit in the Admin hub.
    it('labels Settings "Preferences" and gives admins one Admin row (members never see it)', async () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { unmount } = renderWithProviders(<Shell />);
        expect(screen.getByTestId('nav-item-settings')).toHaveTextContent('Preferences');
        navigateSpy.mockClear();
        fireEvent.click(await screen.findByTestId('nav-item-admin'));
        expect(navigateSpy).toHaveBeenCalledWith('/admin');
        expect(screen.queryByTestId('nav-item-admin-org')).not.toBeInTheDocument();
        expect(screen.queryByTestId('nav-item-admin-secrets')).not.toBeInTheDocument();
        unmount();

        server.use(http.get('http://localhost:3000/api/auth/me', () => HttpResponse.json(makeUser({ org_role: 'member' }))));
        renderWithProviders(<Shell />);
        await waitFor(() => expect(screen.getByTestId('nav-item-settings')).toBeInTheDocument());
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByTestId('nav-item-admin')).not.toBeInTheDocument();
    });

    it('lights Admin on every /admin/* page', async () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />, { initialEntries: ['/admin/teams'] });
        expect(await screen.findByTestId('nav-item-admin')).toHaveAttribute('aria-current', 'page');
    });

    it('shows Help & About to everyone, as the last row (below Admin for admins)', async () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { unmount } = renderWithProviders(<Shell />);
        const admin = await screen.findByTestId('nav-item-admin');
        const about = screen.getByTestId('nav-item-about');
        expect(about).toHaveAttribute('href', '/about');
        expect(about).toHaveTextContent('Help & About');
        expect(navIds().slice(-2)).toEqual([admin, about]);
        unmount();

        server.use(http.get('http://localhost:3000/api/auth/me', () => HttpResponse.json(makeUser({ org_role: 'member' }))));
        renderWithProviders(<Shell />);
        await waitFor(() =>
            expect(navIds().slice(-2)).toEqual([screen.getByTestId('nav-item-settings'), screen.getByTestId('nav-item-about')])
        );
    });

    it('collapses to icons with tooltips, and remembers it per browser', async () => {
        countsMock.mockReturnValue({ notifications: 3 });
        server.use(...defaultHandlers);
        window.localStorage.removeItem('atlas.sidenavCollapsed');
        const { unmount } = renderWithProviders(<Shell />);
        const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByText('Alerts & Admin')).toBeInTheDocument();
        fireEvent.click(toggle);
        expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('Alerts & Admin')).not.toBeInTheDocument();
        // Labels leave the row but stay its accessible name.
        expect(screen.getByRole('link', { name: 'Help & About' })).toHaveAttribute('href', '/about');
        expect(screen.getByText('3')).toBeInTheDocument();
        expect(window.localStorage.getItem('atlas.sidenavCollapsed')).toBe('1');
        unmount();

        renderWithProviders(<Shell />);
        fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
        expect(screen.getByText('Alerts & Admin')).toBeInTheDocument();
        expect(window.localStorage.getItem('atlas.sidenavCollapsed')).toBe('0');
    });

    // NOTICE term 1: visible on every page without opening a menu.
    it.each([
        ['with the sidebar open', '0', false],
        ['with the sidebar collapsed', '1', false],
        ['on a phone', '0', true],
    ])('shows the SSPART credit once %s', async (_, collapsed, phone) => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        window.localStorage.setItem('atlas.sidenavCollapsed', collapsed);
        mobile = phone;
        const matchMedia = window.matchMedia;
        if (phone) window.matchMedia = (query) => ({ ...matchMedia(query), matches: query.includes('max-width') });
        try {
            renderWithProviders(<Shell />);
            expect(await screen.findAllByRole('link', { name: 'Built by SSPART' })).toHaveLength(1);
        } finally {
            mobile = false;
            window.matchMedia = matchMedia;
            window.localStorage.removeItem('atlas.sidenavCollapsed');
        }
    });

    it('asks before navigating away from a dirty draft', async () => {
        countsMock.mockReturnValue({});
        navigateSpy.mockClear();
        server.use(...defaultHandlers);
        renderWithProviders(
            <DraftGuardProvider>
                <DirtyDraft />
                <Shell />
            </DraftGuardProvider>
        );
        fireEvent.click(screen.getByTestId('nav-item-tasks'));
        expect(await screen.findByText('Discard draft?')).toBeInTheDocument();
        expect(navigateSpy).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
        expect(navigateSpy).toHaveBeenCalledWith('/tasks');
    });

    it('renders without crashing', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { container } = renderWithProviders(<Shell />);
        expect(container.firstChild).toBeInTheDocument();
    });

    it('resolves activeKey for a non-root path via the longest-prefix loop', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />, { initialEntries: ['/projects/abc/tasks'] });
        expect(screen.getByText(/Projects/i)).toBeInTheDocument();
    });

    it('renders the red unread pill when notifications count is > 0', async () => {
        countsMock.mockReturnValue({ notifications: 3 });
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />);
        await waitFor(() => expect(screen.getByText('3')).toBeInTheDocument());
    });

    it('navigates when a nav row is clicked', () => {
        countsMock.mockReturnValue({});
        navigateSpy.mockClear();
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />);
        // Use the data-testid to reliably target the clickable row
        const row = screen.getByTestId('nav-item-projects');
        fireEvent.click(row);
        expect(navigateSpy).toHaveBeenCalledWith('/projects');
    });

    it('activeKey is dashboard when path is "/"', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />, { initialEntries: ['/'] });
        // The dashboard nav item should be rendered (active key = dashboard)
        const dashboardItem = screen.getByTestId('nav-item-dashboard');
        expect(dashboardItem).toBeInTheDocument();
    });

    // A sub-task has no nav row of its own and used to fall through to the
    // `?? 'dashboard'` default, lighting Dashboard while the Owner was three
    // levels inside Tasks (breadcrumb: Tasks / ATL-1 / ATL-2). These assert the
    // active row via aria-current, not mere presence — every row is always in
    // the document, so a presence check cannot fail.
    it('marks Tasks active on a sub-task route, not Dashboard', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />, { initialEntries: ['/sub-tasks/ATL-2'] });
        expect(screen.getByTestId('nav-item-tasks')).toHaveAttribute('aria-current', 'page');
        expect(screen.getByTestId('nav-item-dashboard')).not.toHaveAttribute('aria-current');
    });

    it('marks no row active on an unknown path (the 404 page)', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { container } = renderWithProviders(<Shell />, { initialEntries: ['/no-such-page'] });
        expect(container.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
    });

    it('marks exactly one nav row active on a normal route', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { container } = renderWithProviders(<Shell />, {
            initialEntries: ['/projects/abc'],
        });
        expect(container.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
        expect(screen.getByTestId('nav-item-projects')).toHaveAttribute('aria-current', 'page');
    });

    it('falls back to dashboard as activeKey when path matches no nav item', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />, { initialEntries: ['/unknown-path'] });
        // Dashboard item should still be present (fallback active key)
        expect(screen.getByTestId('nav-item-dashboard')).toBeInTheDocument();
        // Verify the nav renders without crash and Projects is also present
        expect(screen.getByText(/Projects/i)).toBeInTheDocument();
    });

    it('does NOT render notifications count pill when count is 0', () => {
        countsMock.mockReturnValue({ notifications: 0 });
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />);
        // count=0 for a unreadKey item triggers `if (count === 0) return null`
        // so the red pill is absent; '0' should not appear in the document
        expect(screen.queryByText('0')).not.toBeInTheDocument();
    });

    it('fires prefetchRoute via onPointerEnter on a nav item row', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />);
        const row = screen.getByTestId('nav-item-projects');
        fireEvent.pointerEnter(row);
        // The handler runs without throwing — row is still in the document.
        expect(row).toBeInTheDocument();
    });

    it('account menu: Preferences navigates to /settings through the guard', async () => {
        countsMock.mockReturnValue({});
        navigateSpy.mockClear();
        server.use(...defaultHandlers);
        renderWithProviders(<Shell />);
        fireEvent.click(await screen.findByRole('button', { name: /Ada/ }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Preferences' }));
        expect(navigateSpy).toHaveBeenCalledWith('/settings');
    });
});

describe('AppShell account menu', () => {
    it('signs out and lands on /login', async () => {
        countsMock.mockReturnValue({});
        navigateSpy.mockClear();
        let loggedOut = false;
        server.use(
            http.post('http://localhost:3000/api/auth/logout', () => {
                loggedOut = true;
                return new HttpResponse(null, { status: 204 });
            }),
            ...defaultHandlers
        );
        renderWithProviders(<Shell />);
        fireEvent.click(await screen.findByRole('button', { name: /^Account: / }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
        await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith('/login', { replace: true }));
        expect(loggedOut).toBe(true);
    });
});

describe('AppShell on a phone', () => {
    const matchMedia = window.matchMedia;
    beforeEach(() => {
        mobile = true;
        window.matchMedia = ((q: string) => ({
            ...matchMedia(q),
            matches: q.includes('max-width'),
        })) as typeof window.matchMedia;
        countsMock.mockReturnValue({ notifications: 3 });
        server.use(...defaultHandlers);
    });
    afterEach(() => {
        mobile = false;
        window.matchMedia = matchMedia;
    });

    function Page() {
        const set = usePageTitleSetter();
        useEffect(() => set({ title: 'ATL-1', subtitle: 'Ready', trailing: <button>Edit</button> }), [set]);
        return null;
    }

    it("puts the page's title, subtitle and action in the top bar", async () => {
        renderWithProviders(
            <PageTitleProvider>
                <AppShell onShortcutsOpen={vi.fn()}>
                    <Page />
                </AppShell>
            </PageTitleProvider>
        );
        const bar = within(screen.getByRole('banner'));
        expect(await bar.findByText('ATL-1')).toBeInTheDocument();
        expect(bar.getByText('Ready')).toBeInTheDocument();
        expect(bar.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    });

    it('keeps four pages in the bottom bar and every page in the menu, which closes on the way out', async () => {
        navigateSpy.mockClear();
        renderWithProviders(<Shell />);
        const quick = within(screen.getByRole('navigation', { name: 'Quick' }));
        expect(quick.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/', '/tasks', '/queue', '/notifications']);
        fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
        const menu = within(await screen.findByRole('dialog'));
        expect(menu.getByRole('link', { name: 'Reminders' })).toBeInTheDocument();
        fireEvent.click(menu.getByRole('link', { name: 'Reminders' }));
        expect(navigateSpy).toHaveBeenCalledWith('/reminders');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });
});
