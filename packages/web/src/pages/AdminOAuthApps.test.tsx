// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IOAuthApps } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminOAuthApps } from './AdminOAuthApps.js';

const BASE = 'http://localhost:3000/api';
const cb = (p: string) => `https://atlas.test/api/me/connections/${p}/callback`;

const saved: IOAuthApps = {
    atlassian_client_id: 'atl-id',
    atlassian_secret_set: true,
    atlassian_callback_url: cb('atlassian'),
    github_client_id: null,
    github_secret_set: false,
    github_callback_url: cb('github'),
    azure_devops_client_id: null,
    azure_devops_secret_set: false,
    azure_devops_callback_url: cb('azure_devops'),
    azure_devops_tenant: null,
    linear_client_id: null,
    linear_secret_set: false,
    linear_callback_url: cb('linear'),
    asana_client_id: null,
    asana_secret_set: false,
    asana_callback_url: cb('asana'),
};

function renderApps(role: 'admin' | 'member' = 'admin', onPut?: (body: unknown) => Response | Promise<Response>) {
    const puts: unknown[] = [];
    server.use(
        http.get(`${BASE}/admin/oauth-apps`, () => HttpResponse.json(saved)),
        http.put(`${BASE}/admin/oauth-apps`, async ({ request }) => {
            const body = await request.json();
            puts.push(body);
            return onPut ? onPut(body) : HttpResponse.json({ ...saved, ...(body as object) });
        }),
    );
    renderWithProviders(
        <>
            <AdminOAuthApps />
            <SspartToaster />
        </>,
        { user: makeUser({ org_role: role }) },
    );
    return puts;
}

// The settings card around a title: its nearest ancestor that holds a form.
async function section(title: string): Promise<HTMLElement> {
    let el: HTMLElement | null = await screen.findByText(title, { selector: 'h1,h2,h3,h4,h5,h6,p,span,div' });
    while (el && !el.querySelector('form')) el = el.parentElement;
    if (!el) throw new Error(`no section for ${title}`);
    return el;
}

describe('AdminOAuthApps', () => {
    it('is Not found for an org member', async () => {
        renderApps('member');
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByText('OAuth apps')).toBeNull();
    });

    it('shows each app with its callback URL, and saves a new app only with both its id and secret', async () => {
        const puts = renderApps();
        expect(await screen.findByLabelText('GitHub callback URL')).toHaveValue(cb('github'));
        const gh = await section('GitHub');
        const save = within(gh).getByRole('button', { name: 'Save' });
        expect(save).toBeDisabled();
        await userEvent.type(within(gh).getByLabelText('Client ID'), ' gh-id ');
        // A new app needs its secret too.
        expect(save).toBeDisabled();
        await userEvent.type(within(gh).getByLabelText('Client secret'), 's3cret');
        await userEvent.click(save);
        await waitFor(() => expect(puts).toEqual([{ github_client_id: 'gh-id', github_secret: 's3cret' }]));
        expect(await screen.findByText('GitHub app saved')).toBeInTheDocument();
        expect(within(gh).getByLabelText('Client secret')).toHaveValue('');
    });

    it('keeps a saved secret when only the id changes, and clearing the id removes the app', async () => {
        const puts = renderApps();
        const atl = await section('Atlassian (Jira)');
        await waitFor(() => expect(within(atl).getByLabelText('Client ID')).toHaveValue('atl-id'));
        expect(within(atl).getByLabelText('Client secret')).toHaveAttribute('placeholder', 'Stored. Type to replace.');
        await userEvent.clear(within(atl).getByLabelText('Client ID'));
        await userEvent.click(within(atl).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(puts).toEqual([{ atlassian_client_id: null }]));
    });

    it('sends the Azure DevOps tenant, empty as null', async () => {
        const puts = renderApps();
        const az = await section('Azure DevOps (Microsoft Entra ID)');
        await userEvent.type(within(az).getByLabelText('Tenant (optional)'), 'contoso.onmicrosoft.com');
        await userEvent.click(within(az).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(puts).toEqual([{ azure_devops_client_id: null, azure_devops_tenant: 'contoso.onmicrosoft.com' }]));
        await userEvent.clear(within(az).getByLabelText('Tenant (optional)'));
        await userEvent.type(within(az).getByLabelText('Client ID'), 'az-id');
        await userEvent.type(within(az).getByLabelText('Client secret'), 'x');
        await userEvent.click(within(az).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(puts[1]).toEqual({ azure_devops_client_id: 'az-id', azure_devops_secret: 'x', azure_devops_tenant: null }));
    });

    it('shows why a save failed', async () => {
        renderApps('admin', () => HttpResponse.json({ error: 'That client id is not valid' }, { status: 400 }));
        const lin = await section('Linear');
        await userEvent.type(within(lin).getByLabelText('Client ID'), 'l');
        await userEvent.type(within(lin).getByLabelText('Client secret'), 's');
        await userEvent.click(within(lin).getByRole('button', { name: 'Save' }));
        expect(await within(lin).findByText('That client id is not valid')).toBeInTheDocument();
    });

    it('selects the whole callback URL on focus', async () => {
        renderApps();
        const field = await screen.findByLabelText<HTMLInputElement>('Asana callback URL');
        await userEvent.click(field);
        expect(field.selectionStart).toBe(0);
        expect(field.selectionEnd).toBe(cb('asana').length);
    });
});
