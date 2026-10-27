import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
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

    it('renders the shell for a signed-in user', async () => {
        server.use(
            http.get(`${BASE}/setup/status`, () => HttpResponse.json({ needs_setup: false })),
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser()))
        );
        renderGate();
        await waitFor(() => expect(screen.getByText('the shell')).toBeVisible());
    });
});
