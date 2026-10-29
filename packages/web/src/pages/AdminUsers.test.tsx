import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminUsers } from './AdminUsers.js';
import { AdminAudit } from './AdminAudit.js';

const BASE = 'http://localhost:3000/api';

const me = makeUser({ id: 'u-admin', org_role: 'admin', display_name: 'Ada Admin', email: 'ada@x.io' });
const bob = makeUser({ id: 'u-bob', org_role: 'member', display_name: 'Bob Member', email: 'bob@x.io' });

function renderUsers(role: 'admin' | 'member' = 'admin') {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json({ ...me, org_role: role })),
        http.get(`${BASE}/admin/users`, () => HttpResponse.json([me, bob])),
        http.get(`${BASE}/license`, () => HttpResponse.json({ banner: null, read_only: false, expires_at: null, grace_ends_at: null, detail: null })),
    );
    return renderWithProviders(<AdminUsers />, { initialEntries: ['/admin/users'] });
}

describe('AdminUsers', () => {
    it('lists everyone and deactivates someone else, never yourself', async () => {
        let sent: unknown = null;
        server.use(
            http.patch(`${BASE}/admin/users/u-bob`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json({ ...bob, status: 'deactivated' });
            }),
        );
        renderUsers();
        const bobRow = await screen.findByTestId('user-row-bob@x.io');
        expect(within(screen.getByTestId('user-row-ada@x.io')).queryByRole('button', { name: 'Deactivate' })).toBeNull();
        await userEvent.click(within(bobRow).getByRole('button', { name: 'Deactivate' }));
        await waitFor(() => expect(sent).toEqual({ status: 'deactivated' }));
    });

    it('sets who someone reports to', async () => {
        const sent: unknown[] = [];
        server.use(
            http.patch(`${BASE}/admin/users/u-bob`, async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json(bob);
            }),
        );
        renderUsers();
        const bobRow = await screen.findByTestId('user-row-bob@x.io');
        const reportsTo = () => within(bobRow).getAllByRole('combobox')[1]!;
        await userEvent.click(reportsTo());
        // Nobody reports to themselves: Bob is not offered for Bob.
        expect(screen.queryByRole('option', { name: 'Bob Member' })).toBeNull();
        await userEvent.click(screen.getByRole('option', { name: 'Ada Admin' }));
        await waitFor(() => expect(sent).toEqual([{ manager_id: 'u-admin' }]));
    });

    it('adds a person and shows the server refusal (no seat)', async () => {
        server.use(
            http.post(`${BASE}/admin/users`, () =>
                HttpResponse.json({ error: 'No seat available: deactivate someone or add seats to the licence', kind: 'conflict' }, { status: 409 }),
            ),
        );
        renderUsers();
        await userEvent.click(await screen.findByRole('button', { name: 'Add user' }));
        const dialog = screen.getByRole('dialog');
        await userEvent.type(within(dialog).getByLabelText(/Email/), 'new@x.io');
        await userEvent.type(within(dialog).getByLabelText(/^Name/), 'Newcomer');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add user' }));
        expect(await within(dialog).findByText(/No seat available/)).toBeInTheDocument();
    });

    it('is Not found for a member', async () => {
        renderUsers('member');
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByRole('table', { name: 'Users' })).toBeNull();
    });
});

describe('AdminAudit', () => {
    it('shows entries with the actor by name', async () => {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/admin/users`, () => HttpResponse.json([me, bob])),
            http.get(`${BASE}/admin/audit`, () =>
                HttpResponse.json({
                    entries: [
                        {
                            id: '1',
                            user_id: 'u-admin',
                            runner_id: null,
                            action: 'member.add',
                            target_type: 'project',
                            target_id: 'p1',
                            detail: { user_id: 'u-bob', role: 'viewer' },
                            ip: null,
                            created_at: '2026-10-27T10:00:00.000Z',
                        },
                    ],
                    next_before: null,
                }),
            ),
        );
        renderWithProviders(<AdminAudit />, { initialEntries: ['/admin/audit'] });
        expect(await screen.findByRole('cell', { name: 'member.add' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: 'Ada Admin' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: 'project p1' })).toBeInTheDocument();
    });

    it('pages older entries with Load more until the last page', async () => {
        const entry = (id: string, action: string, created_at: string) => ({
            id, user_id: null, runner_id: null, action, target_type: null, target_id: null, detail: {}, ip: null, created_at,
        });
        const befores: (string | null)[] = [];
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/admin/users`, () => HttpResponse.json([me])),
            http.get(`${BASE}/admin/audit`, ({ request }) => {
                const before = new URL(request.url).searchParams.get('before');
                befores.push(before);
                return HttpResponse.json(
                    before
                        ? { entries: [entry('1', 'auth.logout', '2026-10-27T09:00:00.000Z')], next_before: null }
                        : { entries: [entry('2', 'auth.login', '2026-10-27T10:00:00.000Z')], next_before: '2026-10-27T10:00:00.000Z' },
                );
            }),
        );
        renderWithProviders(<AdminAudit />, { initialEntries: ['/admin/audit'] });
        expect(await screen.findByRole('cell', { name: 'auth.login' })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
        expect(await screen.findByRole('cell', { name: 'auth.logout' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: 'auth.login' })).toBeInTheDocument();
        expect(befores).toEqual([null, '2026-10-27T10:00:00.000Z']);
        expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    });
});
