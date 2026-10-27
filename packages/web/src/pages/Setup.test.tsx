import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { Setup } from './Setup.js';

const BASE = 'http://localhost:3000/api';
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

function renderSetup() {
    return renderWithProviders(
        <Routes>
            <Route path="/setup" element={<Setup />} />
            <Route path="/" element={<div>home</div>} />
            <Route path="/login" element={<div>login page</div>} />
        </Routes>,
        { initialEntries: ['/setup'] }
    );
}

async function throughAdmin(user: UserEvent, password = 'a-long-password') {
    await user.type(screen.getByLabelText(/setup token/i), 'tok-123');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/your name/i), 'Ada');
    await user.type(screen.getByLabelText(/password/i), password);
}

describe('Setup', () => {
    it('will not take an 11-character password', async () => {
        renderSetup();
        const user = userEvent.setup();
        await throughAdmin(user, '12345678901');
        expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
        await user.type(screen.getByLabelText(/password/i), '2');
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    });

    it('shows the license stub with only Continue', async () => {
        renderSetup();
        const user = userEvent.setup();
        await throughAdmin(user);
        await user.click(screen.getByRole('button', { name: 'Next' }));
        expect(
            screen.getByText('Licensing is coming in the next release. Continue to finish setup.')
        ).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    });

    it('posts the SetupSchema shape without SSO when skipped, then goes home', async () => {
        let body: unknown = null;
        server.use(
            http.post(`${BASE}/setup`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeUser(), { status: 201 });
            })
        );
        renderSetup();
        const user = userEvent.setup();
        await throughAdmin(user);
        await user.click(screen.getByRole('button', { name: 'Next' }));
        await user.click(screen.getByRole('button', { name: 'Continue' }));
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await user.type(screen.getByLabelText(/organisation name/i), 'Acme');
        await user.click(screen.getByRole('button', { name: 'Finish setup' }));
        expect(await screen.findByText('home')).toBeInTheDocument();
        expect(body).toEqual({
            setup_token: 'tok-123',
            admin: { email: 'ada@example.com', display_name: 'Ada', password: 'a-long-password' },
            org_name: 'Acme',
            scheduling_timezone: ZONE,
        });
    });

    it('sends SSO with allowed domains split into a list', async () => {
        const captured: { oidc?: unknown } = {};
        server.use(
            http.post(`${BASE}/setup`, async ({ request }) => {
                Object.assign(captured, await request.json());
                return HttpResponse.json(makeUser(), { status: 201 });
            })
        );
        renderSetup();
        const user = userEvent.setup();
        await throughAdmin(user);
        await user.click(screen.getByRole('button', { name: 'Next' }));
        await user.click(screen.getByRole('button', { name: 'Continue' }));
        await user.type(screen.getByLabelText(/issuer/i), 'https://idp.example.com');
        await user.type(screen.getByLabelText(/client id/i), 'cid');
        await user.type(screen.getByLabelText(/client secret/i), 'shh');
        await user.type(screen.getByLabelText(/allowed domains/i), 'acme.com, acme.io');
        await user.type(screen.getByLabelText(/admin group/i), 'atlas-admins');
        await user.click(screen.getByRole('button', { name: 'Next' }));
        await user.type(screen.getByLabelText(/organisation name/i), 'Acme');
        await user.click(screen.getByRole('button', { name: 'Finish setup' }));
        await screen.findByText('home');
        expect(captured.oidc).toEqual({
            issuer: 'https://idp.example.com',
            client_id: 'cid',
            client_secret: 'shh',
            allowed_domains: ['acme.com', 'acme.io'],
            admin_group: 'atlas-admins',
        });
    });

    it.each([
        [401, 'That setup token is not valid'],
        [409, 'Setup is already complete — sign in instead'],
    ])('explains a %s', async (status, copy) => {
        server.use(
            http.post(`${BASE}/setup`, () =>
                HttpResponse.json({ error: 'x', kind: 'conflict' }, { status })
            )
        );
        renderSetup();
        const user = userEvent.setup();
        await throughAdmin(user);
        await user.click(screen.getByRole('button', { name: 'Next' }));
        await user.click(screen.getByRole('button', { name: 'Continue' }));
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await user.type(screen.getByLabelText(/organisation name/i), 'Acme');
        await user.click(screen.getByRole('button', { name: 'Finish setup' }));
        expect(await screen.findByText(new RegExp(copy))).toBeInTheDocument();
        if (status === 409) {
            expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute(
                'href',
                '/login'
            );
        }
    });
});
