// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IRunner } from '@atlas/shared';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeProject, makeProjectRepo } from '../../test-utils/factories.js';
import { SetupTestDialog } from './SetupTestDialog.js';

const BASE = 'http://localhost:3000/api';
const REPO = makeProjectRepo({ id: 'repo-1', name: 'api' });

const push = (e: object) => act(() => (window as Window & { __pushSse?: (e: object) => void }).__pushSse?.(e));

function runner(id: string, name: string, tools: Record<string, string>): IRunner {
    return {
        id, user_id: 'u-me', user_display_name: 'Me', labels: [], name, hostname: null, os: 'linux', version: '0.6.0',
        capabilities: {
            claude: true, copilot: false, ollama: false, codex: false, gemini: false, opencode: false, gh: true, glab: false, git: true,
            versions: {}, logged_in: { gh: true, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null },
            simulated: false, arch: 'x64', tools, env_keys: [], env_file: '', probed_at: '', git_identities: [],
        },
        workspace_path: '/w', max_parallel_jobs: 1, status: 'online', last_seen_at: null, revoked_at: null, created_at: '', live_jobs: [],
    };
}

function mount(post: (body: unknown) => Response | Promise<Response> = () => HttpResponse.json({ test_id: 't-1' }, { status: 202 })) {
    const posted: unknown[] = [];
    const onClose = vi.fn();
    server.use(
        http.get(`${BASE}/projects/p1`, () => HttpResponse.json(makeProject({ id: 'p1', required_tools: ['java'] }))),
        http.get(`${BASE}/runners`, () =>
            HttpResponse.json([runner('r-1', 'laptop', { java: 'openjdk 21' }), runner('r-2', 'desk', {})])
        ),
        http.post(`${BASE}/projects/p1/repos/repo-1/setup-test`, async ({ request }) => {
            const body = await request.json();
            posted.push(body);
            return post(body);
        })
    );
    renderWithProviders(<SetupTestDialog projectId="p1" repo={REPO} onClose={onClose} />);
    return { posted, onClose };
}

const log = () => screen.getByRole('log', { name: 'Setup test output' });
const out = (dryRunId: string, output: string, repoId = 'repo-1') => push({ type: 'dry_run_output', dryRunId, repoId, output });

afterEach(() => {
    vi.useRealTimers();
});

describe('SetupTestDialog (W11 Task 11)', () => {
    it('posts with the picked runner and streams only its own test lines; the verdict ends it', async () => {
        const { posted } = mount();
        expect(screen.getByRole('dialog', { name: 'Test api setup on my runner' })).toBeInTheDocument();
        const run = screen.getByRole('button', { name: 'Run test' });
        await waitFor(() => expect(run).toBeEnabled());
        await userEvent.click(screen.getByRole('combobox', { name: 'Runner' }));
        await userEvent.click(screen.getByRole('option', { name: 'desk (missing java)' }));
        expect(screen.getByText('desk lacks java: setup steps that need them will fail there.')).toBeInTheDocument();
        await userEvent.click(run);
        await waitFor(() => expect(posted).toEqual([{ runner_id: 'r-2' }]));
        expect(await screen.findByText('Running…')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Run test' })).toBeDisabled();

        push({ type: 'dry_run_started', dryRunId: 't-1', repoId: 'repo-1' });
        out('t-1', '$ pnpm install');
        out('t-other', 'another test');
        out('t-1', 'from another repo', 'repo-2');
        push({ type: 'dry_run_output', repoId: 'repo-1', output: 'no id' });
        out('t-1', 'Done in 3s');
        expect(log()).toHaveTextContent('$ pnpm install Done in 3s Running…');
        expect(log()).not.toHaveTextContent('another test');
        expect(log()).not.toHaveTextContent('from another repo');
        expect(log()).not.toHaveTextContent('no id');

        push({ type: 'dry_run_done', dryRunId: 't-1', repoId: 'repo-1', status: 'completed', exitCode: 0 });
        await waitFor(() => expect(log()).toHaveTextContent(/Setup passed in \d+ s$/));
        expect(screen.getByRole('button', { name: 'Run test' })).toBeEnabled();
    });

    it('lines that arrive before the POST answers still show', async () => {
        let answer!: (r: Response) => void;
        mount(() => new Promise<Response>((r) => (answer = r)));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Run test' })).toBeEnabled());
        await userEvent.click(screen.getByRole('button', { name: 'Run test' }));
        out('t-early', 'early line');
        answer(HttpResponse.json({ test_id: 't-early' }, { status: 202 }));
        await waitFor(() => expect(log()).toHaveTextContent('early line'));
    });

    it('a failed run reads Setup failed (exit n)', async () => {
        mount();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Run test' })).toBeEnabled());
        await userEvent.click(screen.getByRole('button', { name: 'Run test' }));
        await screen.findByText('Running…');
        out('t-1', 'error: java not found');
        push({ type: 'dry_run_done', dryRunId: 't-1', repoId: 'repo-1', status: 'error', exitCode: 2 });
        await waitFor(() => expect(log()).toHaveTextContent('error: java not found Setup failed (exit 2)'));
    });

    it("a timeout reads Setup timed out; an offline runner's reason shows as the lines", async () => {
        mount();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Run test' })).toBeEnabled());
        await userEvent.click(screen.getByRole('button', { name: 'Run test' }));
        await screen.findByText('Running…');
        push({
            type: 'dry_run_done',
            dryRunId: 't-1',
            repoId: 'repo-1',
            status: 'error',
            errorDetail: 'timeout',
            output: 'The runner went offline\nTry again',
        });
        await waitFor(() => expect(log()).toHaveTextContent('The runner went offline Try again Setup timed out'));
    });

    it('a done with no exit code and no lines reads exit -1', async () => {
        mount();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Run test' })).toBeEnabled());
        await userEvent.click(screen.getByRole('button', { name: 'Run test' }));
        await screen.findByText('Running…');
        push({ type: 'dry_run_done', dryRunId: 't-1', repoId: 'repo-1', status: 'error' });
        await waitFor(() => expect(log()).toHaveTextContent(/^Setup failed \(exit -1\)$/));
    });

    it('a 409 no_runner shows ApiErrorAlert with its hint', async () => {
        mount(() =>
            HttpResponse.json(
                {
                    error: 'No runner',
                    kind: 'conflict',
                    details: {
                        hint: {
                            kind: 'runner_offline',
                            message: 'Your runner laptop is offline',
                            fix: 'Start it with atlas-runner run.',
                            command: 'atlas-runner run',
                            link: null,
                        },
                    },
                },
                { status: 409 }
            )
        );
        await waitFor(() => expect(screen.getByRole('button', { name: 'Run test' })).toBeEnabled());
        await userEvent.click(screen.getByRole('button', { name: 'Run test' }));
        expect(await screen.findByText('Your runner laptop is offline')).toBeInTheDocument();
        expect(screen.getByText(/Start it with atlas-runner run\./)).toBeInTheDocument();
        expect(screen.queryByRole('log')).toBeNull();
    });

    it('Close calls onClose', async () => {
        const { onClose } = mount();
        await userEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(onClose).toHaveBeenCalled();
    });
});
