import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IOrgSettings } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminSso } from './AdminSso.js';

const BASE = 'http://localhost:3000/api';

const org: IOrgSettings = {
    org_name: 'Acme',
    public_url: null,
    scheduling_timezone: 'UTC',
    local_login_enabled: true,
    oidc_issuer: 'https://idp.acme.io',
    oidc_client_id: 'atlas',
    oidc_client_secret_set: true,
    oidc_allowed_domains: ['acme.io'],
    oidc_admin_group: 'atlas-admins',
    guardrails_published_at: null,
    ai_enabled: false,
};

function renderSso(role: 'admin' | 'member' = 'admin', settings: IOrgSettings = org) {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role: role }))),
        http.get(`${BASE}/settings`, () => HttpResponse.json(settings)),
    );
    return renderWithProviders(<AdminSso />, { initialEntries: ['/admin/sso'] });
}

describe('AdminSso', () => {
    it('shows the saved config and never the secret; a blank secret keeps it', async () => {
        let sent: unknown = null;
        server.use(
            http.put(`${BASE}/admin/sso`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ ...org, oidc_allowed_domains: ['acme.io', 'acme.dev'] });
            }),
        );
        renderSso();
        expect(await screen.findByLabelText(/Issuer/)).toHaveValue('https://idp.acme.io');
        expect(screen.getByLabelText(/Client ID/)).toHaveValue('atlas');
        expect(screen.getByLabelText(/Client secret/)).toHaveValue('');
        expect(screen.getByText(/A secret is saved/)).toBeInTheDocument();
        const domains = screen.getByLabelText(/Allowed domains/);
        await userEvent.clear(domains);
        await userEvent.type(domains, 'acme.io, acme.dev');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(sent).toEqual({
                issuer: 'https://idp.acme.io',
                client_id: 'atlas',
                allowed_domains: ['acme.io', 'acme.dev'],
                admin_group: 'atlas-admins',
            }),
        );
        expect(await screen.findByText('Single sign-on saved.')).toBeInTheDocument();
    });

    it('sends a new secret and shows the server refusal', async () => {
        let sent: Record<string, unknown> = {};
        server.use(
            http.put(`${BASE}/admin/sso`, async ({ request }) => {
                sent = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json({ error: 'Invalid input: issuer', kind: 'validation' }, { status: 400 });
            }),
        );
        renderSso('admin', { ...org, oidc_client_secret_set: false });
        await userEvent.type(await screen.findByLabelText(/Client secret/), 's3cret');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText(/Invalid input: issuer/)).toBeInTheDocument();
        expect(sent['client_secret']).toBe('s3cret');
    });

    it('is Not found for a member', async () => {
        renderSso('member');
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByLabelText(/Issuer/)).toBeNull();
    });
});
