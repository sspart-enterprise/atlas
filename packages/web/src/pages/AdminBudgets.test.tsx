// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IBudget } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../test-setup.js';
import { renderWithProviders, rowAction } from '../test-utils/renderWithProviders.js';
import { makeProject, makeUser } from '../test-utils/factories.js';
import { AdminBudgets } from './AdminBudgets.js';

const BASE = 'http://localhost:3000/api';

const me = makeUser({ id: 'u-admin', org_role: 'admin', display_name: 'Ada Admin' });
const ann = makeUser({ id: 'u-ann', org_role: 'member', display_name: 'Ann' });
const budget = (o: Partial<IBudget>): IBudget => ({ id: 1, scope: 'org', scope_id: null, monthly_usd: 100, spent_usd: 10, updated_at: '2026-11-01T00:00:00Z', ...o });

function mount(budgets: IBudget[], sent: unknown[] = []) {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
        http.get(`${BASE}/admin/users`, () => HttpResponse.json([me, ann])),
        http.get(`${BASE}/projects`, () => HttpResponse.json([makeProject({ id: 'p1', name: 'Apollo' })])),
        http.get(`${BASE}/budgets`, () => HttpResponse.json(budgets)),
        http.put(`${BASE}/budgets`, async ({ request }) => {
            sent.push(await request.json());
            return new HttpResponse(null, { status: 204 });
        }),
    );
    return renderWithProviders(<><AdminBudgets /><SspartToaster /></>, { initialEntries: ['/admin/budgets'] });
}

describe('AdminBudgets', () => {
    it('renders a row per budget, Organisation first, and flags one over its cap', async () => {
        mount([
            budget({}),
            budget({ id: 2, scope: 'project', scope_id: 'p1', monthly_usd: 50, spent_usd: 60 }),
            budget({ id: 3, scope: 'user', scope_id: 'u-ann', monthly_usd: 5, spent_usd: 1 }),
        ]);
        const table = await screen.findByRole('table', { name: 'Budgets' });
        const rows = within(table).getAllByRole('row').slice(1);
        expect(rows.map((r) => within(r).getAllByRole('cell')[0]!.textContent)).toEqual(['Organisation', 'Project · Apollo', 'User · Ann']);
        expect(within(rows[0]!).getByText('$100.00')).toBeInTheDocument();
        expect(within(rows[0]!).queryByText('Over budget')).toBeNull();
        expect(within(rows[1]!).getByText('Over budget')).toBeInTheDocument();
        expect(within(rows[1]!).getByText(/\$60\.00 · 120%/)).toBeInTheDocument();
    });

    // W11 Task 14 (c0f2c579): the empty state has its own Add budget action.
    it('shows the empty state, whose Add budget opens the dialog', async () => {
        mount([]);
        expect(await screen.findByText('No budgets yet')).toBeInTheDocument();
        expect(
            screen.getByText('Spend is not capped. Set an org, project or person budget to stop new work at a monthly limit.')
        ).toBeInTheDocument();
        const adds = screen.getAllByRole('button', { name: 'Add budget' });
        expect(adds).toHaveLength(2);
        await userEvent.click(adds[1]!);
        expect(await screen.findByRole('dialog', { name: 'Add budget' })).toBeInTheDocument();
    });

    it('adds a project budget; Save waits for a positive amount and a target', async () => {
        const sent: unknown[] = [];
        mount([], sent);
        await userEvent.click((await screen.findAllByRole('button', { name: 'Add budget' }))[0]!);
        const dialog = await screen.findByRole('dialog', { name: 'Add budget' });
        const save = within(dialog).getByRole('button', { name: 'Save' });
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'For' }));
        await userEvent.click(screen.getByRole('option', { name: 'Project' }));
        const amount = within(dialog).getByRole('spinbutton', { name: 'Monthly budget (USD)' });
        await userEvent.type(amount, '250');
        expect(save).toBeDisabled();
        await userEvent.click(within(dialog).getByRole('combobox', { name: 'Project' }));
        await userEvent.click(screen.getByRole('option', { name: 'Apollo' }));
        expect(save).toBeEnabled();
        await userEvent.clear(amount);
        expect(save).toBeDisabled();
        await userEvent.type(amount, '0');
        expect(save).toBeDisabled();
        await userEvent.clear(amount);
        await userEvent.type(amount, '250');
        await userEvent.click(save);
        await waitFor(() => expect(sent).toEqual([{ scope: 'project', scope_id: 'p1', monthly_usd: 250 }]));
        expect(await screen.findByText('Budget saved')).toBeInTheDocument();
    });

    it('shows an API refusal inside the dialog', async () => {
        mount([]);
        server.use(http.put(`${BASE}/budgets`, () => HttpResponse.json({ error: 'User not found', kind: 'not_found' }, { status: 404 })));
        await userEvent.click((await screen.findAllByRole('button', { name: 'Add budget' }))[0]!);
        const dialog = await screen.findByRole('dialog', { name: 'Add budget' });
        await userEvent.type(within(dialog).getByRole('spinbutton', { name: 'Monthly budget (USD)' }), '5');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByText('User not found')).toBeInTheDocument();
    });

    it('Remove sends monthly_usd: null', async () => {
        const sent: unknown[] = [];
        mount([budget({ id: 3, scope: 'user', scope_id: 'u-ann', monthly_usd: 5 })], sent);
        const table = await screen.findByRole('table', { name: 'Budgets' });
        await rowAction((await within(table).findAllByRole('row'))[1]!, 'Remove');
        await waitFor(() => expect(sent).toEqual([{ scope: 'user', scope_id: 'u-ann', monthly_usd: null }]));
        expect(await screen.findByText('Budget removed')).toBeInTheDocument();
    });

    it('a failed Remove says so', async () => {
        mount([budget({ id: 3, scope: 'user', scope_id: 'u-ann', monthly_usd: 5 })]);
        server.use(http.put(`${BASE}/budgets`, () => HttpResponse.json({ error: 'Budget changed, try again', kind: 'conflict' }, { status: 409 })));
        const table = await screen.findByRole('table', { name: 'Budgets' });
        await rowAction((await within(table).findAllByRole('row'))[1]!, 'Remove');
        expect(await screen.findByText('Could not remove the budget')).toBeInTheDocument();
        expect(screen.getByText('Budget changed, try again')).toBeInTheDocument();
    });

    it('edits with the target locked', async () => {
        const sent: unknown[] = [];
        mount([budget({})], sent);
        const table = await screen.findByRole('table', { name: 'Budgets' });
        await rowAction((await within(table).findAllByRole('row'))[1]!, 'Edit');
        const dialog = await screen.findByRole('dialog', { name: 'Edit budget' });
        expect(within(dialog).getByRole('combobox', { name: 'For' })).toHaveAttribute('aria-disabled', 'true');
        const amount = within(dialog).getByRole('spinbutton', { name: 'Monthly budget (USD)' });
        expect(amount).toHaveValue(100);
        await userEvent.clear(amount);
        await userEvent.type(amount, '120');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toEqual([{ scope: 'org', scope_id: null, monthly_usd: 120 }]));
    });
});
