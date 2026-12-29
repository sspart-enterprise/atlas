// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeOrgSettings, makeUser } from '../test-utils/factories.js';
import { AdminOrg } from './AdminOrg.js';

const BASE = 'http://localhost:3000/api';

function renderOrg(role: 'admin' | 'member' = 'admin', settings = makeOrgSettings({ org_name: 'Acme', scheduling_timezone: 'UTC' })) {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role: role }))),
        http.get(`${BASE}/settings`, () => HttpResponse.json(settings)),
    );
    return renderWithProviders(<AdminOrg />, { initialEntries: ['/admin/org'] });
}

describe('AdminOrg (Admin → Org settings)', () => {
    it('shows the saved values and sends only what changed', async () => {
        let sent: unknown = null;
        server.use(
            http.patch(`${BASE}/settings`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json(makeOrgSettings({ org_name: 'Acme Ltd', scheduling_timezone: 'UTC' }));
            }),
        );
        renderOrg();
        const name = await screen.findByLabelText(/Organisation name/);
        expect(name).toHaveValue('Acme');
        // `UTC` is not in V8's canonical zone list; it must still show.
        expect(screen.getByLabelText(/Scheduling timezone/)).toHaveValue('UTC');
        const save = screen.getByRole('button', { name: 'Save' });
        expect(save).toBeDisabled();
        await userEvent.clear(name);
        await userEvent.type(name, '  Acme Ltd ');
        await userEvent.click(save);
        await waitFor(() => expect(sent).toEqual({ org_name: 'Acme Ltd' }));
        expect(await screen.findByText('Org settings saved.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('changes the scheduling timezone', async () => {
        let sent: unknown = null;
        server.use(
            http.patch(`${BASE}/settings`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json(makeOrgSettings({ org_name: 'Acme', scheduling_timezone: 'Europe/London' }));
            }),
        );
        renderOrg();
        const tz = await screen.findByLabelText(/Scheduling timezone/);
        await userEvent.clear(tz);
        await userEvent.type(tz, 'Europe/Lond');
        await userEvent.click(await screen.findByRole('option', { name: 'Europe/London' }));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toEqual({ scheduling_timezone: 'Europe/London' }));
    });

    it('will not save a blank name and shows a server refusal', async () => {
        server.use(
            http.patch(`${BASE}/settings`, () =>
                HttpResponse.json({ error: 'Unknown IANA time zone', kind: 'validation_error' }, { status: 400 }),
            ),
        );
        renderOrg();
        const name = await screen.findByLabelText(/Organisation name/);
        await userEvent.clear(name);
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        await userEvent.type(name, 'Other');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText(/Unknown IANA time zone/)).toBeInTheDocument();
        expect(screen.getByLabelText(/Organisation name/)).toHaveValue('Other');
    });

    it('does not offer SSO fields', async () => {
        renderOrg();
        await screen.findByLabelText(/Organisation name/);
        expect(screen.queryByLabelText(/Issuer/)).toBeNull();
    });

    it('is Not found for a member, never a greyed-out page', async () => {
        renderOrg('member');
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByLabelText(/Organisation name/)).toBeNull();
    });
});
