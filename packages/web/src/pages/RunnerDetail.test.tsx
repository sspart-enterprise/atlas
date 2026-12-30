// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { QueryClient } from '@tanstack/react-query';
import { Route, Routes } from 'react-router-dom';
import type { IRunnerCapabilities } from '@atlas/shared';
import type { RunnerDetail as Detail } from '../api/runner-env.js';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { CURRENT_USER_KEY } from '../hooks/useAuth.js';
import { RunnerDetail } from './RunnerDetail.js';

const BASE = 'http://localhost:3000/api';
const T1 = '2026-11-12T10:00:00.000Z';
const T2 = '2026-11-12T10:05:00.000Z';

const COMMANDS = {
    claude: { install: 'npm i -g @anthropic-ai/claude-code', login: 'claude /login' },
    codex: { install: 'npm i -g @openai/codex', login: 'codex login' },
    copilot: { install: null, login: 'copilot /login' },
    gemini: { install: null, login: 'gemini' },
    opencode: { install: null, login: 'opencode auth login' },
    gh: { install: null, login: 'gh auth login' },
    glab: { install: null, login: 'glab auth login' },
};

function caps(over: Partial<IRunnerCapabilities> = {}): IRunnerCapabilities {
    return {
        claude: true,
        copilot: true,
        ollama: false,
        codex: true,
        gemini: false,
        opencode: false,
        gh: true,
        glab: false,
        git: true,
        versions: { claude: '2.1.0 (Claude Code)', codex: 'codex-cli 0.9' },
        logged_in: { claude: true, codex: false, copilot: null, gemini: null, opencode: null, gh: true, glab: null },
        simulated: false,
        arch: 'arm64',
        tools: { java: 'openjdk 21.0.2', go: '', terraform: 'Terraform v1.9', ansible: 'ansible 2.17' },
        env_keys: ['HTTPS_PROXY', 'JAVA_HOME'],
        env_file: '/home/alice/.atlas-runner/laptop/env',
        probed_at: T1,
        git_identities: [],
        ...over,
    };
}

function detail(over: Partial<Detail> = {}): Detail {
    return {
        id: 'r-1',
        user_id: 'u-alice',
        user_display_name: 'Alice',
        labels: ['gpu'],
        name: 'alice-laptop',
        hostname: 'alice-mbp',
        os: 'darwin',
        version: '0.6.0',
        capabilities: caps(),
        workspace_path: '/w',
        max_parallel_jobs: 2,
        status: 'online',
        last_seen_at: T1,
        revoked_at: null,
        created_at: T1,
        live_jobs: [],
        checkouts: [
            { repo_id: 'rp1', repo_name: 'api', project_id: 'p1', project_name: 'Atlas', path: '/w/api', clone_status: 'failed', last_fetch_at: null },
            { repo_id: 'rp2', repo_name: 'web', project_id: 'p1', project_name: 'Atlas', path: '/w/web', clone_status: 'ready', last_fetch_at: T1 },
        ],
        recent_runs: [
            { id: 'run-1', workflow_id: 'wf-1', workflow_name: 'Delivery', item_id: 'ATL-1', item_type: 'task', item_title: 'Add login', status: 'completed', started_at: T1, finished_at: T2 },
            { id: 'run-2', workflow_id: 'wf-2', workflow_name: 'Build', item_id: 'ATL-1-1', item_type: 'sub_task', item_title: null, status: 'running', started_at: T1, finished_at: null },
            { id: 'run-3', workflow_id: 'wf-3', workflow_name: 'Nightly', item_id: null, item_type: null, item_title: null, status: 'error', started_at: T1, finished_at: T2 },
        ],
        cli_commands: COMMANDS,
        ...over,
    };
}

interface Server {
    current: Detail | 'missing' | 'error';
    probes: number;
    patched: unknown[];
}

function renderPage(initial: Detail | 'missing' | 'error', me = makeUser({ id: 'u-alice', org_role: 'member' })) {
    const state: Server = { current: initial, probes: 0, patched: [] };
    server.use(
        http.get(`${BASE}/runners/r-1`, () =>
            state.current === 'missing'
                ? HttpResponse.json({ error: 'Runner not found', kind: 'not_found' }, { status: 404 })
                : state.current === 'error'
                  ? HttpResponse.json({ error: 'Server down' }, { status: 500 })
                  : HttpResponse.json(state.current)
        ),
        http.post(`${BASE}/runners/r-1/probe`, () => {
            state.probes++;
            return HttpResponse.json({ ok: true });
        }),
        http.patch(`${BASE}/runners/r-1`, async ({ request }) => {
            state.patched.push(await request.json());
            return HttpResponse.json(state.current);
        })
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    queryClient.setQueryData(CURRENT_USER_KEY, me);
    renderWithProviders(
        <Routes>
            <Route path="/runners/:id" element={<RunnerDetail />} />
        </Routes>,
        { initialEntries: ['/runners/r-1'], queryClient }
    );
    return state;
}

const table = (name: string) => within(screen.getByRole('table', { name }));
const rowOf = (name: string, label: string) => table(name).getByRole('row', { name: new RegExp(`^${label}\\b`) });

afterEach(() => {
    vi.useRealTimers();
});

describe('RunnerDetail (W11 Task 10)', () => {
    it('lists each CLI with version and login state', async () => {
        renderPage(detail());
        expect(await screen.findByRole('heading', { level: 1, name: /alice-laptop/ })).toBeInTheDocument();
        expect(rowOf('AI CLIs', 'Claude Code')).toHaveTextContent('2.1.0 (Claude Code)Logged in');
        expect(rowOf('AI CLIs', 'Codex')).toHaveTextContent('Not logged in. On this machine run codex login');
        expect(rowOf('AI CLIs', 'Copilot')).toHaveTextContent('FoundLogin not checked');
        expect(rowOf('AI CLIs', 'Gemini')).toHaveTextContent('Not found—');
        expect(rowOf('AI CLIs', 'OpenCode')).toHaveTextContent('Not found—');
    });

    it('lists the nine probed toolchains, then the extras sorted; an empty version reads Found', async () => {
        renderPage(detail());
        await screen.findByRole('table', { name: 'Toolchains' });
        const labels = table('Toolchains')
            .getAllByRole('row')
            .slice(1)
            .map((r) => within(r).getAllByRole('cell')[0]?.textContent);
        expect(labels).toEqual(['node', 'pnpm', 'npm', 'python3', 'java', 'go', 'dotnet', 'docker', 'make', 'ansible', 'terraform']);
        expect(rowOf('Toolchains', 'java')).toHaveTextContent('openjdk 21.0.2');
        expect(rowOf('Toolchains', 'go')).toHaveTextContent('Found');
        expect(rowOf('Toolchains', 'node')).toHaveTextContent('Not found');
    });

    it('shows env keys as chips and the env file path, never values', async () => {
        renderPage(detail());
        expect(await screen.findByText('HTTPS_PROXY')).toBeInTheDocument();
        expect(screen.getByText('JAVA_HOME')).toBeInTheDocument();
        expect(screen.getByTestId('runner-env-file')).toHaveTextContent('/home/alice/.atlas-runner/laptop/env');
        expect(screen.getByText('Values stay on this machine. Atlas only sees the names.')).toBeInTheDocument();
    });

    it('with no env keys, says where to add them', async () => {
        renderPage(detail({ capabilities: caps({ env_keys: [], env_file: '' }) }));
        expect(await screen.findByText(/No variables yet\. Add KEY=VALUE lines to/)).toHaveTextContent('~/.atlas-runner/<name>/env');
        expect(screen.queryByTestId('runner-env-file')).toBeNull();
    });

    it('lists checkouts (failed reads Error) and recent runs with Task, sub-task and Open run links', async () => {
        renderPage(detail());
        await screen.findByRole('table', { name: 'Checkouts' });
        expect(rowOf('Checkouts', 'api')).toHaveTextContent(/Error/);
        expect(rowOf('Checkouts', 'api')).toHaveTextContent('—');
        expect(table('Checkouts').getAllByRole('link', { name: 'Atlas' })[0]).toHaveAttribute('href', '/projects/p1');
        const runs = table('Recent runs');
        expect(runs.getByRole('link', { name: 'Add login' })).toHaveAttribute('href', '/tasks/ATL-1');
        expect(runs.getByRole('link', { name: 'ATL-1-1' })).toHaveAttribute('href', '/sub-tasks/ATL-1-1');
        expect(runs.getByText('Nightly')).toBeInTheDocument();
        expect(runs.getAllByRole('link', { name: 'Open run' })[0]).toHaveAttribute('href', '/workflows/wf-1/runs/run-1');
    });

    it('empty checkouts and runs, no labels, and an unconnected runner say so', async () => {
        renderPage(
            detail({ capabilities: null, checkouts: [], recent_runs: [], labels: [], os: null, hostname: null, version: null, workspace_path: null, last_seen_at: null })
        );
        expect(await screen.findByText('Not connected yet.')).toBeInTheDocument();
        expect(screen.getByText('No checkouts on this runner yet.')).toBeInTheDocument();
        expect(screen.getByText('No runs on this runner yet.')).toBeInTheDocument();
        expect(screen.getByText('No labels.')).toBeInTheDocument();
        expect(rowOf('Machine', 'Last seen')).toHaveTextContent('Never');
        expect(rowOf('Toolchains', 'java')).toHaveTextContent('Not found');
    });

    it('an old capability row (probed_at "") says to restart with the new version', async () => {
        renderPage(detail({ capabilities: caps({ probed_at: '', git_identities: [] }) }));
        expect(await screen.findByText('Not reported: start this runner once with the new version')).toBeInTheDocument();
    });

    it('Re-check posts a probe and reads Checking… until probed_at changes', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const state = renderPage(detail());
        await userEvent.click(await screen.findByRole('button', { name: 'Re-check' }));
        expect(await screen.findByRole('button', { name: 'Checking…' })).toBeDisabled();
        expect(state.probes).toBe(1);
        state.current = detail({ capabilities: caps({ probed_at: T2, tools: { ...caps().tools, go: 'go1.23' } }) });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_500);
        });
        expect(await screen.findByRole('button', { name: 'Re-check' })).toBeEnabled();
        expect(rowOf('Toolchains', 'go')).toHaveTextContent('go1.23');
    });

    it('Re-check with no answer in 60 s warns and re-enables the button', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        renderPage(detail());
        await userEvent.click(await screen.findByRole('button', { name: 'Re-check' }));
        await screen.findByRole('button', { name: 'Checking…' });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(61_000);
        });
        expect(await screen.findByText(/did not answer within 60 seconds/)).toBeInTheDocument();
        const recheck = screen.getByRole('button', { name: 'Re-check' });
        expect(recheck).toBeEnabled();
        await userEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByText(/did not answer within 60 seconds/)).toBeNull();
    });

    it('a refused Re-check (409) shows the alert', async () => {
        renderPage(detail());
        server.use(
            http.post(`${BASE}/runners/r-1/probe`, () =>
                HttpResponse.json({ error: 'The runner is busy re-checking', kind: 'conflict' }, { status: 409 })
            )
        );
        await userEvent.click(await screen.findByRole('button', { name: 'Re-check' }));
        expect(await screen.findByText('The runner is busy re-checking')).toBeInTheDocument();
    });

    it('Re-check is hidden while the runner is offline, and for a revoked one', async () => {
        renderPage(detail({ status: 'offline' }));
        expect(await screen.findByText('Offline')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Re-check' })).toBeNull();
    });

    it('a revoked runner reads Revoked with no Re-check or Edit labels', async () => {
        renderPage(detail({ revoked_at: T2 }));
        expect(await screen.findByText('Revoked')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Re-check' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit labels' })).toBeNull();
    });

    it('the owner edits labels through PATCH /api/runners/:id; a bad label disables Save', async () => {
        const state = renderPage(detail());
        expect(await screen.findByRole('link', { name: 'My runners' })).toHaveAttribute('href', '/runners');
        await userEvent.click(screen.getByRole('button', { name: 'Edit labels' }));
        const field = screen.getByLabelText('Labels');
        expect(field).toHaveValue('gpu');
        await userEvent.clear(field);
        await userEvent.type(field, 'Bad Label!');
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        await userEvent.clear(field);
        await userEvent.type(field, 'gpu, linux');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(state.patched).toEqual([{ labels: ['gpu', 'linux'] }]));
        await waitFor(() => expect(screen.queryByLabelText('Labels')).toBeNull());
    });

    it('a refused label save shows the error; Cancel closes the editor', async () => {
        renderPage(detail());
        server.use(http.patch(`${BASE}/runners/r-1`, () => HttpResponse.json({ error: 'Nope' }, { status: 403 })));
        await userEvent.click(await screen.findByRole('button', { name: 'Edit labels' }));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText('Nope')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByLabelText('Labels')).toBeNull();
    });

    it("an admin viewing another person's runner has no Edit labels and the breadcrumb reads All runners", async () => {
        renderPage(detail(), makeUser({ id: 'u-admin', org_role: 'admin' }));
        expect(await screen.findByRole('link', { name: 'All runners' })).toHaveAttribute('href', '/admin/runners');
        expect(screen.queryByRole('button', { name: 'Edit labels' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Re-check' })).toBeInTheDocument();
    });

    it("a 404 (a member opening another person's runner) renders Not found", async () => {
        renderPage('missing');
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByRole('table')).toBeNull();
    });

    it('another load error shows its message', async () => {
        renderPage('error');
        expect(await screen.findByText('Server down')).toBeInTheDocument();
    });
});
