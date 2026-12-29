// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IEmailSettings } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminEmail } from './AdminEmail.js';

const BASE = 'http://localhost:3000/api';

const saved: IEmailSettings = {
    host: 'smtp.acme.test',
    port: 587,
    security: 'starttls',
    username: 'mailer',
    password_set: true,
    from_address: 'atlas@acme.test',
    configured: true,
};

function renderEmail(settings: IEmailSettings = saved) {
    server.use(
        http.get(`${BASE}/auth/me`, () =>
            HttpResponse.json(makeUser({ org_role: 'admin', email: 'admin@acme.test' }))
        ),
        http.get(`${BASE}/admin/email`, () => HttpResponse.json(settings))
    );
    return renderWithProviders(
        <>
            <AdminEmail />
            <SspartToaster />
        </>,
        { initialEntries: ['/admin/email'] }
    );
}

describe('AdminEmail', () => {
    it('a) loads the saved settings and never shows a password', async () => {
        renderEmail();
        expect(await screen.findByLabelText(/SMTP host/)).toHaveValue('smtp.acme.test');
        expect(screen.getByLabelText(/^Port/)).toHaveValue(587);
        expect(screen.getByLabelText(/^Username/)).toHaveValue('mailer');
        expect(screen.getByLabelText(/^From address/)).toHaveValue('atlas@acme.test');
        const pw = screen.getByLabelText(/^Password/);
        expect(pw).toHaveValue('');
        expect(pw).toHaveAttribute('placeholder', 'Stored. Type to replace.');
    });

    it('b) Save omits the password key when untouched, and sends it when typed', async () => {
        const sent: unknown[] = [];
        server.use(
            http.put(`${BASE}/admin/email`, async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json(saved);
            })
        );
        renderEmail();
        const host = await screen.findByLabelText(/SMTP host/);
        await userEvent.clear(host);
        await userEvent.type(host, 'mail.acme.test');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]).toEqual({
            host: 'mail.acme.test',
            port: 587,
            security: 'starttls',
            username: 'mailer',
            from_address: 'atlas@acme.test',
        });
        expect(await screen.findByText('Mail server saved')).toBeInTheDocument();
        await userEvent.type(screen.getByLabelText(/^Password/), 's3cret');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1]).toMatchObject({ password: 's3cret' });
    });

    it('emptying Username clears the stored password (password: null)', async () => {
        const sent: unknown[] = [];
        server.use(
            http.put(`${BASE}/admin/email`, async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json(saved);
            })
        );
        renderEmail();
        await userEvent.clear(await screen.findByLabelText(/^Username/));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]).toMatchObject({ username: null, password: null });
    });

    it('a failed save shows its error once', async () => {
        server.use(
            http.put(`${BASE}/admin/email`, () => HttpResponse.json({ error: 'Bad from address' }, { status: 400 }))
        );
        renderEmail();
        await userEvent.type(await screen.findByLabelText(/SMTP host/), 'x');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText('Bad from address')).toBeInTheDocument();
        expect(screen.getAllByText('Bad from address')).toHaveLength(1);
    });

    it('c) picking TLS moves 587 to 465 but leaves a custom port alone', async () => {
        renderEmail();
        await screen.findByLabelText(/SMTP host/);
        await userEvent.click(screen.getByRole('combobox', { name: /Security/ }));
        await userEvent.click(await screen.findByRole('option', { name: /^TLS/ }));
        expect(screen.getByLabelText(/^Port/)).toHaveValue(465);
        const port = screen.getByLabelText(/^Port/);
        await userEvent.clear(port);
        await userEvent.type(port, '2525');
        await userEvent.click(screen.getByRole('combobox', { name: /Security/ }));
        await userEvent.click(await screen.findByRole('option', { name: /^STARTTLS/ }));
        expect(screen.getByLabelText(/^Port/)).toHaveValue(2525);
    });

    it('d) None with a username disables Save and explains why', async () => {
        renderEmail();
        await screen.findByLabelText(/SMTP host/);
        await userEvent.click(screen.getByRole('combobox', { name: /Security/ }));
        await userEvent.click(await screen.findByRole('option', { name: /^None/ }));
        expect(screen.getByText('A username and password need STARTTLS or TLS')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('e) Send test email is absent until configured, disabled while dirty, and toasts the address', async () => {
        server.use(http.post(`${BASE}/admin/email/test`, () => HttpResponse.json({ ok: true })));
        const first = renderEmail({ ...saved, host: null, from_address: null, configured: false });
        await screen.findByLabelText(/SMTP host/);
        expect(screen.queryByRole('button', { name: 'Send test email' })).not.toBeInTheDocument();
        first.unmount();

        renderEmail();
        const send = await screen.findByRole('button', { name: 'Send test email' });
        expect(send).toBeEnabled();
        await userEvent.type(screen.getByLabelText(/SMTP host/), 'x');
        expect(send).toBeDisabled();
        expect(screen.getByText('Save first to test these settings.')).toBeInTheDocument();
        await userEvent.type(screen.getByLabelText(/SMTP host/), '{backspace}');
        await userEvent.click(screen.getByRole('button', { name: 'Send test email' }));
        expect(await screen.findByText('Test email sent to admin@acme.test')).toBeInTheDocument();
    });

    it('f) a failed test toasts the server error', async () => {
        server.use(
            http.post(`${BASE}/admin/email/test`, () =>
                HttpResponse.json({ ok: false, error: 'Connection timeout' }, { status: 400 })
            )
        );
        renderEmail();
        await userEvent.click(await screen.findByRole('button', { name: 'Send test email' }));
        expect(await screen.findByText('Test failed: Connection timeout')).toBeInTheDocument();
    });
});
