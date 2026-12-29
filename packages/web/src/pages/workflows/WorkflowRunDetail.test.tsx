// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { beforeAll, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import type { IWorkflowRunDetail } from '@atlas/shared';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeAgent, makeUser } from '../../test-utils/factories.js';
import { makeRunDetail, makeRunStep, stubReactFlowDom } from '../../test-utils/workflowFixtures.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { WorkflowRunDetail } from './WorkflowRunDetail.js';
import { hasIcon } from '../../test-utils/icons.js';

const BASE = 'http://localhost:3000/api';

beforeAll(stubReactFlowDom);

function mount(run: IWorkflowRunDetail, gates: unknown[] = [], tasks: Array<{ id: string }> = []) {
    server.use(
        http.get(`${BASE}/workflow-runs/${run.id}`, () => HttpResponse.json(run)),
        http.get(`${BASE}/workflow-runs/${run.id}/gate-results`, () => HttpResponse.json(gates)),
        http.get(`${BASE}/workflow-runs/${run.id}/diff`, () =>
            HttpResponse.json({ run_id: run.id, branch: run.branch, repos: [] })
        ),
        http.get(`${BASE}/workflows`, () => HttpResponse.json([])),
        http.get(`${BASE}/agents`, () =>
            HttpResponse.json([makeAgent({ id: 'agent-coder', name: 'Coder' })])
        ),
        http.get(`${BASE}/issues/tree`, () =>
            HttpResponse.json({
                projects: [],
                agents: [],
                tree: [],
                tasks,
            })
        )
    );
    return renderWithProviders(
        <>
            <SspartToaster />
            <Routes>
                <Route path="/workflows/:id/runs/:runId" element={<WorkflowRunDetail />} />
                <Route path="/agents/:id/runs/:runId" element={<div>agent run page</div>} />
            </Routes>
        </>,
        { initialEntries: [`/workflows/${run.workflow_id}/runs/${run.id}`] }
    );
}

describe('WorkflowRunDetail', () => {
    it('highlights nodes by step status and shows the running node', async () => {
        mount(
            makeRunDetail({
                status: 'running',
                current_node_id: 'review',
                steps: [
                    makeRunStep({ id: 'r1', node_id: 'coder', status: 'completed' }),
                    makeRunStep({
                        id: 'r2',
                        node_id: 'review',
                        status: 'completed',
                        agent_id: 'agent-reviewer',
                        agent_name: 'Reviewer',
                    }),
                    makeRunStep({ id: 'r3', node_id: 'coder', status: 'completed' }),
                    makeRunStep({
                        id: 'r4',
                        node_id: 'review',
                        status: 'in_progress',
                        agent_id: 'agent-reviewer',
                        agent_name: 'Reviewer',
                    }),
                ],
            })
        );
        await waitFor(() =>
            expect(screen.getByTestId('wf-node-coder')).toHaveAttribute('data-run-state', 'done')
        );
        expect(screen.getByTestId('wf-node-review')).toHaveAttribute('data-run-state', 'current');
        expect(screen.getByTestId('wf-node-start')).toHaveAttribute('data-run-state', 'done');
        expect(screen.getByTestId('wf-node-end')).toHaveAttribute('data-run-state', '');
        expect(screen.getAllByTestId('node-visits').map((b) => b.textContent)).toEqual([
            '×2',
            '×2',
        ]);
        expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
        expect(screen.queryByText(/Simulated run:/)).not.toBeInTheDocument();
    });

    it('warns when a step was simulated', async () => {
        mount(
            makeRunDetail({
                status: 'running',
                steps: [
                    makeRunStep({
                        id: 'r1',
                        node_id: 'coder',
                        status: 'completed',
                        outcome_summary: 'Simulated run.',
                    }),
                ],
            })
        );
        expect(
            await screen.findByText(/Simulated run: its agent steps did not call a real AI CLI/)
        ).toBeInTheDocument();
    });

    it('shows a step note without its markdown marks', async () => {
        mount(makeRunDetail({ steps: [makeRunStep({ id: 'r1', node_id: 'coder', status: 'completed', outcome_summary: '**What I did** Added `a * b`' })] }));
        expect(await screen.findByText('What I did Added a * b')).toBeInTheDocument();
    });

    it('explains a parked run, offers Resume and resumes it', async () => {
        const user = userEvent.setup();
        const run = makeRunDetail({
            status: 'waiting_for_owner',
            current_node_id: null,
            parked_node_id: 'review',
            steps: [
                makeRunStep({
                    id: 'r1',
                    node_id: 'coder',
                    status: 'error',
                    outcome_kind: null,
                    outcome_summary: null,
                    outcome_reason: 'CLI crashed',
                }),
            ],
        });
        let resumed = false;
        mount(run);
        server.use(
            http.post(`${BASE}/workflow-runs/${run.id}/resume`, () => {
                resumed = true;
                return HttpResponse.json({
                    ...run,
                    status: 'running',
                    parked_node_id: null,
                    current_node_id: 'review',
                });
            })
        );

        expect(await screen.findByText(/Reply on the item to continue/)).toBeInTheDocument();
        expect(screen.getByTestId('wf-node-review')).toHaveAttribute('data-run-state', 'parked');
        expect(screen.getByTestId('wf-node-coder')).toHaveAttribute('data-run-state', 'failed');
        expect(screen.getByText('CLI crashed')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Resume' }));
        await waitFor(() => expect(resumed).toBe(true));
        await waitFor(() =>
            expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument()
        );
    });

    describe('Stop and Resume follow the own-Task rule (hidden, not greyed)', () => {
        const me = makeUser({ id: 'u-me', org_role: 'member' });
        // The members list is asked for only once `me` is known, so once it is
        // served the controls change at most once more: to their final state.
        let rolesServed = false;
        function asProjectRole(role: 'admin' | 'member' | 'viewer') {
            rolesServed = false;
            server.use(
                http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
                http.get(`${BASE}/projects/p1/members`, () => {
                    rolesServed = true;
                    return HttpResponse.json([
                        {
                            project_id: 'p1',
                            user_id: me.id,
                            role,
                            display_name: me.display_name,
                            email: me.email,
                            accent_color: me.accent_color,
                            status: 'active',
                        },
                    ]);
                })
            );
        }
        const parked = (owner: string | null) =>
            makeRunDetail({
                status: 'waiting_for_owner',
                current_node_id: null,
                parked_node_id: 'review',
                item_owner_user_id: owner,
            });

        it.each([
            ['a member sees them on their own Task', 'member', 'u-me', true],
            ['a member sees them on an unowned Task', 'member', null, true],
            ['a member does not see them on someone else’s Task', 'member', 'u-other', false],
            ['a project admin sees them on someone else’s Task', 'admin', 'u-other', true],
            ['a viewer does not see them, even on their own Task', 'viewer', 'u-me', false],
        ] as const)('%s', async (_label, role, owner, shown) => {
            asProjectRole(role);
            mount(parked(owner));
            expect(await screen.findByText(/Reply on the item to continue/)).toBeInTheDocument();
            await waitFor(() => expect(rolesServed).toBe(true));
            if (shown) {
                await waitFor(() =>
                    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
                );
                expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
            } else {
                await waitFor(() =>
                    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
                );
                await new Promise((r) => setTimeout(r, 50));
                expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
                expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
            }
        });
    });

    it('opens the agent run page when a step is clicked', async () => {
        const user = userEvent.setup();
        mount(makeRunDetail());
        await user.click(await screen.findByTestId('wf-step-run-a'));
        expect(await screen.findByText('agent run page')).toBeInTheDocument();
    });

    it('lists the sub-task runs of a Task run and opens one', async () => {
        const user = userEvent.setup();
        const child = {
            ...makeRunDetail({
                id: 'wfr-child',
                workflow_id: 'wf-build',
                item_id: 'ATL-8',
                status: 'completed',
            }),
            item_title: 'Fix typo',
            parent_node_id: 'build',
        };
        mount(makeRunDetail({ children: [child] }));
        const row = await screen.findByTestId('wf-child-wfr-child');
        expect(row).toHaveTextContent('ATL-8');
        expect(row).toHaveTextContent('Fix typo');
        expect(screen.getByText('Sub-tasks · 1 of 1 done')).toBeInTheDocument();
        server.use(
            http.get(`${BASE}/workflow-runs/wfr-child`, () =>
                HttpResponse.json({ ...child, parent_workflow_run_id: 'wfr-1', children: [] })
            )
        );
        await user.click(row);
        expect(await screen.findByRole('link', { name: 'part of the Task run' })).toHaveAttribute(
            'href',
            '/workflows/wf-build/runs/wfr-1'
        );
    });

    it('titles a For-each child by its repo and links back to the For-each run', async () => {
        mount(
            makeRunDetail({
                id: 'wfr-kid',
                item_id: null,
                item_title: null,
                repo_id: 'r-api',
                repo_name: 'api',
                parent_workflow_run_id: 'wfr-1',
                parent_node_id: 'fe',
            })
        );
        expect(await screen.findByRole('heading', { name: 'api' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Project run' })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'part of the For-each run' })).toHaveAttribute(
            'href',
            expect.stringMatching(/\/runs\/wfr-1$/)
        );
        expect(
            screen.queryByRole('link', { name: 'part of the Task run' })
        ).not.toBeInTheDocument();
    });

    describe('for-each panel and variables', () => {
        const kid = (o: Partial<IWorkflowRunDetail> & { repo_id: string }) =>
            (({
                ...makeRunDetail({ id: `k-${o.repo_id}`, workflow_id: 'wf-kid' }),
                parent_workflow_run_id: 'wfr-1',
                ...o
            }) as IWorkflowRunDetail);
        const withForeach = (extra: Partial<IWorkflowRunDetail> = {}) =>
            makeRunDetail({
                current_node_id: 'fe',
                vars: { region: 'eu', ticket: 'ATL-9' },
                foreach: [
                    {
                        node_id: 'fe',
                        total: 3,
                        pending: 1,
                        running: 0,
                        needs_attention: 1,
                        completed: 0,
                        skipped: 1,
                        cancelled: 0,
                        targets: [
                            { repo_id: 'r1', repo_name: 'api' },
                            { repo_id: 'r2', repo_name: 'web' },
                            { repo_id: 'r3', repo_name: 'docs' },
                        ],
                    },
                ],
                repo_children: [
                    kid({
                        repo_id: 'r1',
                        repo_name: 'api',
                        status: 'waiting_for_owner',
                        pr_url: 'https://github.com/o/api/pull/1',
                    }),
                    kid({
                        repo_id: 'r2',
                        repo_name: 'web',
                        status: 'completed',
                        result: 'skipped',
                    }),
                    kid({
                        repo_id: 'r2',
                        repo_name: 'web',
                        status: 'error',
                        superseded_at: ISO_OLD,
                        id: 'old',
                    }),
                ],
                ...extra,
            });
        const ISO_OLD = '2026-01-01T00:00:00.000Z';

        it('a For-each parent with no agent steps of its own does not say nothing has started', async () => {
            mount(withForeach({ steps: [] }));
            expect(await screen.findByTestId('foreach-row-r1')).toBeInTheDocument();
            expect(screen.queryByText('No steps have started yet.')).not.toBeInTheDocument();
            expect(screen.queryByText(/^Steps ·/)).not.toBeInTheDocument();
            // The side panel says where the work is instead of standing empty.
            expect(
                screen.getByText(
                    "This run's work is its repo runs, listed below. Open one for its steps."
                )
            ).toBeInTheDocument();
        });

        it('lists each Condition evaluation with its answer and what it read', async () => {
            mount(
                makeRunDetail({
                    id: 'wfr-cond',
                    steps: [],
                    conditions: [
                        {
                            node_id: 'auto',
                            result: true,
                            detail: 'repo_name != notify | repo_name = "api"',
                            at: '2026-12-09T00:00:01.000Z',
                        },
                        {
                            node_id: 'auto',
                            result: false,
                            detail: 'repo_name != notify | repo_name = "notify"',
                            at: '2026-12-09T00:00:02.000Z',
                        },
                    ],
                })
            );
            expect(await screen.findByText('Conditions · 2')).toBeInTheDocument();
            const rows = screen.getAllByTestId('wf-condition-auto');
            expect(rows[0]).toHaveTextContent('true — took the true (pass) connection');
            expect(rows[0]).toHaveTextContent('repo_name != notify | repo_name = "api"');
            expect(rows[1]).toHaveTextContent('false — took the false (fail) connection');
            expect(screen.queryByText('No steps have started yet.')).not.toBeInTheDocument();
        });

        it('a run of only Script steps lists its checks, not "No steps have started yet."', async () => {
            mount(makeRunDetail({ id: 'wfr-scripts', steps: [] }), [
                {
                    id: 'g1',
                    node_id: 'filter',
                    repo_id: 'r1',
                    repo_name: 'api',
                    script_id: 'filter',
                    verdict: 'fail',
                    exit_code: 1,
                    output_tail: null,
                    created_at: '2026-12-09T00:00:01',
                },
            ]);
            expect(await screen.findByText('Checks · 1')).toBeInTheDocument();
            expect(screen.queryByText('No steps have started yet.')).not.toBeInTheDocument();
        });

        it('renders one row per repo with state badges', async () => {
            mount(withForeach());
            expect(await screen.findByTestId('foreach-row-r1')).toHaveTextContent(
                'needs attention'
            );
            expect(screen.getByTestId('foreach-row-r2')).toHaveTextContent('skipped');
            expect(screen.getByTestId('foreach-row-r3')).toHaveTextContent('pending');
            expect(screen.getAllByTestId(/^foreach-row-/)).toHaveLength(3);
            expect(screen.getByRole('link', { name: 'PR' })).toHaveAttribute(
                'href',
                'https://github.com/o/api/pull/1'
            );
            expect(screen.getAllByRole('link', { name: 'Open run' })[0]).toHaveAttribute(
                'href',
                '/workflows/wf-kid/runs/k-r1'
            );
        });

        it('a stopped batch counts its cancelled repo and says the rest never started', async () => {
            const user = userEvent.setup();
            const stopped = withForeach({ status: 'cancelled' });
            mount({
                ...stopped,
                foreach: [
                    {
                        ...(stopped.foreach[0] as IWorkflowRunDetail['foreach'][number]),
                        needs_attention: 0,
                        skipped: 0,
                        pending: 2,
                        cancelled: 1,
                    },
                ],
                repo_children: [kid({ repo_id: 'r1', repo_name: 'api', status: 'cancelled' })],
            });
            expect(
                await screen.findByText(
                    '0 completed · 0 skipped · 0 running · 0 need attention · 2 not started · 1 cancelled'
                )
            ).toBeInTheDocument();
            expect(screen.getByTestId('foreach-row-r1')).toHaveTextContent('cancelled');
            expect(screen.getByTestId('foreach-row-r3')).toHaveTextContent('not started');
            await user.click(screen.getByRole('tab', { name: 'Cancelled 1' }));
            expect(screen.getAllByTestId(/^foreach-row-/)).toHaveLength(1);
            await user.click(screen.getByRole('tab', { name: 'Not started 2' }));
            expect(screen.getAllByTestId(/^foreach-row-/)).toHaveLength(2);
        });

        it('a live batch with nothing cancelled keeps the short line and no Cancelled tab', async () => {
            mount(withForeach({ status: 'running' }));
            expect(
                await screen.findByText(
                    '0 completed · 1 skipped · 0 running · 1 needs attention · 1 pending'
                )
            ).toBeInTheDocument();
            expect(screen.queryByRole('tab', { name: /^Cancelled/ })).not.toBeInTheDocument();
            expect(screen.getByRole('tab', { name: 'Pending 1' })).toBeInTheDocument();
        });

        it('filters by tab', async () => {
            const user = userEvent.setup();
            mount(withForeach());
            await screen.findByTestId('foreach-row-r1');
            await user.click(screen.getByRole('tab', { name: /^Skipped/ }));
            expect(screen.getAllByTestId(/^foreach-row-/)).toHaveLength(1);
            expect(screen.getByTestId('foreach-row-r2')).toBeInTheDocument();
            await user.click(screen.getByRole('tab', { name: /^Pending/ }));
            expect(screen.getByTestId('foreach-row-r3')).toBeInTheDocument();
            await user.click(screen.getByRole('tab', { name: /^All/ }));
            expect(screen.getAllByTestId(/^foreach-row-/)).toHaveLength(3);
        });

        it('Retry failed and Cancel all waiting call their routes', async () => {
            const user = userEvent.setup();
            const calls: string[] = [];
            server.use(
                http.post(`${BASE}/workflow-runs/wfr-1/foreach/retry-failed`, () => {
                    calls.push('retry');
                    return HttpResponse.json({ started: 1 });
                }),
                http.post(`${BASE}/workflow-runs/wfr-1/foreach/cancel-waiting`, () => {
                    calls.push('cancel');
                    return HttpResponse.json({ cancelled: 1 });
                })
            );
            mount(withForeach());
            await user.click(await screen.findByRole('button', { name: 'Retry failed (1)' }));
            await waitFor(() => expect(calls).toEqual(['retry']));
            await user.click(screen.getByRole('button', { name: 'Cancel all waiting (1)' }));
            await waitFor(() => expect(calls).toEqual(['retry', 'cancel']));
        });

        it('shows an error toast when Retry failed fails', async () => {
            const user = userEvent.setup();
            server.use(
                http.post(`${BASE}/workflow-runs/wfr-1/foreach/retry-failed`, () =>
                    HttpResponse.json({ error: { code: 'x', message: 'nope' } }, { status: 500 })
                )
            );
            mount(withForeach());
            await user.click(await screen.findByRole('button', { name: 'Retry failed (1)' }));
            expect(await screen.findByText('Could not retry failed')).toBeInTheDocument();
        });

        it('shows no buttons when nothing needs them, and lists variables', async () => {
            const user = userEvent.setup();
            const run = withForeach();
            run.foreach[0]!.needs_attention = 0;
            run.repo_children = [];
            mount(run);
            await screen.findByTestId('foreach-row-r1');
            expect(screen.queryByRole('button', { name: /Retry failed/ })).not.toBeInTheDocument();
            expect(
                screen.queryByRole('button', { name: /Cancel all waiting/ })
            ).not.toBeInTheDocument();
            await user.click(screen.getByRole('button', { name: /Variables/ }));
            expect(screen.getByText('region')).toBeInTheDocument();
            expect(screen.getByText('ATL-9')).toBeInTheDocument();
        });

        it('hides the bulk buttons once the run has left the For-each step or ended (M7)', async () => {
            mount(withForeach({ current_node_id: 'review' }));
            await screen.findByTestId('foreach-row-r1');
            expect(screen.queryByRole('button', { name: /Retry failed/ })).not.toBeInTheDocument();
            expect(
                screen.queryByRole('button', { name: /Cancel all waiting/ })
            ).not.toBeInTheDocument();
        });

        it('hides the bulk buttons on a finished run still showing the For-each step (M7)', async () => {
            mount(withForeach({ status: 'error', finished_at: ISO_OLD }));
            await screen.findByTestId('foreach-row-r1');
            expect(screen.queryByRole('button', { name: /Retry failed/ })).not.toBeInTheDocument();
        });

        it('says why pending repos are waiting (I3)', async () => {
            const run = withForeach();
            run.foreach[0]!.waiting_reason = 'No runner can take this now: missing CLI codex.';
            mount(run);
            expect(
                await screen.findByText('Waiting: No runner can take this now: missing CLI codex.')
            ).toBeInTheDocument();
        });

        it('hides Cancel all waiting when no child is waiting, keeping Retry failed', async () => {
            const run = withForeach();
            run.repo_children = [kid({ repo_id: 'r1', repo_name: 'api', status: 'error' })];
            mount(run);
            expect(
                await screen.findByRole('button', { name: 'Retry failed (1)' })
            ).toBeInTheDocument();
            expect(
                screen.queryByRole('button', { name: /Cancel all waiting/ })
            ).not.toBeInTheDocument();
        });

        it('shows no PR link for an unsafe PR address', async () => {
            const run = withForeach();
            run.repo_children = [
                kid({
                    repo_id: 'r1',
                    repo_name: 'api',
                    status: 'completed',
                    pr_url: 'javascript:alert(1)',
                }),
            ];
            mount(run);
            expect(await screen.findByTestId('foreach-row-r1')).toHaveTextContent('completed');
            expect(screen.queryByRole('link', { name: 'PR' })).not.toBeInTheDocument();
            expect(screen.getByRole('link', { name: 'Open run' })).toBeInTheDocument();
        });

        it('takes the latest child of a repo by start time, then id, not by list order (26)', async () => {
            const run = withForeach();
            run.repo_children = [
                kid({
                    repo_id: 'r1',
                    repo_name: 'api',
                    id: 'newer',
                    status: 'running',
                    started_at: '2026-03-02T00:00:00.000Z',
                }),
                kid({
                    repo_id: 'r1',
                    repo_name: 'api',
                    id: 'older',
                    status: 'error',
                    started_at: '2026-03-01T00:00:00.000Z',
                }),
                kid({
                    repo_id: 'r2',
                    repo_name: 'web',
                    id: 'b',
                    status: 'completed',
                    started_at: '2026-03-01T00:00:00.000Z',
                }),
                kid({
                    repo_id: 'r2',
                    repo_name: 'web',
                    id: 'a',
                    status: 'error',
                    started_at: '2026-03-01T00:00:00.000Z',
                }),
            ];
            mount(run);
            expect(await screen.findByTestId('foreach-row-r1')).toHaveTextContent('running');
            expect(screen.getByTestId('foreach-row-r2')).toHaveTextContent('completed');
        });

        it('counts in the singular for one repo', async () => {
            const run = withForeach();
            run.foreach[0] = {
                ...run.foreach[0]!,
                total: 1,
                pending: 0,
                skipped: 0,
                needs_attention: 1,
                targets: [{ repo_id: 'r1', repo_name: 'api' }],
            };
            mount(run);
            expect(await screen.findByText(/· 1 repo$/)).toBeInTheDocument();
            expect(screen.getByText(/1 needs attention/)).toBeInTheDocument();
        });

        it('badges a cancelled child', async () => {
            mount(
                withForeach({
                    repo_children: [kid({ repo_id: 'r3', repo_name: 'docs', status: 'cancelled' })],
                })
            );
            expect(await screen.findByTestId('foreach-row-r3')).toHaveTextContent('cancelled');
        });

        it('hides the panel and variables when empty', async () => {
            mount(makeRunDetail());
            await screen.findByText('Steps · 1');
            expect(screen.queryByRole('button', { name: /Variables/ })).not.toBeInTheDocument();
            expect(screen.queryByRole('tab')).not.toBeInTheDocument();
        });
    });

    // Gate nodes spawn no agent, so they have no `agent_runs` row and never
    // appeared on this page. The Owner therefore could not see why a gate
    // passed — or that it had not run at all.
    describe('gate verdicts', () => {
        it('lists each gate with its script id and verdict', async () => {
            mount(makeRunDetail({ id: 'r1', workflow_id: 'w1' }), [
                {
                    id: '1',
                    node_id: 'gate-hygiene',
                    repo_id: null,
                    repo_name: null,
                    script_id: 'gate-hygiene',
                    verdict: 'pass',
                    exit_code: null,
                    output_tail: null,
                    created_at: '2026-09-24T00:00:01',
                },
                {
                    id: '2',
                    node_id: 'gate-perf',
                    repo_id: null,
                    repo_name: null,
                    script_id: 'gate-perf',
                    verdict: 'pass',
                    exit_code: null,
                    output_tail: 'gate-perf: within budget',
                    created_at: '2026-09-24T00:00:02',
                },
            ]);
            expect(await screen.findByText('gate-hygiene')).toBeInTheDocument();
            expect(screen.getByText('gate-perf')).toBeInTheDocument();
            expect(screen.getAllByText('passed').length).toBeGreaterThan(0);
        });

        // The reason this section exists. `gate-visual` reported a pass on the
        // one golden-set fixture built to exercise it, because a skip and a
        // pass were the same verdict. They must never read alike again.
        it('shows a skip as skipped, not as passed, and gives the reason', async () => {
            mount(makeRunDetail({ id: 'r1', workflow_id: 'w1' }), [
                {
                    id: '3',
                    node_id: 'gate-visual',
                    repo_id: null,
                    repo_name: null,
                    script_id: 'gate-visual',
                    verdict: 'skipped',
                    exit_code: null,
                    output_tail: 'gate-visual: skipped - no UI files changed and no markup added',
                    created_at: '2026-09-24T00:00:03',
                },
            ]);
            expect(await screen.findByText('skipped')).toBeInTheDocument();
            expect(screen.queryByText('passed')).not.toBeInTheDocument();
            expect(
                screen.getByText(/skipped - no UI files changed and no markup added/)
            ).toBeInTheDocument();
        });

        it('counts the skips in the section header', async () => {
            mount(makeRunDetail({ id: 'r1', workflow_id: 'w1' }), [
                {
                    id: '4',
                    node_id: 'gate-hygiene',
                    repo_id: null,
                    repo_name: null,
                    script_id: 'gate-hygiene',
                    verdict: 'pass',
                    exit_code: null,
                    output_tail: null,
                    created_at: '2026-09-24T00:00:04',
                },
                {
                    id: '5',
                    node_id: 'gate-coverage',
                    repo_id: null,
                    repo_name: null,
                    script_id: 'gate-coverage',
                    verdict: 'skipped',
                    exit_code: null,
                    output_tail:
                        'gate-coverage: skipped - no coverage script and no test script declared',
                    created_at: '2026-09-24T00:00:05',
                },
            ]);
            expect(await screen.findByText(/Checks · 2 · 1 skipped/)).toBeInTheDocument();
        });

        it('shows the step name, repo, exit code, command and where its full output is', async () => {
            mount(makeRunDetail({ id: 'r1', workflow_id: 'w1' }), [
                {
                    id: '6',
                    node_id: 'build',
                    repo_id: 'p1',
                    repo_name: 'api',
                    script_id: 'build',
                    verdict: 'fail',
                    exit_code: 2,
                    command: 'npm run build',
                    output_tail: 'boom',
                    log_path: '/ws/check-logs/r1/1/.atlas/checks/build.log',
                    created_at: '2026-09-24T00:00:06',
                },
            ]);
            expect(await screen.findByText('build')).toBeInTheDocument();
            expect(screen.getByText('api')).toBeInTheDocument();
            expect(screen.getByText('exit 2')).toBeInTheDocument();
            expect(screen.getByText('npm run build')).toBeInTheDocument();
            expect(screen.getByText(/Full output: \/ws\/check-logs/)).toBeInTheDocument();
        });

        it('renders nothing when the run ran no gates', async () => {
            mount(makeRunDetail({ id: 'r1', workflow_id: 'w1' }), []);
            await screen.findByText(/Steps/);
            expect(screen.queryByText(/Checks ·/)).not.toBeInTheDocument();
        });

        it('names a gate by its step label, else its node id, else "Script"', async () => {
            const run = makeRunDetail({ id: 'r1', workflow_id: 'w1' });
            run.graph_snapshot = {
                ...run.graph_snapshot,
                nodes: run.graph_snapshot.nodes.map((n) =>
                    n.id === 'coder' ? { ...n, label: '  Lint  ' } : n
                ),
            };
            mount(run, [
                {
                    id: 'a',
                    node_id: 'coder',
                    repo_id: null,
                    repo_name: null,
                    script_id: 's',
                    verdict: 'unavailable',
                    exit_code: 0,
                    output_tail: null,
                    created_at: '2026-09-24T00:00:01',
                },
                {
                    id: 'b',
                    node_id: 'gone',
                    repo_id: null,
                    repo_name: null,
                    script_id: 's',
                    verdict: 'needs_review',
                    exit_code: null,
                    output_tail: null,
                    created_at: '2026-09-24T00:00:02',
                },
                {
                    id: 'c',
                    node_id: null,
                    repo_id: null,
                    repo_name: null,
                    script_id: 's',
                    verdict: 'fail',
                    exit_code: null,
                    output_tail: null,
                    created_at: '2026-09-24T00:00:03',
                },
            ]);
            expect(await screen.findByText('could not run')).toBeInTheDocument();
            expect(screen.getAllByText('Lint').length).toBeGreaterThan(0);
            expect(screen.getByText('exit 0')).toBeInTheDocument();
            expect(screen.getByText('gone')).toBeInTheDocument();
            expect(screen.getByText('needs review')).toBeInTheDocument();
            expect(screen.getByText('Script')).toBeInTheDocument();
            expect(screen.getByText('Checks · 3')).toBeInTheDocument();
        });
    });

    describe('header, banners and edge states', () => {
        it('shows a spinner while loading, then says when the run does not exist', async () => {
            server.use(
                http.get(`${BASE}/workflow-runs/missing`, () =>
                    HttpResponse.json({ error: 'Workflow run not found' }, { status: 404 })
                )
            );
            renderWithProviders(
                <Routes>
                    <Route path="/workflows/:id/runs/:runId" element={<WorkflowRunDetail />} />
                </Routes>,
                { initialEntries: ['/workflows/wf-1/runs/missing'] }
            );
            expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
            expect(await screen.findByText('Workflow run not found.')).toBeInTheDocument();
        });

        it('links the item, counts loops, and offers the pull request on a delivered run', async () => {
            mount(
                makeRunDetail({
                    status: 'completed',
                    loop_count: 2,
                    pr_url: 'https://github.com/o/r/pull/9',
                    finished_at: '2026-09-14T10:10:00.000Z',
                }),
                [],
                [{ id: 'ATL-7' }]
            );
            expect(await screen.findByRole('link', { name: 'ATL-7' })).toHaveAttribute(
                'href',
                '/tasks/ATL-7'
            );
            expect(screen.getByText(/· 2 loops/)).toBeInTheDocument();
            expect(screen.getByText(/Delivered/)).toBeInTheDocument();
            expect(screen.getByRole('link', { name: 'open the pull request' })).toHaveAttribute(
                'href',
                'https://github.com/o/r/pull/9'
            );
            expect(screen.getByRole('link', { name: 'Pull request' })).toHaveAttribute(
                'href',
                'https://github.com/o/r/pull/9'
            );
            expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
        });

        it('says "1 loop" in the singular', async () => {
            mount(makeRunDetail({ loop_count: 1 }));
            expect(await screen.findByText(/· 1 loop$/)).toBeInTheDocument();
        });

        it('names a project run by its id, shows no branch, and flags an error', async () => {
            mount(
                makeRunDetail({
                    id: 'abcdef0123456789',
                    project_id: null,
                    item_id: null,
                    item_title: null,
                    branch: null,
                    status: 'error',
                    steps: [],
                })
            );
            expect(await screen.findByRole('heading', { name: 'Project run' })).toBeInTheDocument();
            expect(screen.getByText('abcdef01')).toBeInTheDocument();
            expect(screen.queryByText('atlas/wf/ATL-7')).not.toBeInTheDocument();
            expect(screen.getByText(/The run stopped on an error/)).toBeInTheDocument();
            expect(screen.getByText('No steps have started yet.')).toBeInTheDocument();
        });

        it('explains a parked project run with its reason', async () => {
            mount(
                makeRunDetail({
                    status: 'waiting_for_owner',
                    park_reason: 'Needs your sign-off',
                    item_id: null,
                })
            );
            expect(await screen.findByText('Needs your sign-off')).toBeInTheDocument();
            expect(screen.getByText(/Resume it when you are ready\./)).toBeInTheDocument();
        });

        // W11 Task 12: the park hint shows under the reason.
        it('shows the park hint under the park reason', async () => {
            mount(
                makeRunDetail({
                    status: 'waiting_for_owner',
                    park_reason: 'The pre-receive hook refused the push',
                    park_hint: {
                        kind: 'setup_failed',
                        message: 'The server hook said: branch names must start with feature/',
                        fix: 'Rename the branch and resume.',
                        command: null,
                        link: null,
                    },
                    item_id: null,
                })
            );
            const reason = await screen.findByText('The pre-receive hook refused the push');
            const hint = screen.getByTestId('fix-hint');
            expect(hint).toHaveTextContent('Fix: Rename the branch and resume.');
            expect(
                reason.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING
            ).toBeTruthy();
        });

        it('links the item from a parked banner when the item is in the tree', async () => {
            mount(makeRunDetail({ status: 'waiting_for_owner' }), [], [{ id: 'ATL-7' }]);
            expect(await screen.findByRole('link', { name: 'open ATL-7' })).toHaveAttribute(
                'href',
                '/tasks/ATL-7'
            );
        });

        it('toasts when stopping the run fails', async () => {
            const user = userEvent.setup();
            const run = makeRunDetail({ status: 'running' });
            mount(run);
            server.use(
                http.post(`${BASE}/workflow-runs/${run.id}/stop`, () =>
                    HttpResponse.json({ error: 'Runner offline' }, { status: 500 })
                )
            );
            await user.click(await screen.findByRole('button', { name: 'Stop' }));
            await user.click(await screen.findByRole('button', { name: 'Stop run' }));
            expect(await screen.findByText('Could not stop run')).toBeInTheDocument();
        });
    });

    it('Stop asks first; Cancel stops nothing', async () => {
        const user = userEvent.setup();
        const run = makeRunDetail({ status: 'running' });
        let stopped = false;
        mount(run);
        server.use(
            http.post(`${BASE}/workflow-runs/${run.id}/stop`, () => {
                stopped = true;
                return HttpResponse.json({ ...run, status: 'cancelled' });
            })
        );
        await user.click(await screen.findByRole('button', { name: 'Stop' }));
        const dialog = await screen.findByRole('dialog', { name: 'Stop this run?' });
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(stopped).toBe(false);
        await user.click(screen.getByRole('button', { name: 'Stop' }));
        await user.click(await screen.findByRole('button', { name: 'Stop run' }));
        await waitFor(() => expect(stopped).toBe(true));
    });

    it('draws a cancelled Sub-tasks step with its progress, and bare script and agent steps', async () => {
        const p = { x: 0, y: 0 };
        const child = {
            ...makeRunDetail({ id: 'wfr-k', workflow_id: 'wf-build', status: 'cancelled' }),
            parent_node_id: 'build',
        };
        mount(
            makeRunDetail({
                status: 'cancelled',
                current_node_id: null,
                steps: [],
                children: [child],
                graph_snapshot: {
                    nodes: [
                        { id: 'start', type: 'start', position: p },
                        { id: 'blank', type: 'agent', position: { x: 0, y: 130 } },
                        { id: 'chk', type: 'script', position: { x: 0, y: 260 } },
                        {
                            id: 'build',
                            type: 'subtasks',
                            sub_workflow_id: 'wf-gone',
                            position: { x: 0, y: 390 },
                        },
                        { id: 'subs', type: 'subtasks', position: { x: 300, y: 390 } },
                        { id: 'ask', type: 'owner', position: { x: 300, y: 260 } },
                        { id: 'end', type: 'end', position: { x: 0, y: 520 } },
                    ],
                    edges: [],
                },
            })
        );
        const build = await screen.findByTestId('wf-node-build');
        expect(build).toHaveAttribute('data-run-state', 'cancelled');
        expect(build).toHaveTextContent('0 of 1 sub-tasks done');
        expect(hasIcon(build, 'block')).toBe(true);
        expect(screen.getByTestId('wf-node-chk')).toHaveTextContent('Repo test command');
        expect(screen.getByTestId('wf-node-blank')).toHaveTextContent('Choose an agent');
        expect(screen.getByTestId('wf-node-subs')).toHaveTextContent('Sub-tasks');
        expect(screen.getByTestId('wf-node-ask')).toHaveTextContent('Sent back to the Task owner');
    });

    describe('step and sub-task rows', () => {
        it('shows a bare step by agent id and opens it with Enter (other keys do nothing)', async () => {
            const user = userEvent.setup();
            mount(
                makeRunDetail({
                    steps: [
                        makeRunStep({
                            id: 'bare',
                            agent_name: null,
                            outcome_kind: null,
                            outcome_summary: null,
                            outcome_reason: null,
                            cli: null,
                            model: null,
                            effort: null,
                        }),
                    ],
                })
            );
            const row = await screen.findByTestId('wf-step-bare');
            expect(row).toHaveTextContent('agent-coder');
            expect(row).not.toHaveTextContent('outcome:');
            row.focus();
            await user.keyboard('a');
            expect(screen.queryByText('agent run page')).not.toBeInTheDocument();
            await user.keyboard('{Enter}');
            expect(await screen.findByText('agent run page')).toBeInTheDocument();
        });

        it('hides the Steps heading when all work is in sub-tasks, and opens a child with Enter', async () => {
            const user = userEvent.setup();
            const child = {
                ...makeRunDetail({ id: 'wfr-c', workflow_id: 'wf-build', status: 'running' }),
                item_title: null,
            };
            mount(makeRunDetail({ steps: [], children: [child] }));
            const row = await screen.findByTestId('wf-child-wfr-c');
            expect(row).toHaveTextContent('Sub-task');
            expect(screen.getByText('Sub-tasks · 0 of 1 done')).toBeInTheDocument();
            expect(screen.queryByText(/Steps ·/)).not.toBeInTheDocument();
            expect(screen.queryByText('No steps have started yet.')).not.toBeInTheDocument();
            server.use(
                http.get(`${BASE}/workflow-runs/wfr-c`, () =>
                    HttpResponse.json({ ...child, item_title: 'Child run', children: [] })
                ),
                http.get(`${BASE}/workflow-runs/wfr-c/gate-results`, () => HttpResponse.json([])),
                http.get(`${BASE}/workflow-runs/wfr-c/diff`, () =>
                    HttpResponse.json({ run_id: 'wfr-c', branch: null, repos: [] })
                )
            );
            row.focus();
            await user.keyboard('a');
            expect(screen.getByTestId('wf-child-wfr-c')).toBeInTheDocument();
            await user.keyboard('{Enter}');
            expect(await screen.findByRole('heading', { name: 'Child run' })).toBeInTheDocument();
        });
    });
});
