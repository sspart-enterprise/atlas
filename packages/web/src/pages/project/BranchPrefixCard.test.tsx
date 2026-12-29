// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeProject } from '../../test-utils/factories.js';
import { BranchPrefixCard } from './BranchPrefixCard.js';

const BASE = 'http://localhost:3000/api';

describe('BranchPrefixCard', () => {
    it('shows the current prefix with a preview and saves a new one with PATCH', async () => {
        const bodies: unknown[] = [];
        server.use(
            http.patch(`${BASE}/projects/p1`, async ({ request }) => {
                const body = (await request.json()) as { branch_prefix: string };
                bodies.push(body);
                return HttpResponse.json(makeProject({ branch_prefix: body.branch_prefix }));
            })
        );
        renderWithProviders(<BranchPrefixCard project={makeProject()} />);
        const input = screen.getByRole('textbox', { name: 'Branch prefix' });
        const save = screen.getByRole('button', { name: 'Save' });
        expect(input).toHaveValue('atlas');
        expect(screen.getByText('atlas/wf/ATL-12')).toBeInTheDocument();
        expect(save).toBeDisabled();

        fireEvent.change(input, { target: { value: 'acme' } });
        expect(screen.getByText('acme/wf/ATL-12')).toBeInTheDocument();
        fireEvent.click(save);
        await waitFor(() => expect(bodies).toEqual([{ branch_prefix: 'acme' }]));
    });

    it('refuses a prefix git or the server would reject, without calling the API', () => {
        renderWithProviders(<BranchPrefixCard project={makeProject()} />);
        const input = screen.getByRole('textbox', { name: 'Branch prefix' });
        for (const bad of ['Acme', 'a/b', '-x']) {
            fireEvent.change(input, { target: { value: bad } });
            expect(screen.getByText(/no slash/)).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        }
    });

    it('surfaces the API refusal instead of pretending it saved', async () => {
        server.use(
            http.patch(`${BASE}/projects/p1`, () =>
                HttpResponse.json({ error: 'Not allowed' }, { status: 403 })
            )
        );
        renderWithProviders(<BranchPrefixCard project={makeProject()} />);
        fireEvent.change(screen.getByRole('textbox', { name: 'Branch prefix' }), {
            target: { value: 'acme' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText(/Not allowed/)).toBeInTheDocument();
    });
});
