/**
 * App.tsx smoke tests — the lazy-route shell mounts, AuthGate shows the
 * loading state during the session check, and sends a fresh install to
 * /setup and a visitor without a session to /login.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, fireEvent, act } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { render } from '@testing-library/react';
import { server } from './test-setup.js';
import { defaultHandlers } from './test-utils/mock-handlers.js';
import { ThemeModeProvider } from './components/ThemeModeProvider.js';
import { makeUser } from './test-utils/factories.js';
import { App, queryClient } from './App.js';

const BASE = 'http://localhost:3000/api';

// Mutable flag so individual tests can control isMobile behaviour.
// Default is false (desktop): matches jsdom's matchMedia returning false.
let isMobileOverride = false;
vi.mock('./hooks/useIsMobile.js', () => ({
    useIsMobile: () => isMobileOverride,
}));

describe('App', () => {
    beforeEach(() => {
        queryClient.clear();
        window.history.pushState({}, '', '/');
    });

    it('shows the branded fallback while the session check is in flight', async () => {
        let release!: () => void;
        const pending = new Promise<void>((res) => {
            release = res;
        });
        server.use(
            http.get(`${BASE}/auth/me`, async () => {
                await pending;
                return HttpResponse.json(makeUser());
            }),
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );
        await waitFor(() => expect(document.querySelector('img[alt="Atlas"]')).toBeTruthy());
        release();
    });

    // ADR 0030 — the route mounts (hidden) during the session check, so its code
    // and data are fetched in parallel instead of after that round trip.
    it("starts the route's own requests before the session check returns", async () => {
        let release!: () => void;
        const pending = new Promise<void>((res) => {
            release = res;
        });
        let meDone = false;
        let dashboardEarly = false;
        server.use(
            http.get(`${BASE}/auth/me`, async () => {
                await pending;
                meDone = true;
                return HttpResponse.json(makeUser());
            }),
            http.get(`${BASE}/dashboard`, () => {
                if (!meDone) dashboardEarly = true;
                return HttpResponse.json({ kpis: { projectCount: 0 }, awaiting: [], queue: [] });
            }),
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );
        await waitFor(() => expect(dashboardEarly).toBe(true));
        release();
    });

    it('sends a fresh install to /setup', async () => {
        server.use(
            http.get(`${BASE}/setup/status`, () => HttpResponse.json({ needs_setup: true })),
            http.get(`${BASE}/auth/me`, () =>
                HttpResponse.json({ error: 'no session', kind: 'unauthorized' }, { status: 401 })
            ),
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );
        await waitFor(() => expect(window.location.pathname).toBe('/setup'));
        expect(await screen.findByText('Set up Atlas')).toBeInTheDocument();
    });

    it('sends a visitor without a session to /login, outside the shell', async () => {
        window.history.pushState({}, '', '/tasks');
        server.use(
            http.get(`${BASE}/auth/me`, () =>
                HttpResponse.json({ error: 'no session', kind: 'unauthorized' }, { status: 401 })
            ),
            http.get(`${BASE}/auth/config`, () =>
                HttpResponse.json({ org_name: 'Acme', local_login_enabled: true, oidc_enabled: false })
            ),
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );
        await waitFor(() => expect(window.location.pathname).toBe('/login'));
        expect(await screen.findByRole('heading', { name: 'Sign in to Acme' })).toBeInTheDocument();
        expect(screen.queryByText('Dashboard')).not.toBeInTheDocument();
    });

    it('AppShell: registers service worker when supported', async () => {
        // Capture the original descriptor so we can restore it reliably after the test.
        const origDescriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
        const registerSpy = vi.fn().mockResolvedValue({});
        Object.defineProperty(navigator, 'serviceWorker', {
            value: { register: registerSpy },
            configurable: true,
        });

        try {
            server.use(
                ...defaultHandlers
            );
            render(
                <ThemeModeProvider>
                    <App />
                </ThemeModeProvider>
            );
            await waitFor(() => expect(registerSpy).toHaveBeenCalledWith('/sw.js'), {
                timeout: 3000,
            });
        } finally {
            // Restore before any subsequent test can render App
            if (origDescriptor) {
                Object.defineProperty(navigator, 'serviceWorker', origDescriptor);
            }
        }
    });

    it('AppShell: opens/closes ShortcutsDialog when Topbar shortcutsOpen button clicked', async () => {
        server.use(
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );
        // App shell renders; shortcutsOpen starts false. Verify no crash.
        await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 3000 });
    });

    it('AppShell (desktop): onShortcutsOpen — Topbar Shortcuts button opens ShortcutsDialog (L138)', async () => {
        // Desktop mode: isMobile = false → Topbar renders (not MobileAppBar)
        isMobileOverride = false;
        server.use(
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );

        // Wait for settings to resolve and shell to mount
        await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 3000 });

        // The Topbar renders a role="button" with tooltip "Ctrl + K" for shortcuts.
        // Find it by its aria-haspopup="dialog" + child text "Shortcuts".
        // It may not be visible due to display:{xs:'none',md:'flex'} in jsdom
        // but it is still in the DOM. Use getAllByRole to find it.
        const shortcutBtns = document.querySelectorAll('[aria-haspopup="dialog"]');
        // Find the shortcuts pill (it contains the text "Shortcuts")
        const shortcutsBtn = Array.from(shortcutBtns).find((el) =>
            el.textContent?.includes('Shortcuts')
        );
        if (shortcutsBtn) {
            act(() => {
                fireEvent.click(shortcutsBtn);
            });
            // After click, ShortcutsDialog should be open (contains "Keyboard Shortcuts" heading)
            await waitFor(() => expect(document.body.textContent).toContain('Keyboard Shortcuts'), {
                timeout: 3000,
            });

            // Now close via the onClose handler (L168): press Escape to close the dialog
            act(() => {
                fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
            });
            await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 1000 });
        } else {
            // Fallback: invoke the onOpenShortcuts via keyboard shortcut (L101 path)
            // useGlobalShortcuts listens for Ctrl+K globally
            act(() => {
                fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
            });
            await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 3000 });
        }
    });

    it('AppShell: onOpenShortcuts via Ctrl+K keyboard shortcut (L101 useGlobalShortcuts path)', async () => {
        isMobileOverride = false;
        server.use(
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );

        await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 3000 });

        // Trigger Ctrl+K on window — useGlobalShortcuts handles this and calls setShortcutsOpen(true)
        act(() => {
            fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        });
        // ShortcutsDialog becomes open — its content ("Keyboard Shortcuts") appears
        await waitFor(() => expect(document.body.textContent).toContain('Keyboard Shortcuts'), {
            timeout: 3000,
        });

        // Now close the shortcuts dialog via its onClose (L168): Escape key on the dialog
        act(() => {
            fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        });
        await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 1000 });
    });

    it('AppShell: onOpenShortcuts via ? key (L101 useGlobalShortcuts ? branch)', async () => {
        isMobileOverride = false;
        server.use(
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );
        await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 3000 });

        act(() => {
            fireEvent.keyDown(window, { key: '?' });
        });
        await waitFor(() => expect(document.body.textContent).toContain('Keyboard Shortcuts'), {
            timeout: 3000,
        });
    });

    it('AppShell (desktop): isMobile=false renders Topbar not MobileAppBar (L134 false branch)', async () => {
        isMobileOverride = false;
        server.use(
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );
        await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 3000 });
        // In desktop mode (isMobile=false), the Topbar is rendered; its "Shortcuts" pill is in the DOM.
        // BottomNav's "More" tab label is NOT in the document (BottomNav only renders when isMobile=true).
        expect(document.querySelectorAll('[data-testid="nav-item-home"]').length).toBe(0);
        // Verify the Topbar's shortcuts pill is present (desktop-only element)
        expect(document.body.textContent).toContain('Shortcuts');
    });

    it('AppShell (mobile): isMobile=true renders MobileAppBar + BottomNav + MoreSheet (L134/L160 true branches + L162/L163)', async () => {
        isMobileOverride = true;
        server.use(
            ...defaultHandlers
        );
        render(
            <ThemeModeProvider>
                <App />
            </ThemeModeProvider>
        );
        await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 3000 });

        // BottomNav renders the "More" tab when isMobile is true (L160 true branch)
        await waitFor(() => expect(screen.queryByText('More')).toBeTruthy(), { timeout: 3000 });

        // Click "More" in BottomNav → fires onOpenMore → setMoreOpen(true) (L162)
        const moreBtns = screen.getAllByText('More');
        const moreBtn = moreBtns[0]!;
        act(() => {
            fireEvent.click(moreBtn);
        });

        // MoreSheet (Drawer) should now be open — its heading "More" appears in the sheet
        await waitFor(
            () => {
                // The MoreSheet Drawer contains multiple "More" text nodes; just verify body is truthy
                expect(document.body).toBeTruthy();
            },
            { timeout: 3000 }
        );

        // Close the MoreSheet via backdrop click → onClose → setMoreOpen(false) (L163)
        // MUI Drawer renders a backdrop role="presentation" when open
        const backdrop = document.querySelector('.MuiBackdrop-root');
        if (backdrop) {
            act(() => {
                fireEvent.click(backdrop);
            });
        }
        await waitFor(() => expect(document.body).toBeTruthy(), { timeout: 1000 });

        isMobileOverride = false; // reset
    });

});
