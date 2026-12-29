// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import type { IWorkflowGraph } from '@atlas/shared';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeAgent } from '../../test-utils/factories.js';
import { makeRunDetail } from '../../test-utils/workflowFixtures.js';
import { LivePipelines, elapsed } from './LivePipelines.js';

const run = (overrides: Parameters<typeof makeRunDetail>[0] = {}) => ({
    ...makeRunDetail(overrides),
    workflow_name: 'Development',
});

describe('elapsed', () => {
    it('reads minutes, then hours and minutes', () => {
        const now = Date.parse('2026-10-14T12:00:00Z');
        expect(elapsed('2026-10-14T11:59:30Z', now)).toBe('just started');
        expect(elapsed('2026-10-14T11:48:00Z', now)).toBe('12m');
        expect(elapsed('2026-10-14T10:17:00Z', now)).toBe('1h 43m');
    });
});

describe('LivePipelines', () => {
    it('shows the idle line when nothing runs, also for an older API without pipelines', () => {
        renderWithProviders(<LivePipelines pipelines={undefined} agents={[]} />);
        expect(screen.getByText('Nothing is running.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open queue' })).toHaveAttribute('href', '/queue');
        expect(screen.queryByText(/Up next/)).not.toBeInTheDocument();
    });

    it('draws a running task at its current step and links to the run', () => {
        renderWithProviders(
            <LivePipelines
                pipelines={{
                    runs: [run({ current_node_id: 'review' })],
                    queued: [{ workflow_id: 'wf-1', workflow_name: 'Development', count: 2 }],
                    unassigned: 0,
                }}
                agents={[]}
            />
        );
        expect(screen.getByRole('link', { name: 'Add login' })).toHaveAttribute(
            'href',
            '/workflows/wf-1/runs/wfr-1'
        );
        expect(screen.getByRole('img', { name: 'Step 2 of 2: Reviewer' })).toBeInTheDocument();
        expect(screen.getByText('1 task')).toBeInTheDocument();
        expect(screen.getByText(/Up next:/)).toHaveTextContent('Up next: 2 in Development.');
    });

    it('flags a run parked on the Owner with its reason', () => {
        renderWithProviders(
            <LivePipelines
                pipelines={{
                    runs: [
                        run({
                            status: 'waiting_for_owner',
                            parked_node_id: 'coder',
                            park_reason: 'Which store?',
                        }),
                    ],
                    queued: [],
                    unassigned: 1,
                }}
                agents={[]}
            />
        );
        expect(screen.getByText(/Needs you: Which store\?/)).toBeInTheDocument();
        expect(screen.getByRole('img', { name: 'Step 1 of 2: Coder' })).toBeInTheDocument();
        expect(screen.getByText('1 task has no workflow.')).toBeInTheDocument();
    });

    it('says starting up when the current step cannot be placed', () => {
        renderWithProviders(
            <LivePipelines
                pipelines={{
                    runs: [run({ current_node_id: 'nowhere' })],
                    queued: [],
                    unassigned: 0,
                }}
                agents={[]}
            />
        );
        expect(screen.getAllByText('Starting up').length).toBeGreaterThan(0);
    });

    describe('a busier board', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        const p = { x: 0, y: 0 };
        // Start → Coder → Lint → End, with Lint ─fail→ Fixer → Lint.
        const withDetour: IWorkflowGraph = {
            nodes: [
                { id: 'start', type: 'start', position: p },
                { id: 'coder', type: 'agent', agent_id: 'agent-coder', position: p },
                { id: 'lint', type: 'script', label: 'Lint', position: p },
                { id: 'fixer', type: 'agent', agent_id: 'agent-fixer', position: p },
                { id: 'end', type: 'end', position: p },
            ],
            edges: [
                { id: '1', source: 'start', target: 'coder', kind: 'pass' },
                { id: '2', source: 'coder', target: 'lint', kind: 'pass' },
                { id: '3', source: 'lint', target: 'end', kind: 'pass' },
                { id: '4', source: 'lint', target: 'fixer', kind: 'fail' },
                { id: '5', source: 'fixer', target: 'lint', kind: 'pass' },
            ],
        };
        // Thirteen script steps in a row: longer than the board names in full.
        const ids = Array.from({ length: 13 }, (_, i) => `s${i + 1}`);
        const long: IWorkflowGraph = {
            nodes: [
                { id: 'start', type: 'start', position: p },
                ...ids.map((id) => ({ id, type: 'script' as const, label: id.toUpperCase(), position: p })),
                { id: 'end', type: 'end', position: p },
            ],
            edges: ['start', ...ids].map((source, i) => ({
                id: `e${i}`,
                source,
                target: ids[i] ?? 'end',
                kind: 'pass' as const,
            })),
        };

        it('names detours, retries, untitled runs, long lines and every queue', () => {
            vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
            vi.setSystemTime(Date.parse('2026-10-14T12:00:00Z'));
            renderWithProviders(
                <LivePipelines
                    pipelines={{
                        runs: [
                            run({
                                id: 'wfr-a',
                                status: 'waiting_for_owner',
                                graph_snapshot: withDetour,
                                current_node_id: 'fixer',
                                item_title: null,
                                loop_count: 1,
                                started_at: '2026-10-14T11:59:45Z',
                            }),
                            run({
                                id: 'wfr-b',
                                graph_snapshot: long,
                                current_node_id: 's7',
                                loop_count: 2,
                                item_title: 'Long haul',
                            }),
                        ],
                        queued: [
                            { workflow_id: 'wf-1', workflow_name: 'Development', count: 2 },
                            { workflow_id: 'wf-2', workflow_name: 'Hotfix', count: 1 },
                        ],
                        unassigned: 3,
                    }}
                    agents={[makeAgent({ id: 'agent-fixer', name: 'Lint Fixer' })]}
                />
            );
            expect(screen.getByText('2 tasks')).toBeInTheDocument();
            // No item title: the run is named by its workflow.
            expect(screen.getByRole('link', { name: 'Development' })).toHaveAttribute(
                'href',
                '/workflows/wf-1/runs/wfr-a'
            );
            expect(screen.getByRole('img', { name: 'Step 2 of 2: Lint, fixing with Lint Fixer' })).toBeInTheDocument();
            expect(screen.getByText('Fixing with Lint Fixer, then back to Lint')).toBeInTheDocument();
            expect(screen.getByText(/, 1 retry/)).toHaveTextContent(/Needs you$/);
            expect(screen.getByText(/, 2 retries/)).toBeInTheDocument();
            expect(screen.getByRole('img', { name: 'Step 7 of 13: S7' })).toBeInTheDocument();
            expect(screen.getByText(/Up next:/)).toHaveTextContent(
                'Up next: 2 in Development, 1 in Hotfix. 3 tasks have no workflow.'
            );

            // The clock ticks every 30 s, so elapsed times keep moving.
            expect(screen.getByText('just started')).toBeInTheDocument();
            act(() => {
                vi.advanceTimersByTime(60_000);
            });
            expect(screen.getByText('1m')).toBeInTheDocument();
        });
    });
});

