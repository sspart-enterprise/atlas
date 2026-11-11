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

function renderSetup(entry = '/setup') {
    return renderWithProviders(
        <Routes>
            <Route path="/setup" element={<Setup />} />
            <Route path="/" element={<div>home</div>} />
            <Route path="/login" element={<div>login page</div>} />
        </Routes>,
        { initialEntries: [entry] }
    );
}

// Paste instead of typing key by key: a dozen typed fields blew the 30s test
// timeout under v8 coverage on a loaded machine. Paste fires the same change event.
async function fill(user: UserEvent, field: HTMLElement, text: string) {
    await user.click(field);
    await user.paste(text);
}

async function throughAdmin(user: UserEvent, password = 'a-long-password') {
    await fill(user, screen.getByLabelText(/setup token/i), 'tok-123');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await fill(user, screen.getByLabelText(/email/i), 'ada@example.com');
    await fill(user, screen.getByLabelText(/your name/i), 'Ada');
    await fill(user, screen.getByLabelText(/password/i), password);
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

    it('Enter moves on from a filled step and does nothing on an incomplete one', async () => {
        renderSetup();
        const user = userEvent.setup();
        await user.keyboard('{Enter}');
        expect(screen.getByLabelText(/setup token/i)).toBeInTheDocument();
        await user.paste('tok-123');
        await user.keyboard('{Enter}');
        // The admin step opens with Email focused, so typing carries on.
        expect(screen.getByLabelText(/email/i)).toHaveFocus();
        await user.paste('ada@example.com');
        await user.keyboard('{Enter}');
        expect(screen.getByLabelText(/your name/i)).toBeInTheDocument();
        await fill(user, screen.getByLabelText(/your name/i), 'Ada');
        await fill(user, screen.getByLabelText(/password/i), 'a-long-password');
        await user.keyboard('{Enter}');
        expect(screen.getByText(/only your admin account can sign in/i)).toBeInTheDocument();
    });

    it('the license step takes a pasted key; Next waits for one and Skip is offered', async () => {
        renderSetup();
        const user = userEvent.setup();
        await throughAdmin(user);
        await user.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getByText(/only your admin account can sign in/i)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
        await fill(user, screen.getByLabelText(/license key/i), 'abc.def');
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    });

    it('sends the license loaded from a file, and explains a rejected one', async () => {
        let body: { license?: string } = {};
        server.use(
            http.post(`${BASE}/setup`, async ({ request }) => {
                body = (await request.json()) as { license?: string };
                return HttpResponse.json(
                    { error: 'License is not valid: signature does not match', kind: 'validation_error' },
                    { status: 400 }
                );
            })
        );
        renderSetup();
        const user = userEvent.setup();
        await throughAdmin(user);
        await user.click(screen.getByRole('button', { name: 'Next' }));
        await user.upload(
            screen.getByLabelText(/license file/i),
            new File(['  file.token \n'], 'acme.lic', { type: 'text/plain' })
        );
        expect(await screen.findByDisplayValue('file.token')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Next' }));
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await fill(user, screen.getByLabelText(/organisation name/i), 'Acme');
        await user.click(screen.getByRole('button', { name: 'Finish setup' }));
        expect(await screen.findByText(/License is not valid/)).toBeInTheDocument();
        expect(body.license).toBe('file.token');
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
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await fill(user, screen.getByLabelText(/organisation name/i), 'Acme');
        await user.click(screen.getByRole('button', { name: 'Finish setup' }));
        expect(await screen.findByText('home')).toBeInTheDocument();
        expect(body).toEqual({
            setup_token: 'tok-123',
            admin: { email: 'ada@example.com', display_name: 'Ada', password: 'a-long-password' },
            org_name: 'Acme',
            scheduling_timezone: ZONE,
        });
    });

    it('schedules on the timezone the admin picks', async () => {
        let body: { scheduling_timezone?: string } = {};
        server.use(
            http.post(`${BASE}/setup`, async ({ request }) => {
                body = (await request.json()) as typeof body;
                return HttpResponse.json(makeUser(), { status: 201 });
            })
        );
        const pick = ZONE === 'Pacific/Auckland' ? 'Pacific/Chatham' : 'Pacific/Auckland';
        renderSetup();
        const user = userEvent.setup();
        await throughAdmin(user);
        await user.click(screen.getByRole('button', { name: 'Next' }));
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await fill(user, screen.getByLabelText(/organisation name/i), 'Acme');
        const zone = screen.getByRole('combobox', { name: 'Timezone' });
        await user.clear(zone);
        await fill(user, zone, pick);
        await user.click(await screen.findByRole('option', { name: pick }));
        await user.click(screen.getByRole('button', { name: 'Finish setup' }));
        await screen.findByText('home');
        expect(body.scheduling_timezone).toBe(pick);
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
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await fill(user, screen.getByLabelText(/issuer/i), 'https://idp.example.com');
        await fill(user, screen.getByLabelText(/client id/i), 'cid');
        await fill(user, screen.getByLabelText(/client secret/i), 'shh');
        await fill(user, screen.getByLabelText(/allowed domains/i), 'acme.com, acme.io');
        await fill(user, screen.getByLabelText(/admin group/i), 'atlas-admins');
        await user.click(screen.getByRole('button', { name: 'Next' }));
        await fill(user, screen.getByLabelText(/organisation name/i), 'Acme');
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
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await user.click(screen.getByRole('button', { name: 'Skip' }));
        await fill(user, screen.getByLabelText(/organisation name/i), 'Acme');
        await user.click(screen.getByRole('button', { name: 'Finish setup' }));
        expect(await screen.findByText(new RegExp(copy))).toBeInTheDocument();
        if (status === 409) {
            expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute(
                'href',
                '/login'
            );
        }
    });

    it('#token= fills the token field, enables Next and leaves no fragment in the address bar', async () => {
        window.history.replaceState(null, '', '/setup#token=abc_123-XYZ');
        renderSetup('/setup#token=abc_123-XYZ');
        expect(screen.getByLabelText(/setup token/i)).toHaveValue('abc_123-XYZ');
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
        expect(window.location.hash).toBe('');
    });

    it('a ?token= query is ignored', () => {
        renderSetup('/setup?token=abc');
        expect(screen.getByLabelText(/setup token/i)).toHaveValue('');
    });

    it('no fragment leaves the field empty', () => {
        renderSetup();
        expect(screen.getByLabelText(/setup token/i)).toHaveValue('');
    });
});
