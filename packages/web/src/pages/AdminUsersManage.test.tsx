// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IUser } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders, findRow, rowAction } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminUsers } from './AdminUsers.js';

const BASE = 'http://localhost:3000/api';

const me = makeUser({ id: 'u-admin', org_role: 'admin', display_name: 'Ada Admin', email: 'ada@x.io' });
const gone = makeUser({
    id: 'u-gone',
    org_role: 'member',
    display_name: 'Gone Guy',
    email: 'gone@x.io',
    status: 'deactivated',
    has_password: false,
    last_login_at: '2026-10-01T10:00:00.000Z',
});

function mount(users: IUser[]) {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
        http.get(`${BASE}/admin/users`, () => HttpResponse.json(users)),
    );
    return renderWithProviders(<AdminUsers />, { initialEntries: ['/admin/users'] });
}

describe('AdminUsers — managing people', () => {
    it('shows a deactivated SSO person with their last sign-in, and reactivates them', async () => {
        let sent: unknown = null;
        server.use(
            http.patch(`${BASE}/admin/users/u-gone`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ ...gone, status: 'active' });
            }),
        );
        mount([me, gone]);
        const row = await findRow('gone@x.io');
        expect(within(row).getByText('SSO')).toBeInTheDocument();
        expect(within(row).getByText('Deactivated')).toBeInTheDocument();
        expect(within(row).queryByText('Never')).not.toBeInTheDocument();
        await rowAction(row, 'Reactivate');
        await waitFor(() => expect(sent).toEqual({ status: 'active' }));
    });

    it('changes an org role and shows a refused change', async () => {
        server.use(
            http.patch(`${BASE}/admin/users/u-gone`, () =>
                HttpResponse.json({ error: 'At least one admin must remain', kind: 'conflict' }, { status: 409 }),
            ),
        );
        mount([me, gone]);
        const row = await findRow('gone@x.io');
        await userEvent.click(within(row).getAllByRole('combobox')[0]!);
        await userEvent.click(screen.getByRole('option', { name: 'Admin' }));
        expect(await screen.findByText('At least one admin must remain')).toBeInTheDocument();
    });

    it('asks before an admin demotes themselves; Cancel sends nothing', async () => {
        let sent: unknown = null;
        server.use(
            http.patch(`${BASE}/admin/users/u-admin`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ ...me, org_role: 'member' });
            }),
        );
        mount([me, gone]);
        const row = await findRow('ada@x.io');
        await userEvent.click(within(row).getAllByRole('combobox')[0]!);
        await userEvent.click(screen.getByRole('option', { name: 'Member' }));
        const dialog = await screen.findByRole('dialog', { name: /remove your own admin role/i });
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(sent).toBeNull();

        await userEvent.click(within(row).getAllByRole('combobox')[0]!);
        await userEvent.click(screen.getByRole('option', { name: 'Member' }));
        await userEvent.click(await screen.findByRole('button', { name: 'Make me a member' }));
        await waitFor(() => expect(sent).toEqual({ org_role: 'member' }));
    });

    it('adds an admin with a password, closes the dialog, and Cancel clears the form', async () => {
        let sent: unknown = null;
        server.use(
            http.post(`${BASE}/admin/users`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json(makeUser({ id: 'u-new' }), { status: 201 });
            }),
        );
        mount([me]);
        await userEvent.click(await screen.findByRole('button', { name: 'Add user' }));
        let dialog = screen.getByRole('dialog');
        await userEvent.type(within(dialog).getByLabelText(/Email/), 'stale@x.io');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
        dialog = screen.getByRole('dialog');
        expect(within(dialog).getByLabelText(/Email/)).toHaveValue('');
        await userEvent.type(within(dialog).getByLabelText(/Email/), ' new@x.io ');
        await userEvent.type(within(dialog).getByLabelText(/^Name/), 'Newcomer');
        await userEvent.click(within(dialog).getByRole('combobox', { name: /Org role/ }));
        await userEvent.click(screen.getByRole('option', { name: 'Admin' }));
        const submit = within(dialog).getByRole('button', { name: 'Add user' });
        await userEvent.type(within(dialog).getByLabelText(/Password/), 'short');
        // A password, when given, must be at least 12 characters.
        expect(submit).toBeDisabled();
        await userEvent.type(within(dialog).getByLabelText(/Password/), '-but-long');
        expect(submit).toBeEnabled();
        await userEvent.click(submit);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(sent).toEqual({ email: 'new@x.io', display_name: 'Newcomer', org_role: 'admin', password: 'short-but-long' });
    });
});
