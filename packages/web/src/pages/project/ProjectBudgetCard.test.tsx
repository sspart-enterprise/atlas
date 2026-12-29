// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IBudget } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeUser } from '../../test-utils/factories.js';
import { ProjectBudgetCard } from './ProjectBudgetCard.js';

const BASE = 'http://localhost:3000/api';
const me = makeUser({ id: 'u-me', org_role: 'member' });

function mount(role: 'admin' | 'member', budget: IBudget | null, sent: unknown[] = []) {
    let fetched = 0;
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
        http.get(`${BASE}/projects/p1/members`, () =>
            HttpResponse.json([{ project_id: 'p1', user_id: 'u-me', role, display_name: 'Me', email: 'me@x.io', status: 'active' }]),
        ),
        http.get(`${BASE}/projects/p1/budget`, () => {
            fetched++;
            return HttpResponse.json(budget);
        }),
        http.put(`${BASE}/projects/p1/budget`, async ({ request }) => {
            sent.push(await request.json());
            return new HttpResponse(null, { status: 204 });
        }),
    );
    renderWithProviders(<><ProjectBudgetCard projectId="p1" /><SspartToaster /></>);
    return () => fetched;
}

const existing: IBudget = { id: 1, scope: 'project', scope_id: 'p1', monthly_usd: 25, spent_usd: 3.5, updated_at: '2026-11-01T00:00:00Z' };

describe('ProjectBudgetCard', () => {
    it('is hidden for a project member, and asks for nothing', async () => {
        const fetched = mount('member', existing);
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByText('Monthly budget')).toBeNull();
        expect(fetched()).toBe(0);
    });

    it('an admin saves 40', async () => {
        const sent: unknown[] = [];
        mount('admin', null, sent);
        const field = await screen.findByRole('spinbutton', { name: 'Monthly budget (USD)' });
        const save = screen.getByRole('button', { name: 'Save budget' });
        expect(save).toBeDisabled();
        await userEvent.type(field, '40');
        await userEvent.click(save);
        await waitFor(() => expect(sent).toEqual([{ monthly_usd: 40 }]));
        expect(await screen.findByText('Project budget saved')).toBeInTheDocument();
    });

    it('shows the spend and clearing the field saves null', async () => {
        const sent: unknown[] = [];
        mount('admin', existing, sent);
        expect(await screen.findByText('Spent this month: $3.50')).toBeInTheDocument();
        const field = screen.getByRole('spinbutton', { name: 'Monthly budget (USD)' });
        expect(field).toHaveValue(25);
        await userEvent.clear(field);
        await userEvent.click(screen.getByRole('button', { name: 'Save budget' }));
        await waitFor(() => expect(sent).toEqual([{ monthly_usd: null }]));
    });
});
