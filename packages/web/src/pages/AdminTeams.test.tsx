// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ITeamDetail } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders, rowAction } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminTeams } from './AdminTeams.js';

const BASE = 'http://localhost:3000/api';

const me = makeUser({ id: 'u-admin', org_role: 'admin', display_name: 'Ada Admin', email: 'ada@x.io' });
const bob = makeUser({ id: 'u-bob', org_role: 'member', display_name: 'Bob Member', email: 'bob@x.io' });
const cat = makeUser({ id: 'u-cat', org_role: 'member', display_name: 'Cat Member', email: 'cat@x.io' });

const platform: ITeamDetail = {
    id: 't1',
    name: 'Platform',
    idp_group: null,
    created_at: '2026-10-01T00:00:00Z',
    members: [{ team_id: 't1', user_id: 'u-bob', role: 'member', display_name: 'Bob Member', email: 'bob@x.io', status: 'active' }],
    projects: [{ id: 'p1', name: 'Atlas' }],
};

function mount(teams: ITeamDetail[] = [platform], role: 'admin' | 'member' = 'admin') {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json({ ...me, org_role: role })),
        http.get(`${BASE}/admin/users`, () => HttpResponse.json([me, bob, cat])),
        http.get(`${BASE}/admin/teams`, () => HttpResponse.json(teams)),
    );
    return renderWithProviders(<AdminTeams />, { initialEntries: ['/admin/teams'] });
}

describe('AdminTeams', () => {
    it('lists each team with its people and projects', async () => {
        mount();
        const card = await screen.findByTestId('team-Platform');
        expect(within(card).getByText('Bob Member')).toBeInTheDocument();
        expect(within(card).getByRole('link', { name: 'Atlas' })).toHaveAttribute('href', '/projects/p1?tab=members');
    });

    it('creates a team and shows a refusal', async () => {
        const sent: unknown[] = [];
        server.use(
            http.post(`${BASE}/admin/teams`, async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json({ error: 'A team with that name already exists', kind: 'conflict' }, { status: 409 });
            }),
        );
        mount([]);
        // W11 Task 14 (c0f2c579): EmptyState with its own New team action.
        expect(await screen.findByText('No teams yet')).toBeInTheDocument();
        expect(screen.getByText('A team shares its projects with its members, and can follow an IdP group.')).toBeInTheDocument();
        const news = screen.getAllByRole('button', { name: 'New team' });
        expect(news).toHaveLength(2);
        await userEvent.click(news[1]!);
        await userEvent.type(screen.getByLabelText(/Team name/), 'Platform');
        await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
        await waitFor(() => expect(sent).toEqual([{ name: 'Platform', idp_group: null }]));
        expect(await screen.findByText('A team with that name already exists')).toBeInTheDocument();
    });

    it('creates a team with an IdP group and shows it on the card', async () => {
        const sent: unknown[] = [];
        let teams: ITeamDetail[] = [];
        server.use(
            http.post(`${BASE}/admin/teams`, async ({ request }) => {
                sent.push(await request.json());
                teams = [{ ...platform, idp_group: 'engineering', members: [], projects: [] }];
                return HttpResponse.json(teams[0], { status: 201 });
            }),
        );
        mount([]);
        server.use(http.get(`${BASE}/admin/teams`, () => HttpResponse.json(teams)));
        await userEvent.click((await screen.findAllByRole('button', { name: 'New team' }))[0]!);
        await userEvent.type(screen.getByLabelText(/Team name/), 'Platform');
        expect(screen.getByText(/the group's Object ID/)).toBeInTheDocument();
        await userEvent.type(screen.getByLabelText(/IdP group/), 'engineering');
        await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
        await waitFor(() => expect(sent).toEqual([{ name: 'Platform', idp_group: 'engineering' }]));
        expect(await screen.findByTestId('team-idp-group')).toHaveTextContent('Synced from IdP group engineering');
    });

    it('sends idp_group: null when the field is cleared', async () => {
        let sent: unknown = null;
        server.use(
            http.patch(`${BASE}/admin/teams/t1`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ ...platform, idp_group: null });
            }),
        );
        mount([{ ...platform, idp_group: 'engineering' }]);
        await userEvent.click(within(await screen.findByTestId('team-Platform')).getByRole('button', { name: 'Edit' }));
        expect(screen.getByRole('heading', { name: 'Edit team' })).toBeInTheDocument();
        await userEvent.clear(screen.getByLabelText(/IdP group/));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toEqual({ name: 'Platform', idp_group: null }));
    });

    it('renames a team', async () => {
        let sent: unknown = null;
        server.use(
            http.patch(`${BASE}/admin/teams/t1`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ ...platform, name: 'Core' });
            }),
        );
        mount();
        await userEvent.click(within(await screen.findByTestId('team-Platform')).getByRole('button', { name: 'Edit' }));
        const name = screen.getByLabelText(/Team name/);
        await userEvent.clear(name);
        await userEvent.type(name, 'Core');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toEqual({ name: 'Core', idp_group: null }));
    });

    it('deletes a team only after confirming', async () => {
        let deleted = false;
        server.use(
            http.delete(`${BASE}/admin/teams/t1`, () => {
                deleted = true;
                return new HttpResponse(null, { status: 204 });
            }),
        );
        mount();
        await userEvent.click(within(await screen.findByTestId('team-Platform')).getByRole('button', { name: 'Delete' }));
        expect(deleted).toBe(false);
        await userEvent.click(screen.getByRole('button', { name: 'Delete team' }));
        await waitFor(() => expect(deleted).toBe(true));
    });

    it('adds a person with a role, changes a role and removes someone', async () => {
        const puts: Array<{ url: string; body: unknown }> = [];
        let removed = '';
        server.use(
            http.put(`${BASE}/admin/teams/t1/members/:userId`, async ({ request }) => {
                puts.push({ url: new URL(request.url).pathname, body: await request.json() });
                return new HttpResponse(null, { status: 204 });
            }),
            http.delete(`${BASE}/admin/teams/t1/members/:userId`, ({ params }) => {
                removed = String(params['userId']);
                return new HttpResponse(null, { status: 204 });
            }),
        );
        mount();
        const card = await screen.findByTestId('team-Platform');
        await userEvent.click(within(card).getByLabelText('Person'));
        // Bob is already on the team; only the others are offered.
        expect(screen.queryByRole('option', { name: /Bob Member/ })).toBeNull();
        await userEvent.click(screen.getByRole('option', { name: /Cat Member/ }));
        await userEvent.click(within(card).getByLabelText('Role'));
        await userEvent.click(await screen.findByRole('option', { name: 'Viewer' }));
        await userEvent.click(within(card).getByRole('button', { name: 'Add to team' }));
        await waitFor(() => expect(puts).toEqual([{ url: '/api/admin/teams/t1/members/u-cat', body: { role: 'viewer' } }]));

        await userEvent.click(within(card).getByLabelText('Team role for Bob Member'));
        await userEvent.click(await screen.findByRole('option', { name: 'Admin' }));
        await waitFor(() => expect(puts[1]).toEqual({ url: '/api/admin/teams/t1/members/u-bob', body: { role: 'admin' } }));

        await rowAction(within(card).getAllByRole('row')[1]!, 'Remove');
        await waitFor(() => expect(removed).toBe('u-bob'));
    });

    it('says when a team has no people or projects', async () => {
        mount([{ ...platform, members: [], projects: [] }]);
        expect(await screen.findByText('No one on this team yet.')).toBeInTheDocument();
        expect(screen.queryByTestId('team-idp-group')).toBeNull();
        expect(screen.getByText("No projects yet. Pick this team on a project's Members tab.")).toBeInTheDocument();
    });

    it('is Not found for an org member', async () => {
        mount([], 'member');
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'New team' })).toBeNull();
    });
});
