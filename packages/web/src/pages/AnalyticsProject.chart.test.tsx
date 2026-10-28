import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import type * as Recharts from 'recharts';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { AnalyticsProject } from './AnalyticsProject.js';

// The pie's hover tooltip and legend only format text once recharts lays the
// chart out, which jsdom can't do. Capture the formatters the page hands them
// and check the words they produce.
type TooltipFormatter = (value: unknown, name: unknown, p: { payload?: { type?: string } }) => [string, string];
type LegendFormatter = (t: string) => string;
const captured = vi.hoisted(() => ({ tooltip: null as unknown, legend: null as unknown }));

vi.mock('recharts', async (importOriginal) => {
    const actual = await importOriginal<typeof Recharts>();
    return {
        ...actual,
        ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
        PieChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
        Pie: () => null,
        Cell: () => null,
        Tooltip: ({ formatter }: { formatter?: unknown }) => {
            captured.tooltip = formatter;
            return null;
        },
        Legend: ({ formatter }: { formatter?: unknown }) => {
            captured.legend = formatter;
            return null;
        },
    };
});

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
    it('labels pie slices and legend entries by item type, falling back to the raw type', async () => {
        server.use(http.get(`${BASE}/analytics/project/p1`, () => HttpResponse.json(project)));
        renderWithProviders(
            <Routes>
                <Route path="/analytics/project/:projectId" element={<AnalyticsProject />} />
            </Routes>,
            { initialEntries: ['/analytics/project/p1'] }
        );
        // A Task with one sub-task says so in the singular.
        expect(await screen.findByText('1 sub-task')).toBeInTheDocument();

        const tooltip = captured.tooltip as TooltipFormatter;
        expect(tooltip(2, 'x', { payload: { type: 'sub_task' } })).toEqual(['$2.00', 'Sub-task']);
        expect(tooltip(1, 'x', { payload: { type: 'custom' } })).toEqual(['$1.00', 'custom']);
        expect(tooltip(undefined, 'x', {})).toEqual(['$0.00', '']);

        const legend = captured.legend as LegendFormatter;
        expect(legend('task')).toBe('Task');
        expect(legend('custom')).toBe('custom');
    });
});
