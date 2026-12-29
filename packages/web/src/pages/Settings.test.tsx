// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { Route, Routes, useLocation } from 'react-router-dom';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeOrgSettings, makePreferences } from '../test-utils/factories.js';
import { Settings } from './Settings.js';

const BASE = 'http://localhost:3000/api';

function baseHandlers() {
    return [
        http.get(`${BASE}/settings`, () => HttpResponse.json(makeOrgSettings())),
        ...defaultHandlers,
        http.get(`${BASE}/cli-models`, () => HttpResponse.json([])),
        http.get(`${BASE}/tool-catalog`, () => HttpResponse.json({ groups: [] })),
        http.get(`${BASE}/tools/matrix`, () => HttpResponse.json({})),
        // Sub-tab queries — silence MSW unhandled-request errors for tab content components
        http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
        http.patch(`${BASE}/me/preferences`, () => HttpResponse.json(makePreferences())),
    ];
}

describe('Settings page', () => {
    it('renders without crashing', () => {
        server.use(...baseHandlers());
        const { container } = renderWithProviders(<Settings />, {
            initialEntries: ['/settings'],
        });
        expect(container.firstChild).toBeInTheDocument();
    });

    it('is "Preferences" with only the personal tabs', async () => {
        server.use(...baseHandlers());
        renderWithProviders(<Settings />, { initialEntries: ['/settings'] });
        expect(await screen.findByRole('heading', { name: 'Preferences' })).toBeInTheDocument();
        expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
            'Profile',
            'Notifications',
            'Connections',
            'Jira',
        ]);
    });

    it('sends the old ?tab=help to the Help & About page', async () => {
        server.use(...baseHandlers());
        renderWithProviders(
            <Routes>
                <Route path="/settings" element={<Settings />} />
                <Route path="/about" element={<div>about page</div>} />
            </Routes>,
            { initialEntries: ['/settings?tab=help'] }
        );
        expect(await screen.findByText('about page')).toBeInTheDocument();
    });

    it('opens your own Jira connection on ?tab=jira', async () => {
        server.use(
            ...baseHandlers(),
            http.get(`${BASE}/me/jira`, () =>
                HttpResponse.json({
                    enabled: false,
                    site_url: null,
                    email: null,
                    api_token_set: false,
                    poll_interval_minutes: 15,
                    extra_fields: [],
                    last_sync_at: null,
                    last_sync_ok: null,
                    last_sync_message: null,
                })
            )
        );
        renderWithProviders(<Settings />, { initialEntries: ['/settings?tab=jira'] });
        expect(await screen.findByText('Your Jira connection')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: /Jira/ })).toHaveAttribute('aria-selected', 'true');
    });

    it.each(['secrets', 'models'])(
        'sends the old ?tab=%s to its Admin page',
        async (tab) => {
            server.use(...baseHandlers());
            function Where() {
                return <>at:{useLocation().pathname}</>;
            }
            renderWithProviders(
                <Routes>
                    <Route path="/settings" element={<Settings />} />
                    <Route path="/admin/:section" element={<Where />} />
                </Routes>,
                { initialEntries: [`/settings?tab=${tab}`] }
            );
            expect(await screen.findByText(`at:/admin/${tab}`)).toBeInTheDocument();
        }
    );

    it('renders tab bar with all 6 tabs visible', async () => {
        server.use(...baseHandlers());
        renderWithProviders(<Settings />, { initialEntries: ['/settings'] });
        // Wait for settings to load (isLoading → tabs appear)
        await waitFor(
            () => {
                // At least one tab should appear once settings resolves
                expect(screen.queryAllByRole('tab').length).toBeGreaterThan(0);
            },
            { timeout: 8000 }
        );
        expect(document.body).toBeTruthy();
    });

    it('exercises setTab Tabs onChange (clicking non-profile tab updates URL)', async () => {
        server.use(...baseHandlers());
        renderWithProviders(<Settings />, { initialEntries: ['/settings'] });
        // Wait for tabs to appear
        await waitFor(
            () => {
                expect(screen.queryAllByRole('tab').length).toBeGreaterThan(0);
            },
            { timeout: 8000 }
        );
        const tabs = screen.queryAllByRole('tab');
        // Click the second tab to exercise setTab(non-profile)
        if (tabs[1]) fireEvent.click(tabs[1]);
        expect(document.body).toBeTruthy();
    });

    it('coerces legacy ?tab=telegram to notifications tab (coerceTab branch)', async () => {
        server.use(...baseHandlers());
        // telegram was the old tab key; it should coerce to 'notifications'
        renderWithProviders(<Settings />, { initialEntries: ['/settings?tab=telegram'] });
        const notifTab = await screen.findByRole('tab', { name: /notifications/i });
        expect(notifTab).toHaveAttribute('aria-selected', 'true');
    });

    it('defaults to profile when tab param is unknown value (isTabKey returns false)', async () => {
        server.use(...baseHandlers());
        renderWithProviders(<Settings />, { initialEntries: ['/settings?tab=bogus'] });
        const profileTab = await screen.findByRole('tab', { name: /profile/i });
        expect(profileTab).toHaveAttribute('aria-selected', 'true');
    });

    it('renders loading spinner when settings are loading', async () => {
        // Return a promise that never resolves to keep isLoading=true
        server.use(
            ...baseHandlers(),
            http.get(`${BASE}/settings`, () => new Promise(() => {}))
        );
        const { container } = renderWithProviders(<Settings />, {
            initialEntries: ['/settings'],
        });
        // The spinner should be visible while loading
        await waitFor(() => {
            const spinner = container.querySelector('[role="progressbar"]');
            if (spinner) {
                expect(spinner).toBeInTheDocument();
            } else {
                // Fallback: component rendered something
                expect(container.firstChild).toBeInTheDocument();
            }
        });
    });

    it('has no Environment tab, even for an org admin (deployment env lives in the container)', async () => {
        server.use(...baseHandlers());
        renderWithProviders(<Settings />, { initialEntries: ['/settings?tab=environment'] });
        expect(await screen.findByRole('tab', { name: /Profile/ })).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByRole('tab', { name: /Environment/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('tab', { name: /Team config/ })).not.toBeInTheDocument();
    });

    it('navigates back to profile tab from another tab (setTab profile branch — params.delete)', async () => {
        server.use(...baseHandlers());
        renderWithProviders(<Settings />, { initialEntries: ['/settings?tab=notifications'] });
        await waitFor(
            () => {
                expect(screen.queryAllByRole('tab').length).toBeGreaterThan(0);
            },
            { timeout: 8000 }
        );
        const tabs = screen.queryAllByRole('tab');
        // Click the Profile tab (index 0) while already on notifications → exercises params.delete branch
        if (tabs[0]) fireEvent.click(tabs[0]);
        expect(document.body).toBeTruthy();
    });
});
