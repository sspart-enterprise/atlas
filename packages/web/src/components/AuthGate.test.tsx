// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AuthGate } from './AuthGate.js';

const BASE = 'http://localhost:3000/api';

function renderGate() {
    return renderWithProviders(
        <Routes>
            <Route path="/setup" element={<div>setup page</div>} />
            <Route path="/login" element={<div>login page</div>} />
            <Route
                path="/"
                element={
                    <AuthGate>
                        <div>the shell</div>
                    </AuthGate>
                }
            />
        </Routes>,
        { initialEntries: ['/'] }
    );
}

describe('AuthGate', () => {
    it('sends a fresh install to /setup', async () => {
        server.use(
            http.get(`${BASE}/setup/status`, () => HttpResponse.json({ needs_setup: true })),
            http.get(`${BASE}/auth/me`, () =>
                HttpResponse.json({ error: 'no session', kind: 'unauthorized' }, { status: 401 })
            )
        );
        renderGate();
        expect(await screen.findByText('setup page')).toBeInTheDocument();
    });

    it('sends a visitor without a session to /login', async () => {
        server.use(
            http.get(`${BASE}/setup/status`, () => HttpResponse.json({ needs_setup: false })),
            http.get(`${BASE}/auth/me`, () =>
                HttpResponse.json({ error: 'no session', kind: 'unauthorized' }, { status: 401 })
            )
        );
        renderGate();
        expect(await screen.findByText('login page')).toBeInTheDocument();
    });

    it('holds someone whose password an admin set on "Set a new password" until they change it', async () => {
        let mustChange = true;
        const sent: unknown[] = [];
        server.use(
            http.get(`${BASE}/setup/status`, () => HttpResponse.json({ needs_setup: false })),
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ must_change_password: mustChange }))),
            http.post(`${BASE}/auth/password`, async ({ request }) => {
                sent.push(await request.json());
                mustChange = false;
                return new HttpResponse(null, { status: 204 });
            })
        );
        renderGate();
        expect(await screen.findByRole('heading', { name: 'Set a new password' })).toBeInTheDocument();
        expect(screen.queryByText('the shell')).not.toBeInTheDocument();
        // NOTICE term 1: the pages outside the shell carry the credit and the legal notice too.
        expect(await screen.findByRole('link', { name: 'Atlas, by SSPART' })).toHaveAttribute('href', 'https://sspart-enterprise.com');
        expect(screen.getByText(/© 2026 Sspart Enterprise Private Limited/)).toBeInTheDocument();

        // The form loads on demand.
        const save = await screen.findByRole('button', { name: 'Change password' });
        await userEvent.type(screen.getByLabelText('Current password'), 'admin-typed-pass-1');
        await userEvent.type(screen.getByLabelText('New password'), 'my-own-pass-123');
        await userEvent.type(screen.getByLabelText('Confirm new password'), 'my-own-pass-12');
        expect(screen.getByText('The passwords do not match.')).toBeInTheDocument();
        expect(save).toBeDisabled();
        await userEvent.type(screen.getByLabelText('Confirm new password'), '3');
        await userEvent.click(save);

        await waitFor(() => expect(screen.getByText('the shell')).toBeVisible());
        expect(sent).toEqual([{ current_password: 'admin-typed-pass-1', new_password: 'my-own-pass-123' }]);
    });

    it('renders the shell for a signed-in user', async () => {
        server.use(
            http.get(`${BASE}/setup/status`, () => HttpResponse.json({ needs_setup: false })),
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser()))
        );
        renderGate();
        await waitFor(() => expect(screen.getByText('the shell')).toBeVisible());
    });
});
