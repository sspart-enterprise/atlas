// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeProject, makeProjectRepo } from '../../test-utils/factories.js';
import { SetupTab, scriptSummary } from './SetupTab.js';
import { SspartToaster } from '@sspart/ui/feedback';
import * as apiModule from '../../api/api.js';

const BASE = '/api';
const PROJECT_ID = 'p1';

// ADR 0018 — setup scripts hang off a repo, so every fixture is a repo row.
const repo = (overrides = {}) => makeProjectRepo({ id: 'r1', name: 'atlas', ...overrides });

function mockRepos(rows: ReturnType<typeof makeProjectRepo>[]) {
    return http.get(`${BASE}/projects/${PROJECT_ID}/repos`, () => HttpResponse.json(rows));
}

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }));
afterEach(() => {
    server.resetHandlers();
    vi.restoreAllMocks();
});
afterAll(() => server.close());

async function openRepo(name: string) {
    fireEvent.click(await screen.findByRole('button', { name: `Edit setup scripts for ${name}` }));
    return screen.findByRole('dialog');
}

describe('scriptSummary', () => {
    it('counts lines and calls a blank script empty', () => {
        expect(scriptSummary('')).toBe('empty');
        expect(scriptSummary(null)).toBe('empty');
        expect(scriptSummary('  \n\n')).toBe('empty');
        expect(scriptSummary('echo hi')).toBe('1 line');
        expect(scriptSummary('a\nb\n')).toBe('2 lines');
    });
});

describe('SetupTab — list', () => {
    it('shows a loading spinner before the repos are fetched', () => {
        server.use(
            http.get(`${BASE}/projects/${PROJECT_ID}/repos`, async () => {
                await new Promise((r) => setTimeout(r, 50));
                return HttpResponse.json([repo()]);
            })
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        expect(screen.getByRole('status', { name: 'Loading repos' })).toBeInTheDocument();
    });

    it('says so when the repos fail to load, instead of spinning', async () => {
        server.use(http.get(`${BASE}/projects/${PROJECT_ID}/repos`, () => HttpResponse.json({ error: 'x' }, { status: 500 })));
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        expect(await screen.findByText(/Could not load this project's repos/)).toBeInTheDocument();
    });

    it('tells the Owner when the project has no repos to hold scripts', async () => {
        server.use(mockRepos([]));
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        expect(await screen.findByText(/no repos yet/i)).toBeInTheDocument();
    });

    it('lists every repo with what each of its two scripts holds, and no editors', async () => {
        server.use(
            mockRepos([
                repo({ id: 'r1', name: 'web', setup_sh_body: 'a\nb\nc', setup_ps1_body: '' }),
                repo({ id: 'r2', name: 'api', setup_sh_body: '', setup_ps1_body: 'Write-Host hi' }),
            ])
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const web = await screen.findByRole('button', { name: 'Edit setup scripts for web' });
        expect(web).toHaveTextContent('.sh · 3 lines');
        expect(web).toHaveTextContent('.ps1 · empty');
        const api = screen.getByRole('button', { name: 'Edit setup scripts for api' });
        expect(api).toHaveTextContent('.sh · empty');
        expect(api).toHaveTextContent('.ps1 · 1 line');
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
        expect(screen.getByText(/before the agent CLI starts/i)).toBeInTheDocument();
    });
});

describe('SetupTab — dialog', () => {
    it('opens the clicked repo with its two scripts and the secrets help collapsed', async () => {
        server.use(
            mockRepos([
                repo({ id: 'r1', name: 'web', setup_sh_body: 'echo web' }),
                repo({ id: 'r2', name: 'api', setup_sh_body: 'echo api', setup_ps1_body: 'Write-Host api' }),
            ])
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const dialog = await openRepo('api');
        expect(within(dialog).getByText('api')).toBeInTheDocument();
        expect(within(dialog).getByLabelText('Bash setup script')).toHaveValue('echo api');
        expect(within(dialog).getByLabelText('PowerShell setup script')).toHaveValue('Write-Host api');
        const help = within(dialog).getByText('Using secrets in your scripts').closest('details')!;
        expect(help.open).toBe(false);
        expect(help).toHaveTextContent('UPPER_SNAKE_CASE');
        expect(help).not.toHaveTextContent('[A-Za-z_]');
        expect(within(dialog).getByRole('button', { name: 'Save scripts' })).toBeDisabled();
    });

    it('saves both scripts of that repo, toasts, closes, and the list updates', async () => {
        let body: unknown;
        let stored = repo({ id: 'r2', name: 'api', setup_sh_body: '', setup_ps1_body: '' });
        server.use(
            http.get(`${BASE}/projects/${PROJECT_ID}/repos`, () => HttpResponse.json([stored])),
            http.patch(`${BASE}/projects/${PROJECT_ID}/repos/r2`, async ({ request }) => {
                body = await request.json();
                stored = { ...stored, ...(body as object) };
                return HttpResponse.json(stored);
            })
        );
        renderWithProviders(
            <>
                <SetupTab projectId={PROJECT_ID} />
                <SspartToaster />
            </>
        );
        const dialog = await openRepo('api');
        fireEvent.change(within(dialog).getByLabelText('Bash setup script'), { target: { value: 'npm ci\nnpm run build' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save scripts' }));
        expect(await screen.findByText('Setup scripts saved for api')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(body).toEqual({ setup_sh_body: 'npm ci\nnpm run build', setup_ps1_body: '', test_command: '' });
        await waitFor(() =>
            expect(screen.getByRole('button', { name: 'Edit setup scripts for api' })).toHaveTextContent('.sh · 2 lines')
        );
    });

    it('saves the repo test command alone, which makes the dialog dirty', async () => {
        let body: unknown;
        server.use(
            mockRepos([repo({ id: 'r1', name: 'web' })]),
            http.patch(`${BASE}/projects/${PROJECT_ID}/repos/r1`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(repo({ id: 'r1', name: 'web', test_command: 'make test' }));
            })
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const dialog = await openRepo('web');
        fireEvent.change(within(dialog).getByLabelText('Test command'), { target: { value: 'make test' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save scripts' }));
        await waitFor(() => expect(body).toMatchObject({ test_command: 'make test' }));
    });

    it('a failed save keeps the dialog and the edits, and says why', async () => {
        server.use(
            mockRepos([repo()]),
            http.patch(`${BASE}/projects/${PROJECT_ID}/repos/r1`, () => HttpResponse.json({ error: 'disk full' }, { status: 500 }))
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const dialog = await openRepo('atlas');
        fireEvent.change(within(dialog).getByLabelText('PowerShell setup script'), { target: { value: 'exit 1' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save scripts' }));
        expect(await within(dialog).findByText(/Could not save: .*disk full/)).toBeInTheDocument();
        expect(within(dialog).getByLabelText('PowerShell setup script')).toHaveValue('exit 1');
    });

    it('closing with unsaved edits asks first; Keep editing keeps them, Discard drops them', async () => {
        server.use(mockRepos([repo({ setup_sh_body: 'orig' })]));
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        let dialog = await openRepo('atlas');
        fireEvent.change(within(dialog).getByLabelText('Bash setup script'), { target: { value: 'changed' } });

        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(within(dialog).getByText('Discard your unsaved changes?')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
        expect(within(dialog).getByLabelText('Bash setup script')).toHaveValue('changed');

        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        dialog = await openRepo('atlas');
        expect(within(dialog).getByLabelText('Bash setup script')).toHaveValue('orig');
    });

    // W11 Task 11 + final fix: the test runs the saved script, so unsaved edits disable it,
    // with the reason as visible text tied by aria-describedby (no title).
    it('Test on my runner is disabled while the scripts are dirty, and mounts the test dialog only while open', async () => {
        server.use(
            mockRepos([repo({ setup_sh_body: 'orig' })]),
            http.get(`${BASE}/projects/${PROJECT_ID}`, () => HttpResponse.json({ id: PROJECT_ID, required_tools: [] })),
            http.get(`${BASE}/runners`, () => HttpResponse.json([]))
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const dialog = await openRepo('atlas');
        const test = within(dialog).getByRole('button', { name: 'Test on my runner' });
        expect(test).toBeEnabled();
        expect(test).not.toHaveAttribute('aria-describedby');
        expect(screen.queryByRole('dialog', { name: /Test atlas setup on my runner/ })).toBeNull();

        fireEvent.change(within(dialog).getByLabelText('Bash setup script'), { target: { value: 'changed' } });
        expect(test).toBeDisabled();
        expect(test).not.toHaveAttribute('title');
        const why = document.getElementById(test.getAttribute('aria-describedby')!);
        expect(why).toHaveTextContent('Save first: the test runs the saved script.');
        expect(why).toBeVisible();

        fireEvent.change(within(dialog).getByLabelText('Bash setup script'), { target: { value: 'orig' } });
        expect(test).toBeEnabled();
        fireEvent.click(test);
        const testDialog = await screen.findByRole('dialog', { name: 'Test atlas setup on my runner' });
        fireEvent.click(within(testDialog).getByRole('button', { name: 'Close' }));
        await waitFor(() =>
            expect(screen.queryByRole('dialog', { name: 'Test atlas setup on my runner' })).toBeNull()
        );
    });

    it('closing a clean dialog does not ask', async () => {
        server.use(mockRepos([repo()]));
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const dialog = await openRepo('atlas');
        fireEvent.keyDown(dialog, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('opens a repo whose scripts were never set as two blank editors', async () => {
        server.use(
            mockRepos([
                { ...repo(), setup_sh_body: null, setup_ps1_body: null } as unknown as ReturnType<
                    typeof makeProjectRepo
                >,
            ])
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const dialog = await openRepo('atlas');
        expect(within(dialog).getByLabelText('Bash setup script')).toHaveValue('');
        expect(within(dialog).getByLabelText('PowerShell setup script')).toHaveValue('');
        expect(within(dialog).getByRole('button', { name: 'Save scripts' })).toBeDisabled();
    });

    it('a clean dialog follows scripts saved elsewhere; a dirty one keeps the edits', async () => {
        let stored: Record<string, unknown> = { ...repo(), setup_sh_body: 'v1', setup_ps1_body: null };
        server.use(http.get(`${BASE}/projects/${PROJECT_ID}/repos`, () => HttpResponse.json([stored])));
        const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        });
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />, { queryClient });
        const dialog = await openRepo('atlas');
        const sh = within(dialog).getByLabelText('Bash setup script');
        expect(sh).toHaveValue('v1');

        stored = { ...stored, setup_sh_body: 'v2', setup_ps1_body: null };
        await act(() => queryClient.invalidateQueries());
        await waitFor(() => expect(sh).toHaveValue('v2'));

        fireEvent.change(sh, { target: { value: 'mine' } });
        stored = { ...stored, setup_sh_body: 'v3\nmore' };
        await act(() => queryClient.invalidateQueries());
        // The list behind the dialog has the new script; the dialog keeps the edit.
        await waitFor(() =>
            expect(
                screen.getByRole('button', { name: 'Edit setup scripts for atlas', hidden: true })
            ).toHaveTextContent('.sh · 2 lines')
        );
        expect(sh).toHaveValue('mine');
    });

    it('shows Saving… while the save is in flight', async () => {
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        server.use(
            mockRepos([repo()]),
            http.patch(`${BASE}/projects/${PROJECT_ID}/repos/r1`, async () => {
                await gate;
                return HttpResponse.json(repo({ setup_sh_body: 'x' }));
            })
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const dialog = await openRepo('atlas');
        fireEvent.change(within(dialog).getByLabelText('Bash setup script'), { target: { value: 'x' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save scripts' }));
        expect(await within(dialog).findByRole('button', { name: 'Saving…' })).toBeDisabled();
        release();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('a failed save with a non-Error reason says "unknown error"', async () => {
        server.use(mockRepos([repo()]));
        vi.spyOn(apiModule.api.projects, 'updateRepo').mockRejectedValueOnce('nope');
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        const dialog = await openRepo('atlas');
        fireEvent.change(within(dialog).getByLabelText('Bash setup script'), { target: { value: 'x' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save scripts' }));
        expect(await within(dialog).findByText(/Could not save: unknown error/)).toBeInTheDocument();
    });
});

describe('SetupTab — repo secrets', () => {
    it("opens the repo's own Secrets, read from its repo route", async () => {
        server.use(
            mockRepos([repo()]),
            http.get(`${BASE}/projects/${PROJECT_ID}`, () => HttpResponse.json(makeProject({ id: PROJECT_ID, name: 'Acme' }))),
            http.get(`${BASE}/projects/${PROJECT_ID}/repos/r1/env`, () =>
                HttpResponse.json({ vars: [{ key: 'REPO_ONLY', updated_at: '2026-01-01T00:00:00Z', has_value: true }] })
            )
        );
        renderWithProviders(<SetupTab projectId={PROJECT_ID} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Secrets for atlas' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText('Repo Secrets')).toBeInTheDocument();
        expect(await within(dialog).findByDisplayValue('REPO_ONLY')).toBeInTheDocument();
    });
});
