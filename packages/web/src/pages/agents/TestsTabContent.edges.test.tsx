// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeAgent } from '../../test-utils/factories.js';
import { HISTORY_BATCHES } from '../../hooks/useAgentTests.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { TestsTabContent } from './TestsTabContent.js';

// Edges of the Tests tab kept apart from TestsTabContent.test.tsx: short,
// independent cases (no long form-typing sequences).

const BASE = 'http://localhost:3000/api';
const NAME = 'Asks first';

const aTest = (over: Record<string, unknown> = {}) => ({
    id: 't1',
    agent_id: 'agent-coder',
    project_id: null,
    repo_id: null,
    name: NAME,
    item_template: { issue_type: 'task', title: 'Add a health endpoint' },
    expectations: {},
    created_at: '2026-09-24T00:00:00Z',
    updated_at: '2026-09-24T00:00:00Z',
    latest_batch: null,
    ...over,
});

const aBatch = (over: Record<string, unknown> = {}) => ({
    batch_id: 'b1',
    label: null,
    created_at: '2026-09-24T00:00:00Z',
    n_runs: 1,
    passed: 1,
    failed: 0,
    errored: 0,
    running: 0,
    flaky: false,
    failure_histogram: [],
    cost_usd: 0,
    duration_s_p50: null,
    runs: [{ id: 'r0', sample_index: 0, verdict: 'passed' }],
    ...over,
});

const aQualification = (over: Record<string, unknown> = {}) => ({
    agent_id: 'agent-coder',
    verdict: 'qualified',
    fixtures: 3,
    never_run: 0,
    passed_at_1: 3,
    passed_at_k: 3,
    flaky: 0,
    last_run_at: '2026-09-24T00:00:00Z',
    cost_usd: 0,
    stale_reason: null,
    ran_at_config: null,
    per_fixture: [],
    ...over,
});

interface Opts {
    tests?: unknown[] | 'error';
    batches?: unknown[];
    qualification?: Record<string, unknown> | null;
    estimate?: number | null;
    repos?: unknown[];
    onWrite?: (kind: string, body: unknown) => void;
    suiteResponse?: () => Promise<Response> | Response;
    /** Held open until it resolves, so the in-flight label can be seen. */
    writeGate?: Promise<void>;
}

function mount({
    tests = [aTest()],
    batches = [],
    qualification = null,
    estimate = null,
    repos = [],
    onWrite,
    suiteResponse,
    writeGate,
}: Opts = {}) {
    server.use(
        http.get(`${BASE}/agents/agent-coder/tests`, () =>
            tests === 'error' ? HttpResponse.json({ error: 'boom' }, { status: 500 }) : HttpResponse.json(tests),
        ),
        http.get(`${BASE}/agent-qualification`, () => HttpResponse.json(qualification ? [qualification] : [])),
        http.get(`${BASE}/agents/agent-coder/starter-tests`, () => HttpResponse.json([])),
        http.get(`${BASE}/agents/agent-coder/cost-estimate`, ({ request }) => {
            const n = Number(new URL(request.url).searchParams.get('n') ?? '1');
            return HttpResponse.json({
                estimated_cost_usd: estimate,
                sample_size: 5,
                n_runs: n,
                estimated_total_usd: estimate === null ? null : estimate * n,
                estimated_range_usd: null,
            });
        }),
        http.get(`${BASE}/agent-tests/:id/batches`, () => HttpResponse.json(batches)),
        http.post(`${BASE}/agent-tests/:id/run`, async ({ request }) => {
            onWrite?.('run', await request.json());
            return HttpResponse.json(aBatch({ running: 1, passed: 0 }), { status: 202 });
        }),
        http.post(`${BASE}/agents/agent-coder/test-suite/runs`, async ({ request }) => {
            onWrite?.('run-suite', await request.json());
            return suiteResponse ? suiteResponse() : HttpResponse.json([], { status: 202 });
        }),
        http.post(`${BASE}/agents/agent-coder/tests`, async ({ request }) => {
            onWrite?.('create', await request.json());
            await writeGate;
            return HttpResponse.json(aTest(), { status: 201 });
        }),
        http.patch(`${BASE}/agent-tests/:id`, async ({ request }) => {
            onWrite?.('update', await request.json());
            await writeGate;
            return HttpResponse.json(aTest());
        }),
        http.get(`${BASE}/projects`, () => HttpResponse.json([{ id: 'p1', name: 'Acme' }])),
        http.get(`${BASE}/projects/:id/repos`, () => HttpResponse.json(repos)),
    );
    return renderWithProviders(
        <>
            <TestsTabContent agent={makeAgent({ id: 'agent-coder', name: 'Coder' })} />
            <SspartToaster />
        </>,
    );
}

beforeEach(() => {
    localStorage.clear();
});

describe('TestsTabContent — edges', () => {
    it('shows the empty state when the test list fails to load', async () => {
        mount({ tests: 'error' });
        expect(await screen.findByText('No tests yet')).toBeInTheDocument();
    });

    it('says a single-sample run is in flight without a fraction', async () => {
        mount({ tests: [aTest({ latest_batch: aBatch({ running: 1, passed: 0 }) })] });
        expect(await screen.findByText('running…')).toBeInTheDocument();
        expect(screen.queryByText(/running \d/)).not.toBeInTheDocument();
    });

    it('labels a sub-task fixture and shows an unknown provenance as-is', async () => {
        mount({
            tests: [aTest({ item_template: { issue_type: 'sub_task', title: 'Wire the route' } })],
            qualification: aQualification({ per_fixture: [{ agent_test_id: 't1', provenance: 'forked' }] }),
        });
        expect(await screen.findByText(/Sub-task: Wire the route/)).toBeInTheDocument();
        expect(await screen.findByText('forked')).toBeInTheDocument();
    });

    it('says when history is capped at the newest batches', async () => {
        const batches = Array.from({ length: HISTORY_BATCHES }, (_, i) => aBatch({ batch_id: `b${i}` }));
        mount({ batches });
        await userEvent.click(await screen.findByRole('button', { name: `Show history for ${NAME}` }));
        expect(await screen.findByText(`Showing the newest ${HISTORY_BATCHES} runs.`)).toBeInTheDocument();
    });

    it('ignores keys other than Enter/Space, and keys pressed on its own buttons', async () => {
        const writes: string[] = [];
        mount({ onWrite: (k) => writes.push(k) });
        const row = await screen.findByRole('button', { name: `Show history for ${NAME}` });
        row.focus();
        await userEvent.keyboard('a');
        expect(row).toHaveAttribute('aria-expanded', 'false');
        // Enter on the Run button runs the test; the row must not toggle too.
        screen.getByRole('button', { name: 'Run' }).focus();
        await userEvent.keyboard('{Enter}');
        await waitFor(() => expect(writes).toEqual(['run']));
        expect(row).toHaveAttribute('aria-expanded', 'false');
    });

    it('closes the actions menu on Escape', async () => {
        mount();
        await userEvent.click(await screen.findByRole('button', { name: `More actions for ${NAME}` }));
        expect(await screen.findByRole('menu')).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    });

    it('runs a test in the chosen project and repo', async () => {
        const writes: Array<[string, unknown]> = [];
        mount({
            repos: [
                { id: 'r1', name: 'api' },
                { id: 'r2', name: 'web' },
            ],
            onWrite: (k, b) => writes.push([k, b]),
        });
        await userEvent.click(await screen.findByRole('combobox', { name: 'Run in' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Acme' }));
        await userEvent.click(await screen.findByRole('combobox', { name: 'Repo' }));
        await userEvent.click(await screen.findByRole('option', { name: 'web' }));
        expect(localStorage.getItem('atlas.agent-tests.repo')).toBe('r2');
        await userEvent.click(screen.getByRole('button', { name: 'Run' }));
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(writes[0]).toEqual(['run', { n_runs: 1, project_id: 'p1', repo_id: 'r2' }]);
    });

    it('says what is unrecorded about the configuration a suite last ran on', async () => {
        mount({
            qualification: aQualification({
                last_run_at: null,
                ran_at_config: { model: null, effort: null, prompt_version: null },
            }),
        });
        expect(await screen.findByText(/^never$/)).toBeInTheDocument();
        expect(screen.getByText(/unrecorded · unrecorded ·\s*prompt v\?/)).toBeInTheDocument();
    });

    it('prices the suite run, shows it starting, and reports a refusal', async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((r) => {
            release = r;
        });
        mount({
            qualification: aQualification(),
            estimate: 0.5,
            suiteResponse: async () => {
                await gate;
                return HttpResponse.json({ error: 'runner offline' }, { status: 503 });
            },
        });
        await userEvent.click(await screen.findByRole('button', { name: /Run all 3 · ~\$1\.50/ }));
        expect(await screen.findByRole('button', { name: 'Starting…' })).toBeDisabled();
        release();
        expect(await screen.findByText('runner offline')).toBeInTheDocument();
    });
});

describe('TestsTabContent — the form in flight', () => {
    function gate() {
        let release: () => void = () => {};
        const promise = new Promise<void>((r) => {
            release = r;
        });
        return { promise, release: () => release() };
    }

    it('creates a sub-task test in a chosen project and repo, saying so while it saves', async () => {
        const writes: Array<[string, unknown]> = [];
        const g = gate();
        mount({
            tests: [],
            repos: [
                { id: 'r1', name: 'api' },
                { id: 'r2', name: 'web' },
            ],
            writeGate: g.promise,
            onWrite: (k, b) => writes.push([k, b]),
        });
        await userEvent.click(await screen.findByRole('button', { name: 'New test' }));
        fireEvent.change(screen.getByLabelText('Test name'), { target: { value: 'wires the route' } });
        fireEvent.change(screen.getByLabelText('Item title'), { target: { value: 'Add /health' } });
        fireEvent.change(screen.getByLabelText('Item description'), { target: { value: 'GET returns 200' } });
        await userEvent.click(screen.getByRole('combobox', { name: 'Item kind' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Sub-task' }));
        await userEvent.click(screen.getByRole('combobox', { name: 'Project' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Acme' }));
        await userEvent.click(await screen.findByRole('combobox', { name: 'Repo' }));
        await userEvent.click(await screen.findByRole('option', { name: 'web' }));
        await userEvent.click(screen.getByRole('button', { name: 'Create test' }));
        expect(await screen.findByRole('button', { name: 'Creating…' })).toBeDisabled();
        g.release();
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(writes[0]?.[1]).toMatchObject({
            name: 'wires the route',
            project_id: 'p1',
            repo_id: 'r2',
            item_template: { issue_type: 'sub_task', title: 'Add /health', description: 'GET returns 200' },
        });
    });

    it('keeps a sandbox test in the sandbox on save, saying so while it saves', async () => {
        const writes: Array<[string, unknown]> = [];
        const g = gate();
        mount({ writeGate: g.promise, onWrite: (k, b) => writes.push([k, b]) });
        await userEvent.click(await screen.findByRole('button', { name: `More actions for ${NAME}` }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
        await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
        g.release();
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(writes[0]).toEqual(['update', expect.objectContaining({ project_id: null, repo_id: null })]);
    });
});
