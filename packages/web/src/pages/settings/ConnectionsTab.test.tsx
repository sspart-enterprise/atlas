// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IUserConnection, OAuthProvider } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { ConnectionsTab } from './ConnectionsTab.js';

const BASE = 'http://localhost:3000/api';

const conn = (provider: OAuthProvider, over: Partial<IUserConnection> = {}): IUserConnection => ({
    provider,
    configured: true,
    connected: false,
    account_id: null,
    account_name: null,
    scopes: null,
    site_url: null,
    sites: [],
    connected_at: null,
    ...over,
});

function renderTab(list: IUserConnection[], entry = '/settings?tab=connections') {
    const deletes: string[] = [];
    server.use(
        http.get(`${BASE}/me/connections`, () => HttpResponse.json(list)),
        http.delete(`${BASE}/me/connections/:provider`, ({ params }) => {
            deletes.push(String(params['provider']));
            if (params['provider'] === 'linear') return HttpResponse.json({ error: 'Linear is down' }, { status: 502 });
            return new HttpResponse(null, { status: 204 });
        }),
    );
    renderWithProviders(
        <>
            <ConnectionsTab />
            <SspartToaster />
        </>,
        { initialEntries: [entry] },
    );
    return deletes;
}

async function card(title: string): Promise<HTMLElement> {
    let el: HTMLElement | null = await screen.findByText(title);
    while (el && !el.querySelector('button, a, [role="combobox"]') && !/Not available yet/.test(el.textContent ?? '')) el = el.parentElement;
    if (!el) throw new Error(`no card for ${title}`);
    return el;
}

describe('ConnectionsTab', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('shows each provider in its state: connected, ready to connect, or not set up yet', async () => {
        renderTab([
            conn('atlassian', { connected: true, account_name: 'Ada', site_url: 'https://acme.atlassian.net' }),
            conn('github', { connected: true, account_id: '42' }),
            conn('azure_devops', { connected: true }),
            conn('linear'),
            conn('asana', { configured: false }),
        ]);
        expect(await screen.findByText('Connected as Ada · https://acme.atlassian.net')).toBeInTheDocument();
        expect(screen.getByText('Connected as 42')).toBeInTheDocument();
        expect(screen.getByText('Connected as your account')).toBeInTheDocument();
        expect(screen.getByText('Not connected')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Connect Linear' })).toHaveAttribute('href', expect.stringContaining('/me/connections/linear/start'));
        expect(screen.getByText(/Not available yet/)).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Connect Asana' })).toBeNull();
    });

    it('says which account the callback connected, and why one failed', async () => {
        renderTab([], '/settings?connected=github');
        expect(await screen.findByText('GitHub connected.')).toBeInTheDocument();
    });

    it.each([
        ['not_configured', 'An org admin has not set up that OAuth app yet (Admin → OAuth apps).'],
        ['something_else', 'The connection did not complete. Try again, or ask an org admin to check the server log.'],
    ])('shows the callback error %s, over a success flag', async (code, message) => {
        renderTab([], `/settings?error=${code}&connected=github`);
        expect(await screen.findByText(message)).toBeInTheDocument();
        expect(screen.queryByText('GitHub connected.')).toBeNull();
    });

    it('names an unknown provider in the success flag as an account', async () => {
        renderTab([], '/settings?connected=nope');
        expect(await screen.findByText('Account connected.')).toBeInTheDocument();
    });

    it('shows a failed list', async () => {
        server.use(http.get(`${BASE}/me/connections`, () => HttpResponse.json({ error: 'Could not load connections' }, { status: 500 })));
        renderWithProviders(<ConnectionsTab />);
        expect(await screen.findByText('Could not load connections')).toBeInTheDocument();
    });

    it.each([
        ['atlassian', 'Atlassian', 'Atlassian disconnected. To remove Atlas there too, open your Atlassian account → Connected apps.'],
        ['azure_devops', 'Azure DevOps', 'Azure DevOps disconnected. To remove Atlas there too, open myapps.microsoft.com.'],
        ['github', 'GitHub', 'GitHub disconnected'],
        ['linear', 'Linear', 'Linear is down'],
    ] as const)('disconnects %s and says what is left to do', async (provider, title, message) => {
        const deletes = renderTab([conn(provider, { connected: true, account_name: 'me' })]);
        await userEvent.click(within(await card(title)).getByRole('button', { name: 'Disconnect' }));
        expect(await screen.findByText(message)).toBeInTheDocument();
        expect(deletes).toEqual([provider]);
    });

    it('switches the Jira site by reconnecting for that site', async () => {
        const assign = vi.fn();
        vi.stubGlobal('location', { ...window.location, assign });
        renderTab([
            conn('atlassian', {
                connected: true,
                account_name: 'Ada',
                site_url: 'https://a.atlassian.net',
                sites: [
                    { id: 's1', url: 'https://a.atlassian.net', name: 'A' },
                    { id: 's2', url: 'https://b.atlassian.net', name: 'B' },
                ],
            }),
        ]);
        await userEvent.click(await screen.findByRole('combobox', { name: 'Jira site' }));
        await userEvent.click(await screen.findByRole('option', { name: 'B · https://b.atlassian.net' }));
        await waitFor(() => expect(assign).toHaveBeenCalledWith(expect.stringContaining('/me/connections/atlassian/start?site=s2')));
    });

    it('leaves the site picker empty when the current site is not one of the grant’s', async () => {
        renderTab([
            conn('atlassian', {
                connected: true,
                site_url: 'https://gone.atlassian.net',
                sites: [
                    { id: 's1', url: 'https://a.atlassian.net', name: 'A' },
                    { id: 's2', url: 'https://b.atlassian.net', name: 'B' },
                ],
            }),
        ]);
        expect(await screen.findByRole('combobox', { name: 'Jira site' })).not.toHaveTextContent(/atlassian/);
    });
});
