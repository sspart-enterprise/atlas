// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import type { IAuthConfig } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { Login } from './Login.js';

const BASE = 'http://localhost:3000/api';

function renderLogin(config: Partial<IAuthConfig> = {}, entry = '/login', needsSetup = false) {
    server.use(
        http.get(`${BASE}/setup/status`, () => HttpResponse.json({ needs_setup: needsSetup })),
        http.get(`${BASE}/auth/config`, () =>
            HttpResponse.json({
                org_name: 'Acme',
                local_login_enabled: true,
                oidc_enabled: false,
                ...config,
            })
        )
    );
    return renderWithProviders(
        <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/" element={<div>home</div>} />
            <Route path="/setup" element={<div>setup page</div>} />
        </Routes>,
        { initialEntries: [entry] }
    );
}

describe('Login', () => {
    it('shows the org name and only the password form when SSO is off', async () => {
        renderLogin();
        expect(await screen.findByRole('heading', { name: /Acme/ })).toBeInTheDocument();
        expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Sign in with SSO' })).toBeNull();
    });

    it('shows the SSO button when oidc is enabled', async () => {
        renderLogin({ oidc_enabled: true, local_login_enabled: false });
        const sso = await screen.findByRole('link', { name: 'Sign in with SSO' });
        expect(sso).toHaveAttribute('href', '/api/auth/oidc/start');
        expect(screen.queryByLabelText(/email/i)).toBeNull();
    });

    it('points the SSO button at the SAML start when SAML is the active protocol', async () => {
        renderLogin({ oidc_enabled: false, saml_enabled: true, local_login_enabled: false });
        const sso = await screen.findByRole('link', { name: 'Sign in with SSO' });
        expect(sso).toHaveAttribute('href', '/api/auth/saml/start');
        expect(screen.queryByLabelText(/email/i)).toBeNull();
    });

    it('an unknown error code shows no alert', async () => {
        renderLogin({}, '/login?error=whatever');
        expect(await screen.findByRole('heading', { name: /Acme/ })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('offers SSO first and the password form second, divided by "or", when both are on', async () => {
        renderLogin({ oidc_enabled: true, local_login_enabled: true });
        expect(await screen.findByRole('link', { name: 'Sign in with SSO' })).toBeInTheDocument();
        expect(screen.getByText('or')).toBeInTheDocument();
        expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
        // SSO is the primary action; the password button steps back to outlined.
        expect(screen.getByRole('button', { name: /sign in/i })).toHaveClass('MuiButton-outlined');
    });

    // W11 Task 12 (756de288): login errors carry the fix-it copy; W7 Task 6 added sso_failed.
    const SSO_FIX =
        'Single sign-on failed. Try again. If it keeps failing, your Atlas admin can sign in with the break-glass account and check Admin → SSO; the server log line starting [oidc] or [saml] has the reason.';
    it.each([
        [
            'domain_not_allowed',
            "Your email domain isn't allowed to sign in to this Atlas. Ask your Atlas admin to add it under Admin → SSO → Allowed domains.",
        ],
        ['deactivated', 'Your account is deactivated. Contact your Atlas admin.'],
        ['oidc_failed', SSO_FIX],
        ['sso_failed', SSO_FIX],
    ])('renders the %s error copy', async (code, copy) => {
        renderLogin({}, `/login?error=${code}`);
        expect(await screen.findByText(copy)).toBeInTheDocument();
    });

    it('submits credentials and goes home', async () => {
        let body: unknown = null;
        server.use(
            http.post(`${BASE}/auth/login`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeUser());
            })
        );
        renderLogin();
        const user = userEvent.setup();
        await user.type(await screen.findByLabelText(/email/i), 'ada@example.com');
        await user.type(screen.getByLabelText(/password/i), 'correct horse');
        await user.click(screen.getByRole('button', { name: 'Sign in' }));
        expect(await screen.findByText('home')).toBeInTheDocument();
        expect(body).toEqual({ email: 'ada@example.com', password: 'correct horse' });
    });

    it('shows the invalid-credentials copy on a 401', async () => {
        server.use(
            http.post(`${BASE}/auth/login`, () =>
                HttpResponse.json(
                    { error: 'Invalid email or password', kind: 'unauthorized' },
                    { status: 401 }
                )
            )
        );
        renderLogin();
        const user = userEvent.setup();
        await user.type(await screen.findByLabelText(/email/i), 'ada@example.com');
        await user.type(screen.getByLabelText(/password/i), 'wrong');
        await user.click(screen.getByRole('button', { name: 'Sign in' }));
        expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
    });

    it('sends a fresh install to /setup', async () => {
        renderLogin({}, '/login', true);
        await waitFor(() => expect(screen.getByText('setup page')).toBeInTheDocument());
    });
});
