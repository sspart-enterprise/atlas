// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { AnalyticsProject } from './AnalyticsProject.js';

const BASE = 'http://localhost:3000/api';

const project = {
    project: { id: 'p1', name: 'Atlas' },
    summary: {
        run_count: 2,
        total_cost_usd: 3,
        input_tokens: 10,
        output_tokens: 5,
        cache_read_tokens: 0,
        first_run_at: '2026-01-01T00:00:00.000Z',
        last_run_at: '2026-06-01T00:00:00.000Z',
    },
    byKind: [
        { type: 'sub_task', total_cost_usd: 2, item_count: 2 },
        { type: 'task', total_cost_usd: 1, item_count: 1 },
        { type: 'custom', total_cost_usd: 0.5, item_count: 1 },
    ],
    topTasks: [
        {
            id: 'ATL-1',
            title: 'Only child',
            totals: { run_count: 2, total_cost_usd: 3 },
            descendant_count: 1,
            last_run_at: null,
        },
    ],
    task_count: 1,
    totals: { run_count: 2, total_cost_usd: 3, input_tokens: 10, output_tokens: 5, cache_read_tokens: 0 },
};

describe('AnalyticsProject cost-by-kind chart', () => {
    it('labels slices by item type, falling back to the raw type', async () => {
        server.use(http.get(`${BASE}/analytics/project/p1`, () => HttpResponse.json(project)));
        renderWithProviders(
            <Routes>
                <Route path="/analytics/project/:projectId" element={<AnalyticsProject />} />
            </Routes>,
            { initialEntries: ['/analytics/project/p1'] }
        );
        // A Task with one sub-task says so in the singular.
        expect(await screen.findByText('1 sub-task')).toBeInTheDocument();

        // A chart is a picture; its data table carries the same labels for a screen reader.
        const table = screen.getByRole('table', { name: 'Cost by item type' });
        expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Sub-task', 'Task', 'custom']);
    });
});
