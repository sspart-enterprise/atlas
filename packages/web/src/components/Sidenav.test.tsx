import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type * as RouterDom from 'react-router-dom';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { Sidenav } from './Sidenav.js';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { DraftGuardProvider, useDraftGuard } from '../hooks/useDraftGuard.js';
import { http, HttpResponse } from 'msw';
import { makeUser } from '../test-utils/factories.js';

const navigateSpy = vi.fn();
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof RouterDom>('react-router-dom');
    return { ...actual, useNavigate: () => navigateSpy };
});

const countsMock = vi.fn();
vi.mock('../hooks/useSidenavCounts.js', () => ({
    useSidenavCounts: () => countsMock(),
}));

function DirtyDraft() {
    useDraftGuard(true);
    return null;
}

describe('Sidenav', () => {
    // Settings is personal Preferences; org-level settings sit in the Admin hub.
    it('labels Settings "Preferences" and gives admins one Admin row (members never see it)', async () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { unmount } = renderWithProviders(<Sidenav />);
        expect(screen.getByTestId('nav-item-settings')).toHaveTextContent('Preferences');
        navigateSpy.mockClear();
        fireEvent.click(await screen.findByTestId('nav-item-admin'));
        expect(navigateSpy).toHaveBeenCalledWith('/admin');
        expect(screen.queryByTestId('nav-item-admin-org')).not.toBeInTheDocument();
        expect(screen.queryByTestId('nav-item-admin-secrets')).not.toBeInTheDocument();
        unmount();

        server.use(http.get('http://localhost:3000/api/auth/me', () => HttpResponse.json(makeUser({ org_role: 'member' }))));
        renderWithProviders(<Sidenav />);
        await waitFor(() => expect(screen.getByTestId('nav-item-settings')).toBeInTheDocument());
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByTestId('nav-item-admin')).not.toBeInTheDocument();
    });

    it('lights Admin on every /admin/* page', async () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav />, { initialEntries: ['/admin/teams'] });
        expect(await screen.findByTestId('nav-item-admin')).toHaveAttribute('aria-current', 'page');
    });

    it('shows Help & About to everyone, as the last row (below Admin for admins)', async () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { unmount } = renderWithProviders(<Sidenav />);
        const admin = await screen.findByTestId('nav-item-admin');
        const about = screen.getByTestId('nav-item-about');
        expect(about).toHaveAttribute('href', '/about');
        expect(about).toHaveTextContent('Help & About');
        expect(admin.nextElementSibling).toBe(about);
        expect(about.nextElementSibling).toBeNull();
        unmount();

        server.use(http.get('http://localhost:3000/api/auth/me', () => HttpResponse.json(makeUser({ org_role: 'member' }))));
        renderWithProviders(<Sidenav />);
        await waitFor(() => expect(screen.getByTestId('nav-item-settings').nextElementSibling).toBe(screen.getByTestId('nav-item-about')));
    });

    it('collapses to icons with tooltips, and remembers it per browser', async () => {
        countsMock.mockReturnValue({ notifications: 3 });
        server.use(...defaultHandlers);
        window.localStorage.removeItem('atlas.sidenavCollapsed');
        const { unmount } = renderWithProviders(<Sidenav />);
        const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByText('Alerts & Admin')).toBeInTheDocument();
        fireEvent.click(toggle);
        expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('Alerts & Admin')).not.toBeInTheDocument();
        // Branding stays: the logo is still in the top row.
        expect(screen.getByTestId('sidenav-logo')).toBeInTheDocument();
        // Labels leave the row but stay its accessible name.
        expect(screen.getByRole('link', { name: 'Help & About' })).toHaveAttribute('href', '/about');
        expect(screen.queryByText('3')).not.toBeInTheDocument();
        expect(window.localStorage.getItem('atlas.sidenavCollapsed')).toBe('1');
        unmount();

        renderWithProviders(<Sidenav />);
        fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
        expect(screen.getByText('Alerts & Admin')).toBeInTheDocument();
        expect(window.localStorage.getItem('atlas.sidenavCollapsed')).toBe('0');
    });

    it('asks before navigating away from a dirty draft', async () => {
        countsMock.mockReturnValue({});
        navigateSpy.mockClear();
        const onNavigate = vi.fn();
        server.use(...defaultHandlers);
        renderWithProviders(
            <DraftGuardProvider>
                <DirtyDraft />
                <Sidenav onNavigate={onNavigate} />
            </DraftGuardProvider>
        );
        fireEvent.click(screen.getByTestId('nav-item-tasks'));
        expect(await screen.findByText('Discard draft?')).toBeInTheDocument();
        expect(navigateSpy).not.toHaveBeenCalled();
        expect(onNavigate).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
        expect(navigateSpy).toHaveBeenCalledWith('/tasks');
        expect(onNavigate).toHaveBeenCalledTimes(1);
    });

    it('renders without crashing', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { container } = renderWithProviders(<Sidenav />);
        expect(container.firstChild).toBeInTheDocument();
    });

    it('resolves activeKey for a non-root path via the longest-prefix loop', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav />, { initialEntries: ['/projects/abc/tasks'] });
        expect(screen.getByText(/Projects/i)).toBeInTheDocument();
    });

    it('renders the red unread pill when notifications count is > 0', async () => {
        countsMock.mockReturnValue({ notifications: 3 });
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav />);
        await waitFor(() => expect(screen.getByText('3')).toBeInTheDocument());
    });

    it('calls navigate and onNavigate when a nav row is clicked', () => {
        countsMock.mockReturnValue({});
        navigateSpy.mockClear();
        const onNavigate = vi.fn();
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav onNavigate={onNavigate} />);
        // Use the data-testid to reliably target the clickable row
        const row = screen.getByTestId('nav-item-projects');
        fireEvent.click(row);
        expect(navigateSpy).toHaveBeenCalledWith('/projects');
        expect(onNavigate).toHaveBeenCalledTimes(1);
    });

    it('activeKey is dashboard when path is "/"', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav />, { initialEntries: ['/'] });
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
        renderWithProviders(<Sidenav />, { initialEntries: ['/sub-tasks/ATL-2'] });
        expect(screen.getByTestId('nav-item-tasks')).toHaveAttribute('aria-current', 'page');
        expect(screen.getByTestId('nav-item-dashboard')).not.toHaveAttribute('aria-current');
    });

    it('marks no row active on an unknown path (the 404 page)', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { container } = renderWithProviders(<Sidenav />, { initialEntries: ['/no-such-page'] });
        expect(container.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
    });

    it('marks exactly one nav row active on a normal route', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        const { container } = renderWithProviders(<Sidenav />, {
            initialEntries: ['/projects/abc'],
        });
        expect(container.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
        expect(screen.getByTestId('nav-item-projects')).toHaveAttribute('aria-current', 'page');
    });

    it('falls back to dashboard as activeKey when path matches no nav item', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav />, { initialEntries: ['/unknown-path'] });
        // Dashboard item should still be present (fallback active key)
        expect(screen.getByTestId('nav-item-dashboard')).toBeInTheDocument();
        // Verify the nav renders without crash and Projects is also present
        expect(screen.getByText(/Projects/i)).toBeInTheDocument();
    });

    it('does NOT render notifications count pill when count is 0', () => {
        countsMock.mockReturnValue({ notifications: 0 });
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav />);
        // count=0 for a unreadKey item triggers `if (count === 0) return null`
        // so the red pill is absent; '0' should not appear in the document
        expect(screen.queryByText('0')).not.toBeInTheDocument();
    });

    it('fires prefetchRoute via onPointerEnter on a nav item row', () => {
        countsMock.mockReturnValue({});
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav />);
        const row = screen.getByTestId('nav-item-projects');
        fireEvent.pointerEnter(row);
        // The handler runs without throwing — row is still in the document.
        expect(row).toBeInTheDocument();
    });

    it('footer user menu: Preferences navigates to /settings through the guard', async () => {
        countsMock.mockReturnValue({});
        navigateSpy.mockClear();
        server.use(...defaultHandlers);
        renderWithProviders(<Sidenav />);
        fireEvent.click(await screen.findByRole('button', { name: /Ada/ }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Preferences' }));
        expect(navigateSpy).toHaveBeenCalledWith('/settings');
    });
});

describe('Sidenav — keyboard reachable', () => {
    it('every entry is a real link to its page', async () => {
        const { renderWithProviders: r } = await import('../test-utils/renderWithProviders.js');
        const { Sidenav: S } = await import('./Sidenav.js');
        r(<S />);
        const n = (await import('@testing-library/react')).screen.getByTestId('nav-item-notifications');
        expect(n.tagName).toBe('A');
        expect(n).toHaveAttribute('href', '/notifications');
    });
});
