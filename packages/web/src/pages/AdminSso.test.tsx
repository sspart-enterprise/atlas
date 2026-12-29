// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IOrgSettings } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders, findRow, rowAction } from '../test-utils/renderWithProviders.js';
import { makeOrgSettings, makeUser } from '../test-utils/factories.js';
import { AdminSso } from './AdminSso.js';

const BASE = 'http://localhost:3000/api';

const org: IOrgSettings = makeOrgSettings({
    public_url: null,
    oidc_issuer: 'https://idp.acme.io',
    oidc_client_id: 'atlas',
    oidc_client_secret_set: true,
    oidc_allowed_domains: ['acme.io'],
    oidc_admin_group: 'atlas-admins',
    ai_enabled: false,
});

function renderSso(role: 'admin' | 'member' = 'admin', settings: IOrgSettings = org, tokens: unknown[] = []) {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role: role }))),
        http.get(`${BASE}/settings`, () => HttpResponse.json(settings)),
        http.get(`${BASE}/admin/scim-tokens`, () => HttpResponse.json(tokens)),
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
        // Both protocol forms stay mounted (W7 68d34a74): scope to the OIDC one.
        const oidcForm = within(screen.getByLabelText(/Issuer/).closest('form')!);
        const domains = oidcForm.getByLabelText(/Allowed domains/);
        await userEvent.clear(domains);
        await userEvent.type(domains, 'acme.io, acme.dev');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(sent).toEqual({
                issuer: 'https://idp.acme.io',
                client_id: 'atlas',
                allowed_domains: ['acme.io', 'acme.dev'],
                admin_group: 'atlas-admins',
                groups_claim: 'groups',
                groups_scope: 'groups',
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

    it('saves the groups claim and the extra scope', async () => {
        let sent: Record<string, unknown> = {};
        server.use(
            http.put(`${BASE}/admin/sso`, async ({ request }) => {
                sent = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(org);
            }),
        );
        renderSso();
        const claim = await screen.findByLabelText(/Groups claim/);
        expect(claim).toHaveValue('groups');
        expect(screen.getByText(/Okta and Keycloak: groups\. Entra ID: groups \(it sends group Object IDs\)\./)).toBeInTheDocument();
        expect(screen.getByText('Requested with openid email profile. Okta needs groups. Leave blank for Entra ID and Google.')).toBeInTheDocument();
        await userEvent.clear(claim);
        await userEvent.type(claim, 'roles');
        await userEvent.clear(screen.getByLabelText(/Extra scope/));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toMatchObject({ groups_claim: 'roles', groups_scope: '' }));
    });

    it('sends an edited issuer, client ID and admin group, trimmed', async () => {
        let sent: Record<string, unknown> = {};
        server.use(
            http.put(`${BASE}/admin/sso`, async ({ request }) => {
                sent = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(org);
            }),
        );
        renderSso();
        const issuer = await screen.findByLabelText(/Issuer/);
        await userEvent.clear(issuer);
        await userEvent.type(issuer, ' https://login.acme.io ');
        await userEvent.clear(screen.getByLabelText(/Client ID/));
        await userEvent.type(screen.getByLabelText(/Client ID/), 'atlas-2');
        const oidcForm = within(issuer.closest('form')!);
        await userEvent.clear(oidcForm.getByLabelText(/Admin group/));
        await userEvent.type(oidcForm.getByLabelText(/Admin group/), 'admins');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(sent).toMatchObject({ issuer: 'https://login.acme.io', client_id: 'atlas-2', admin_group: 'admins' }),
        );
    });

    it('a fresh org starts with empty OIDC fields and Save disabled', async () => {
        renderSso('admin', makeOrgSettings({ oidc_issuer: null, oidc_client_id: null, oidc_admin_group: null }));
        expect(await screen.findByLabelText(/Issuer/)).toHaveValue('');
        expect(screen.getByLabelText(/Client ID/)).toHaveValue('');
        expect(screen.getByText('No secret saved yet. Single sign-on needs one.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('disables Save while the groups claim is empty', async () => {
        renderSso();
        await userEvent.clear(await screen.findByLabelText(/Groups claim/));
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('is Not found for a member', async () => {
        renderSso('member');
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByLabelText(/Issuer/)).toBeNull();
    });
});

const samlForm = async () => within((await screen.findByLabelText('ACS URL')).closest('form')!);
const METADATA = '<EntityDescriptor entityID="https://idp.example.com"/>';

describe('AdminSso — protocol toggle and SAML (W7 Task 6)', () => {
    it('opens on the saved protocol; SAML 2.0 shows the read-only ACS URL and OpenID Connect brings the OIDC form back', async () => {
        renderSso();
        const issuer = await screen.findByLabelText(/Issuer/);
        expect(issuer).toBeVisible();
        expect(screen.getByRole('button', { name: 'OpenID Connect' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByLabelText('ACS URL')).not.toBeVisible();

        await userEvent.click(screen.getByRole('button', { name: 'SAML 2.0' }));
        const acs = screen.getByLabelText('ACS URL');
        expect(acs).toBeVisible();
        expect(acs).toHaveValue('http://localhost:4000/api/auth/saml/acs');
        expect(acs).toHaveAttribute('readonly');
        expect(screen.getByLabelText('Entity ID (Audience)')).toHaveValue('http://localhost:4000/api/auth/saml/metadata');
        expect(screen.getByRole('link', { name: 'Download Atlas metadata' })).toHaveAttribute('href', '/api/auth/saml/metadata');
        expect(issuer).not.toBeVisible();

        // Pressing the selected button again keeps the protocol (null is ignored).
        await userEvent.click(screen.getByRole('button', { name: 'SAML 2.0' }));
        expect(acs).toBeVisible();

        await userEvent.click(screen.getByRole('button', { name: 'OpenID Connect' }));
        expect(issuer).toBeVisible();
        expect(acs).not.toBeVisible();
    });

    it('copies a read-only field to the clipboard', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        renderSso('admin', { ...org, sso_protocol: 'saml' });
        await userEvent.click(await screen.findByRole('button', { name: 'Copy ACS URL' }));
        expect(writeText).toHaveBeenCalledWith('http://localhost:4000/api/auth/saml/acs');
    });

    it('pasting metadata and saving sends the SAML body; the pasted XML clears after', async () => {
        let sent: unknown = null;
        server.use(
            http.put(`${BASE}/admin/sso`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ ...org, sso_protocol: 'saml', saml_idp_entity_id: 'https://idp.example.com' });
            }),
        );
        renderSso('admin', { ...org, oidc_allowed_domains: [], oidc_admin_group: null });
        await userEvent.click(await screen.findByRole('button', { name: 'SAML 2.0' }));
        const form = await samlForm();
        const save = form.getByRole('button', { name: 'Save' });
        // No IdP stored and none pasted: nothing to save yet.
        await userEvent.type(form.getByLabelText(/Allowed domains/), 'example.com');
        await userEvent.type(form.getByLabelText(/Admin group/), 'atlas-admins');
        expect(save).toBeDisabled();
        expect(form.getByText('Paste the federation metadata XML from Okta or Entra ID.')).toBeInTheDocument();

        fireEvent.change(form.getByLabelText('Identity provider metadata'), { target: { value: ` ${METADATA} ` } });
        expect(save).toBeEnabled();
        await userEvent.click(save);
        await waitFor(() =>
            expect(sent).toEqual({
                protocol: 'saml',
                idp_metadata_xml: METADATA,
                allowed_domains: ['example.com'],
                admin_group: 'atlas-admins',
                email_attribute: null,
                name_attribute: null,
                groups_attribute: null,
                idp_initiated: false,
            }),
        );
        expect(await form.findByText('Single sign-on saved.')).toBeInTheDocument();
        expect(form.getByLabelText('Identity provider metadata')).toHaveValue('');
    });

    it('with an IdP stored, saves without metadata, sends the attributes and IdP-initiated, and lists the certs', async () => {
        let sent: Record<string, unknown> = {};
        server.use(
            http.put(`${BASE}/admin/sso`, async ({ request }) => {
                sent = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(org);
            }),
        );
        const notAfter = '2027-03-01T12:00:00.000Z';
        renderSso('admin', {
            ...org,
            sso_protocol: 'saml',
            saml_idp_entity_id: 'https://idp.example.com',
            saml_email_attribute: 'mail',
            saml_idp_certs: [{ sha256: 'AB:CD:EF:01:23:45:67', subject: 'CN=idp', not_after: notAfter }],
        });
        const form = await samlForm();
        expect(await form.findByText('Saved: https://idp.example.com. Paste new metadata to replace it.')).toBeInTheDocument();
        expect(form.getByTestId('saml-cert')).toHaveTextContent(
            `Certificate AB:CD:EF:01… expires ${new Date(notAfter).toLocaleDateString()}`,
        );
        expect(form.getByLabelText('Email attribute')).toHaveValue('mail');
        expect(form.getByText(/Off is safer\./)).toBeInTheDocument();
        const toggle = form.getByRole('switch', { name: 'Allow IdP-initiated sign-in' });
        expect(toggle).toHaveAccessibleDescription(/Off is safer/);
        await userEvent.click(toggle);
        await userEvent.clear(form.getByLabelText('Email attribute'));
        await userEvent.type(form.getByLabelText('Name attribute'), ' displayName ');
        await userEvent.type(form.getByLabelText('Groups attribute'), 'memberOf');
        await userEvent.click(form.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(sent).toEqual({
                protocol: 'saml',
                allowed_domains: ['acme.io'],
                admin_group: 'atlas-admins',
                email_attribute: null,
                name_attribute: 'displayName',
                groups_attribute: 'memberOf',
                idp_initiated: true,
            }),
        );
    });

    it('Upload XML file is a keyboard-reachable button that fills the metadata field from the file', async () => {
        renderSso('admin', { ...org, sso_protocol: 'saml' });
        const form = await samlForm();
        const upload = await form.findByRole('button', { name: 'Upload XML file' });
        const input = upload.closest('form, .MuiStack-root')!.querySelector('input[type="file"]') as HTMLInputElement;
        expect(input).toHaveAttribute('tabindex', '-1');
        const opened = vi.spyOn(input, 'click');
        upload.focus();
        expect(upload).toHaveFocus();
        await userEvent.keyboard('{Enter}');
        expect(opened).toHaveBeenCalledTimes(1);

        await userEvent.upload(input, new File([METADATA], 'idp.xml', { type: 'text/xml' }));
        await waitFor(() => expect(form.getByLabelText('Identity provider metadata')).toHaveValue(METADATA));
        // The input is reset so the same file can be picked again.
        expect(input.value).toBe('');
        // A change with no file leaves the field alone.
        fireEvent.change(input, { target: { files: [] } });
        expect(form.getByLabelText('Identity provider metadata')).toHaveValue(METADATA);
    });

    it('a refused metadata save ties the error to the metadata field', async () => {
        server.use(
            http.put(`${BASE}/admin/sso`, () =>
                HttpResponse.json({ error: 'The metadata has no signing certificate.', kind: 'validation' }, { status: 400 }),
            ),
        );
        renderSso('admin', { ...org, sso_protocol: 'saml' });
        const form = await samlForm();
        const field = await form.findByLabelText('Identity provider metadata');
        expect(field).toHaveAttribute('aria-invalid', 'false');
        fireEvent.change(field, { target: { value: METADATA } });
        await userEvent.click(form.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
        const helpId = field.getAttribute('aria-describedby')!;
        expect(document.getElementById(helpId)).toHaveTextContent('The metadata has no signing certificate.');
        expect(form.getByRole('alert')).toHaveTextContent('The metadata has no signing certificate.');
        // Clearing the paste unties the error from the field; the alert stays.
        fireEvent.change(field, { target: { value: '' } });
        expect(field).toHaveAttribute('aria-invalid', 'false');
    });
});

describe('AdminSso — SCIM tokens (W7 Task 7)', () => {
    const TOKEN = { id: 'tok-1', label: 'Okta', created_by: 'u1', created_at: '2026-11-01T10:00:00.000Z', last_used_at: null };

    it('shows the SCIM base URL and no table before any token exists', async () => {
        renderSso();
        expect(await screen.findByLabelText('SCIM base URL')).toHaveValue('http://localhost:4000/api/scim/v2');
        expect(screen.queryByRole('table', { name: 'SCIM tokens' })).toBeNull();
    });

    it('New token → Label → Create shows the secret once; Done hides it and the table lists the token', async () => {
        let created: unknown = null;
        const tokens: unknown[] = [];
        server.use(
            http.post(`${BASE}/admin/scim-tokens`, async ({ request }) => {
                created = await request.json();
                tokens.push(TOKEN);
                return HttpResponse.json({ token: TOKEN, secret: 'scim_secret_value_1234' }, { status: 201 });
            }),
        );
        renderSso('admin', org, tokens);
        await userEvent.click(await screen.findByRole('button', { name: 'New token' }));
        const dialog = within(await screen.findByRole('dialog', { name: 'New SCIM token' }));
        const create = dialog.getByRole('button', { name: 'Create' });
        expect(create).toBeDisabled();
        await userEvent.type(dialog.getByLabelText(/Label/), ' Okta ');
        await userEvent.click(create);
        await waitFor(() => expect(created).toEqual({ label: 'Okta' }));
        expect(await dialog.findByLabelText('Token')).toHaveValue('scim_secret_value_1234');
        expect(dialog.getByText(/You won't see it again/)).toBeInTheDocument();
        // The secret dialog cannot be dismissed by Escape, only by Done.
        await userEvent.keyboard('{Escape}');
        expect(screen.getByRole('dialog', { name: 'New SCIM token' })).toBeInTheDocument();

        await userEvent.click(dialog.getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(screen.queryByDisplayValue('scim_secret_value_1234')).toBeNull();
        const table = within(await screen.findByRole('table', { name: 'SCIM tokens' }));
        const row = table.getByRole('row', { name: /Okta/ });
        expect(row).toHaveTextContent('Never');

        // Opening again starts from a blank form, not the old secret.
        await userEvent.click(screen.getByRole('button', { name: 'New token' }));
        expect(await screen.findByLabelText(/Label/)).toHaveValue('');
    });

    it('a refused create shows the error inside the dialog; Cancel closes it', async () => {
        server.use(
            http.post(`${BASE}/admin/scim-tokens`, () =>
                HttpResponse.json({ error: 'At most 10 SCIM tokens', kind: 'conflict' }, { status: 409 }),
            ),
        );
        renderSso();
        await userEvent.click(await screen.findByRole('button', { name: 'New token' }));
        const dialog = within(await screen.findByRole('dialog'));
        await userEvent.type(dialog.getByLabelText(/Label/), 'Entra');
        await userEvent.click(dialog.getByRole('button', { name: 'Create' }));
        expect(await dialog.findByText('At most 10 SCIM tokens')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('Revoke asks first, then calls revoke with the id; a used token shows its last use', async () => {
        const revoked: string[] = [];
        server.use(
            http.delete(`${BASE}/admin/scim-tokens/:id`, ({ params }) => {
                revoked.push(String(params['id']));
                return new HttpResponse(null, { status: 204 });
            }),
        );
        renderSso('admin', org, [TOKEN, { ...TOKEN, id: 'tok-2', label: 'Entra', last_used_at: '2026-11-02T10:00:00.000Z' }]);
        const table = within(await screen.findByRole('table', { name: 'SCIM tokens' }));
        expect(table.getByRole('row', { name: /Entra/ })).not.toHaveTextContent('Never');
        await rowAction(table.getByRole('row', { name: /Okta/ }), 'Revoke');
        expect(
            await screen.findByText('Revoke Okta? Your identity provider stops provisioning until it has a new token.'),
        ).toBeInTheDocument();
        expect(revoked).toEqual([]);
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
        await waitFor(() => expect(revoked).toEqual(['tok-1']));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('Cancel on the revoke prompt revokes nothing; a refused revoke shows its error', async () => {
        const revoked: string[] = [];
        server.use(
            http.delete(`${BASE}/admin/scim-tokens/:id`, ({ params }) => {
                revoked.push(String(params['id']));
                return HttpResponse.json({ error: 'Token not found', kind: 'not_found' }, { status: 404 });
            }),
        );
        renderSso('admin', org, [TOKEN]);
        const row = await findRow(TOKEN.label);
        await rowAction(row, 'Revoke');
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(revoked).toEqual([]);
        await rowAction(row, 'Revoke');
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }));
        expect(await screen.findByText('Token not found')).toBeInTheDocument();
        expect(revoked).toEqual(['tok-1']);
    });
});
