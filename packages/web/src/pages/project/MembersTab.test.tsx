import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IProjectMember } from '@atlas/shared';
import { api } from '../../api/api.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeProject, makeUser } from '../../test-utils/factories.js';
import { MembersTab } from './MembersTab.js';

const BASE = 'http://localhost:3000/api';

const bob = makeUser({ id: 'u-bob', org_role: 'member', display_name: 'Bob', email: 'bob@x.io' });
const cat = makeUser({ id: 'u-cat', org_role: 'member', display_name: 'Cat', email: 'cat@x.io' });

function member(u: typeof bob, role: IProjectMember['role']): IProjectMember {
    return {
        project_id: 'p1',
        user_id: u.id,
        role,
        display_name: u.display_name,
        email: u.email,
        accent_color: u.accent_color,
        status: 'active',
        team_id: null,
    };
}

function mount(me: ReturnType<typeof makeUser>, members: IProjectMember[], users = [bob, cat], project = makeProject()) {
    server.use(
        http.get(`${BASE}/projects/p1`, () => HttpResponse.json(project)),
        http.get(`${BASE}/teams`, () => HttpResponse.json([{ id: 't1', name: 'Platform', created_at: '' }])),
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
        http.get(`${BASE}/users`, () => HttpResponse.json(users)),
        http.get(`${BASE}/projects/p1/members`, () => HttpResponse.json(members)),
    );
    return renderWithProviders(<MembersTab projectId="p1" />);
}

describe('MembersTab', () => {
    it('lets an org admin add a member with a role', async () => {
        let sent: unknown = null;
        server.use(
            http.post(`${BASE}/projects/p1/members`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json(member(cat, 'viewer'), { status: 201 });
            }),
        );
        mount(makeUser({ id: 'u-admin', org_role: 'admin' }), [member(bob, 'member')]);
        expect(await screen.findByTestId('member-row-bob@x.io')).toBeInTheDocument();
        await userEvent.click(screen.getByLabelText('Person'));
        await userEvent.click(await screen.findByRole('option', { name: /Cat/ }));
        await userEvent.click(screen.getByLabelText('Role'));
        await userEvent.click(await screen.findByRole('option', { name: 'Viewer' }));
        await userEvent.click(screen.getByRole('button', { name: 'Add member' }));
        await waitFor(() => expect(sent).toEqual({ user_id: 'u-cat', role: 'viewer' }));
    });

    it('lets a project admin change a role and remove a member, and shows a refusal', async () => {
        let patched: unknown = null;
        let removed = '';
        server.use(
            http.patch(`${BASE}/projects/p1/members/u-bob`, async ({ request }) => {
                patched = await request.json();
                return HttpResponse.json(member(bob, 'admin'));
            }),
            http.delete(`${BASE}/projects/p1/members/:userId`, ({ params }) => {
                removed = String(params['userId']);
                return HttpResponse.json({ error: 'A project needs at least one admin', kind: 'conflict' }, { status: 409 });
            }),
        );
        const deactivated = { ...member(cat, 'admin'), status: 'deactivated' as const };
        mount(makeUser({ id: 'u-admin', org_role: 'admin' }), [member(bob, 'member'), deactivated]);
        const bobRow = await screen.findByTestId('member-row-bob@x.io');
        expect(within(screen.getByTestId('member-row-cat@x.io')).getByText('Cat (deactivated)')).toBeInTheDocument();
        await userEvent.click(within(bobRow).getByRole('combobox'));
        await userEvent.click(await screen.findByRole('option', { name: 'Admin' }));
        await waitFor(() => expect(patched).toEqual({ role: 'admin' }));
        await userEvent.click(within(screen.getByTestId('member-row-cat@x.io')).getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(removed).toBe('u-cat'));
        expect(await screen.findByText('A project needs at least one admin')).toBeInTheDocument();
    });

    it('says so when there are no members and everyone is already one', async () => {
        const admin = makeUser({ id: 'u-admin', org_role: 'admin' });
        // Org admins are never listed as candidates, so nobody is left to add.
        mount(admin, [], [admin]);
        // W11 Task 14 (c0f2c579): EmptyState; Add member moves focus to the Person picker.
        expect(await screen.findByText('No members yet')).toBeInTheDocument();
        expect(screen.getByText('Add people or a team to share this project.')).toBeInTheDocument();
        // The header form has its own Add member; the empty state's is the last one.
        await userEvent.click(screen.getAllByRole('button', { name: 'Add member' }).at(-1)!);
        expect(screen.getByLabelText('Person')).toHaveFocus();
        await userEvent.click(screen.getByLabelText('Person'));
        expect(await screen.findByRole('option', { name: 'Everyone is already a member' })).toHaveAttribute('aria-disabled', 'true');
    });

    it('with no members, a non-admin gets the empty state with no action', async () => {
        mount(bob, [], [bob]);
        expect(await screen.findByText('No members yet')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Add member' })).toHaveLength(0));
    });

    it('is read-only for a viewer: no add, no role picker, no remove', async () => {
        mount(bob, [member(bob, 'viewer'), member(cat, 'admin')]);
        const row = await screen.findByTestId('member-row-cat@x.io');
        expect(within(row).getByText('Admin')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Add member' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
        expect(screen.queryByLabelText('Role for Cat')).toBeNull();
    });

    it('lets a project admin put the project in a team', async () => {
        let sent: unknown = null;
        server.use(
            http.patch(`${BASE}/projects/p1`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json(makeProject({ team_id: 't1', team_name: 'Platform' }));
            }),
        );
        mount(makeUser({ id: 'u-admin', org_role: 'admin' }), []);
        await userEvent.click(await screen.findByLabelText('Team'));
        await userEvent.click(await screen.findByRole('option', { name: 'Platform' }));
        await waitFor(() => expect(sent).toEqual({ team_id: 't1' }));
    });

    it('lists people from the team read-only, and a viewer sees the team name', async () => {
        const viaTeam = { ...member(cat, 'member'), team_id: 't1' };
        mount(bob, [member(bob, 'viewer'), viaTeam], [bob, cat], makeProject({ team_id: 't1', team_name: 'Platform' }));
        const row = await screen.findByTestId('team-member-row-cat@x.io');
        expect(within(row).getByText(/via team Platform/)).toBeInTheDocument();
        expect(screen.getByText('Team: Platform')).toBeInTheDocument();
        expect(screen.queryByLabelText('Team')).toBeNull();
    });

    it('shows no Remove or role picker on a team row, even for an admin', async () => {
        const viaTeam = { ...member(cat, 'member'), team_id: 't1' };
        mount(makeUser({ id: 'u-admin', org_role: 'admin' }), [viaTeam], [bob, cat], makeProject({ team_id: 't1', team_name: 'Platform' }));
        const row = await screen.findByTestId('team-member-row-cat@x.io');
        expect(within(row).queryByRole('button', { name: 'Remove' })).toBeNull();
        expect(within(row).queryByRole('combobox')).toBeNull();
        // Still addable directly, to raise their role here.
        await userEvent.click(screen.getByLabelText('Person'));
        expect(await screen.findByRole('option', { name: /Cat/ })).toBeInTheDocument();
    });

    it('org admin toggles Allow shared runners', async () => {
        const update = vi.spyOn(api.projects, 'update');
        server.use(http.patch(`${BASE}/projects/p1`, () => HttpResponse.json(makeProject({ shared_runners: true }))));
        mount(makeUser({ id: 'u-admin', org_role: 'admin' }), []);
        const toggle = await screen.findByRole('switch', { name: 'Allow shared runners' });
        expect(toggle).not.toBeChecked();
        expect(screen.getByText(/That machine then receives only the secrets this project’s setup scripts use/)).toBeInTheDocument();
        await userEvent.click(toggle);
        await waitFor(() => expect(update).toHaveBeenCalledWith('p1', { shared_runners: true }));
        update.mockRestore();
    });

    it('a project admin who is not an org admin sees no switch; sees the sentence only when on', async () => {
        const off = mount(bob, [member(bob, 'admin')]);
        expect(await screen.findByRole('button', { name: 'Add member' })).toBeInTheDocument();
        expect(screen.queryByRole('switch', { name: 'Allow shared runners' })).toBeNull();
        expect(screen.queryByText('Shared runners may run this project’s Tasks.')).toBeNull();
        off.unmount();
        mount(bob, [member(bob, 'admin')], [bob, cat], makeProject({ shared_runners: true }));
        expect(await screen.findByText('Shared runners may run this project’s Tasks.')).toBeInTheDocument();
        expect(screen.queryByRole('switch', { name: 'Allow shared runners' })).toBeNull();
    });
});
