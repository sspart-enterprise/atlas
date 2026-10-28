import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IRunner } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { Runners } from './Runners.js';
import { RunnerConnect } from './RunnerConnect.js';

const BASE = 'http://localhost:3000/api';
const me = makeUser({ id: 'u-1', org_role: 'member', display_name: 'Mia Member' });

function runner(over: Partial<IRunner> = {}): IRunner {
    return {
        id: 'r-1',
        user_id: 'u-1',
        user_display_name: 'Mia Member',
        name: 'laptop',
        hostname: 'mia-mbp',
        os: 'darwin',
        version: '0.2.0',
        capabilities: { claude: true, copilot: false, ollama: true, gh: true, git: true, versions: {}, logged_in: { gh: false }, simulated: false },
        workspace_path: '/w',
        max_parallel_jobs: 2,
        status: 'online',
        last_seen_at: '2026-10-28T10:00:00.000Z',
        revoked_at: null,
        created_at: '2026-10-28T09:00:00.000Z',
        live_jobs: [
            { id: 'j1', runner_id: 'r-1', type: 'agent.run', status: 'running', workflow_run_id: 'w1', agent_run_id: 'a1', created_at: '', started_at: null, finished_at: null },
        ],
        ...over,
    };
}

describe('My runners', () => {
    it('lists my runners with status, CLIs, current jobs and Revoke', async () => {
        let revoked = '';
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners`, () => HttpResponse.json([runner()])),
            http.delete(`${BASE}/runners/:id`, ({ params }) => {
                revoked = String(params['id']);
                return new HttpResponse(null, { status: 204 });
            }),
        );
        renderWithProviders(<Runners />, { initialEntries: ['/runners'] });
        const row = await screen.findByTestId('runner-row-laptop');
        expect(within(row).getByText('Online')).toBeInTheDocument();
        expect(within(row).getByText('claude')).toBeInTheDocument();
        expect(within(row).getByText('agent.run')).toBeInTheDocument();
        expect(within(row).getByText(/isn’t logged into GitHub/)).toBeInTheDocument();
        expect(screen.getByText(/atlas-runner configure --url/)).toBeInTheDocument();
        // Spec §7.1: installed from this server, at its own version.
        expect(screen.getByText(new RegExp(`npm i -g --allow-scripts=node-pty,esbuild ${window.location.origin}/runner/atlas-runner.tgz`))).toBeInTheDocument();
        await userEvent.click(within(row).getByRole('button', { name: 'Revoke' }));
        await waitFor(() => expect(revoked).toBe('r-1'));
    });

    it('says no runner is online when none is', async () => {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners`, () => HttpResponse.json([runner({ status: 'offline', live_jobs: [] })])),
        );
        renderWithProviders(<Runners />, { initialEntries: ['/runners'] });
        expect(await screen.findByText(/No runner online/)).toBeInTheDocument();
        expect(within(screen.getByTestId('runner-row-laptop')).getByText('Idle')).toBeInTheDocument();
    });

    it('All runners is Not found for a member', async () => {
        server.use(http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)), http.get(`${BASE}/admin/runners`, () => HttpResponse.json([])));
        renderWithProviders(<Runners scope="all" />, { initialEntries: ['/admin/runners'] });
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
    });
});

describe('Connect runner', () => {
    it('shows the pending runner for the code in the link and approves it', async () => {
        let body: unknown = null;
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners/connect-requests/:code`, () =>
                HttpResponse.json({ user_code: 'KQ7M-2XPD', name: 'laptop', hostname: 'mia-mbp', os: 'darwin' }),
            ),
            http.post(`${BASE}/runners/approve`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json({ approved: true, runner_id: 'r-1' });
            }),
            http.get(`${BASE}/runners`, () => HttpResponse.json([])),
        );
        renderWithProviders(<RunnerConnect />, { initialEntries: ['/runners/connect?code=KQ7M-2XPD'] });
        expect(await screen.findByText(/“laptop”/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
        await waitFor(() => expect(body).toEqual({ user_code: 'KQ7M-2XPD', approve: true }));
    });

    it('explains an unknown code', async () => {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners/connect-requests/:code`, () =>
                HttpResponse.json({ error: 'This code is unknown or expired. Run atlas-runner configure again.', kind: 'not_found' }, { status: 404 }),
            ),
        );
        renderWithProviders(<RunnerConnect />, { initialEntries: ['/runners/connect?code=AAAA-BBBB'] });
        expect(await screen.findByText(/unknown or expired/)).toBeInTheDocument();
    });
});
