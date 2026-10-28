import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';
import type * as Recharts from 'recharts';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { workflowsFixture } from '../../test-utils/analyticsFixtures.js';
import { WorkflowsTab } from './WorkflowsTab.js';

// jsdom has no layout, so ResponsiveContainer measures 0×0 and draws nothing:
// give the chart a fixed size. The hover tooltip never opens without a pointer
// either, so render its content for each hover state it can be handed.
vi.mock('recharts', async (importOriginal) => {
    const actual = await importOriginal<typeof Recharts>();
    const dot = { payload: { name: 'Coder', cost: 1, applied: 89, steps: 9 } };
    return {
        ...actual,
        ResponsiveContainer: ({ children }: { children: ReactNode }) =>
            isValidElement(children) ? cloneElement(children as ReactElement<{ width: number; height: number }>, { width: 400, height: 240 }) : null,
        Tooltip: ({ content }: { content?: ReactElement<{ active?: boolean; payload?: unknown[] }> }) =>
            content ? (
                <foreignObject>
                    {cloneElement(content, { active: false })}
                    {cloneElement(content, { active: true, payload: [] })}
                    {cloneElement(content, { active: true, payload: [dot] })}
                </foreignObject>
            ) : null,
    };
});

const BASE = 'http://localhost:3000/api';

function Where() {
    const loc = useLocation();
    return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

describe('WorkflowsTab', () => {
    it('says why when workflow analytics fail to load', async () => {
        server.use(http.get(`${BASE}/analytics/workflows`, () => HttpResponse.json({ error: 'boom' }, { status: 500 })));
        renderWithProviders(<WorkflowsTab window="month" />);
        expect(await screen.findByRole('alert')).toHaveTextContent(/Could not load workflow analytics/);
    });

    it('plots agents on a percent axis, explains the hovered dot, and dashes an unpriced agent', async () => {
        const w = workflowsFixture();
        server.use(
            http.get(`${BASE}/analytics/workflows`, () =>
                HttpResponse.json({
                    ...w,
                    by_workflow: [{ ...w.by_workflow[0]!, runs: 1 }],
                    agents: [...w.agents, { ...w.agents[1]!, agent_id: 'a-free', name: 'Free agent', per_step_usd: null }],
                })
            )
        );
        renderWithProviders(<WorkflowsTab window="month" />);
        expect(await screen.findByText('$1.00 a step · 89% applied first time · 9 steps')).toBeInTheDocument();
        // Only the active hover with a dot draws a tooltip.
        expect(screen.getAllByText(/a step ·/)).toHaveLength(1);
        expect(screen.getByText('100%')).toBeInTheDocument();
        expect(screen.getByText('1 run')).toBeInTheDocument();
        const free = screen.getByText('Free agent').closest('tr') as HTMLElement;
        expect(within(free).getByText('—')).toBeInTheDocument();
    });

    it('reads empty for a window with no runs, checks, parks or agents', async () => {
        server.use(
            http.get(`${BASE}/analytics/workflows`, () =>
                HttpResponse.json(
                    workflowsFixture({
                        runs: { total: 0, completed: 0, cancelled: 0, error: 0, waiting_for_owner: 0, running: 0, success_rate: null },
                        gates: { pass: 0, fail: 0, unavailable: 0, needs_review: 0, pass_rate: null },
                        park_reasons: [],
                        by_workflow: [],
                        agents: [],
                    })
                )
            )
        );
        renderWithProviders(<WorkflowsTab window="month" />);
        expect(await screen.findByText('No workflow runs in this window')).toBeInTheDocument();
        expect(screen.getByText('No checks ran in this window')).toBeInTheDocument();
        expect(screen.getByText('No parks in this window')).toBeInTheDocument();
        expect(screen.getByText('No run cost in this window')).toBeInTheDocument();
        expect(screen.getByText('No workflow ran in this window.')).toBeInTheDocument();
        expect(screen.getByText('No agent took a workflow step in this window.')).toBeInTheDocument();
    });

    it('opens a workflow from its row', async () => {
        server.use(http.get(`${BASE}/analytics/workflows`, () => HttpResponse.json(workflowsFixture())));
        const user = userEvent.setup();
        renderWithProviders(
            <Routes>
                <Route path="/analytics" element={<WorkflowsTab window="month" />} />
                <Route path="*" element={<Where />} />
            </Routes>,
            { initialEntries: ['/analytics'] }
        );
        await user.click((await screen.findByRole('cell', { name: 'Delivery' })).closest('tr') as HTMLElement);
        expect(screen.getByTestId('where')).toHaveTextContent('/workflows/wf-d');
    });

    it('opens an agent’s Performance tab from its row', async () => {
        server.use(http.get(`${BASE}/analytics/workflows`, () => HttpResponse.json(workflowsFixture())));
        const user = userEvent.setup();
        renderWithProviders(
            <Routes>
                <Route path="/analytics" element={<WorkflowsTab window="month" />} />
                <Route path="*" element={<Where />} />
            </Routes>,
            { initialEntries: ['/analytics'] }
        );
        await user.click((await screen.findByRole('cell', { name: /Anna Reviewer/ })).closest('tr') as HTMLElement);
        expect(screen.getByTestId('where')).toHaveTextContent('/agents/a-anna?tab=performance');
    });
});
