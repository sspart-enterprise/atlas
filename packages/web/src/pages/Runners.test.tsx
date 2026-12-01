import { describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router-dom';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IRunner } from '@atlas/shared';
import { api } from '../api/api.js';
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
        labels: [],
        name: 'laptop',
        hostname: 'mia-mbp',
        os: 'darwin',
        version: '0.2.0',
        capabilities: { claude: true, copilot: false, ollama: true, codex: false, gemini: false, opencode: false, gh: true, glab: true, git: true, versions: {}, logged_in: { gh: false, glab: false, claude: null, codex: null, copilot: null, gemini: null, opencode: null }, simulated: false, arch: 'x64', tools: {}, env_keys: [], env_file: '', probed_at: '' },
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
        expect(within(row).getByText('glab')).toBeInTheDocument();
        expect(within(row).getByText(/isn’t logged into GitLab/)).toBeInTheDocument();
        expect(screen.getByText(/atlas-runner configure --url/)).toBeInTheDocument();
        // Installed from this server, at its own version.
        expect(screen.getByText(new RegExp(`curl -fsSLo atlas-runner.tgz ${window.location.origin}/runner/atlas-runner.tgz`))).toBeInTheDocument();
        expect(screen.getByText(/npm i -g --allow-scripts=node-pty,esbuild \.\/atlas-runner.tgz/)).toBeInTheDocument();
        await userEvent.click(within(row).getByRole('button', { name: 'Revoke' }));
        // It asks first: revoking disconnects the machine until it is approved again.
        expect(revoked).toBe('');
        await userEvent.click(await screen.findByRole('button', { name: 'Revoke runner' }));
        await waitFor(() => expect(revoked).toBe('r-1'));
    });

    // W11 Task 14: with zero runners the empty state replaces the "No runner online" alert.
    it('My runners with none: the empty state copies the install commands and scrolls to them', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        const scroll = vi.fn();
        Element.prototype.scrollIntoView = scroll;
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners`, () => HttpResponse.json([])),
        );
        renderWithProviders(<Runners />, { initialEntries: ['/runners'] });
        expect(await screen.findByText('No runners yet')).toBeInTheDocument();
        expect(screen.getByText('A runner does the work on your machine, with your own git, CLI logins and toolchains.')).toBeInTheDocument();
        expect(screen.queryByText(/No runner online/)).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: 'Copy install commands' }));
        expect(writeText).toHaveBeenCalledWith(expect.stringContaining('atlas-runner configure --url'));
        expect(scroll).toHaveBeenCalled();
        // A clipboard refusal is swallowed: the commands stay on the page to copy by hand.
        writeText.mockRejectedValueOnce(new Error('insecure context'));
        await userEvent.click(screen.getByRole('button', { name: 'Copy install commands' }));
        expect(writeText).toHaveBeenCalledTimes(2);
    });

    it('All runners with none: Add a shared runner scrolls to it; the text names the install guide, no link', async () => {
        const scroll = vi.fn();
        Element.prototype.scrollIntoView = scroll;
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ id: 'u-admin', org_role: 'admin' }))),
            http.get(`${BASE}/admin/runners`, () => HttpResponse.json([])),
            http.get(`${BASE}/runners`, () => HttpResponse.json([])),
        );
        renderWithProviders(<Runners scope="all" />, { initialEntries: ['/admin/runners'] });
        expect(await screen.findByText('No runners connected')).toBeInTheDocument();
        expect(screen.getByText(/docs\/guide\/install\.md, section 6/)).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: /install\.md/ })).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: 'Add a shared runner' }));
        expect(scroll).toHaveBeenCalled();
    });

    it('the runner name links to its page', async () => {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners`, () => HttpResponse.json([runner({})])),
        );
        renderWithProviders(<Runners />, { initialEntries: ['/runners'] });
        const row = await screen.findByTestId('runner-row-laptop');
        expect(within(row).getByRole('link', { name: 'laptop' })).toHaveAttribute('href', '/runners/r-1');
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

    it('All runners shows every person’s runners to an admin, revoked and unconnected ones included', async () => {
        const admin = makeUser({ id: 'u-a', org_role: 'admin', display_name: 'Ada Admin' });
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(admin)),
            http.get(`${BASE}/admin/runners`, () =>
                HttpResponse.json([
                    runner({
                        id: 'r-2',
                        name: 'ci-box',
                        user_display_name: 'Bob',
                        hostname: null,
                        os: null,
                        status: 'offline',
                        revoked_at: '2026-10-27T00:00:00.000Z',
                        last_seen_at: null,
                        capabilities: null,
                        live_jobs: [],
                    }),
                    runner({
                        id: 'r-3',
                        name: 'sim',
                        capabilities: { claude: false, copilot: true, ollama: false, codex: true, gemini: true, opencode: false, gh: false, glab: false, git: true, versions: {}, logged_in: { gh: false, glab: false, claude: null, codex: null, copilot: null, gemini: null, opencode: null }, simulated: true, arch: 'x64', tools: {}, env_keys: [], env_file: '', probed_at: '' },
                        live_jobs: [],
                    }),
                ]),
            ),
        );
        renderWithProviders(<Runners scope="all" />, { initialEntries: ['/admin/runners'] });
        const revoked = await screen.findByTestId('runner-row-ci-box');
        expect(screen.getByText('All runners')).toBeInTheDocument();
        expect(screen.getByRole('columnheader', { name: 'Person' })).toBeInTheDocument();
        expect(within(revoked).getByText('Bob')).toBeInTheDocument();
        expect(within(revoked).getByText('Revoked')).toBeInTheDocument();
        expect(within(revoked).getByText('Not connected yet')).toBeInTheDocument();
        expect(within(revoked).getByText('Never')).toBeInTheDocument();
        expect(within(revoked).getAllByText('—')).toHaveLength(2);
        expect(within(revoked).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
        const sim = screen.getByTestId('runner-row-sim');
        expect(within(sim).getByText('simulated')).toBeInTheDocument();
        expect(within(sim).getByText('copilot')).toBeInTheDocument();
        expect(within(sim).getByText('codex')).toBeInTheDocument();
        // W10 Task 12: a runner that reported gemini gets its chip.
        expect(within(sim).getByText('gemini')).toBeInTheDocument();
        expect(within(sim).queryByText('claude')).not.toBeInTheDocument();
        // gh not installed, so no "not logged into GitHub" nag.
        expect(within(sim).queryByText(/isn’t logged into GitHub/)).not.toBeInTheDocument();
        expect(within(sim).queryByText(/isn’t logged into GitLab/)).not.toBeInTheDocument();
        // The admin view has no Add runner card and no "none online" nag.
        expect(screen.queryByText('Add runner')).not.toBeInTheDocument();
        expect(screen.queryByText(/No runner online/)).not.toBeInTheDocument();
    });

    it('shows the error when the runner list fails to load', async () => {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners`, () => HttpResponse.json({ error: 'Runners are down' }, { status: 500 })),
        );
        renderWithProviders(<Runners />, { initialEntries: ['/runners'] });
        expect(await screen.findByRole('alert')).toHaveTextContent('Runners are down');
    });

    it('All runners is Not found for a member', async () => {
        server.use(http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)), http.get(`${BASE}/admin/runners`, () => HttpResponse.json([])));
        renderWithProviders(<Runners scope="all" />, { initialEntries: ['/admin/runners'] });
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
    });
});

describe('Shared runners on All runners', () => {
    const admin = makeUser({ id: 'u-a', org_role: 'admin', display_name: 'Ada Admin' });

    it('shows a shared runner with a Shared chip and its labels', async () => {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(admin)),
            http.get(`${BASE}/admin/runners`, () =>
                HttpResponse.json([runner({ id: 'r1', name: 'build-01', user_id: null, user_display_name: null, labels: ['linux', 'gpu'] })]),
            ),
        );
        renderWithProviders(<Runners scope="all" />, { initialEntries: ['/admin/runners'] });
        const row = await screen.findByTestId('runner-row-build-01');
        expect(within(row).getByText('Shared')).toBeInTheDocument();
        expect(within(row).getByText('linux')).toBeInTheDocument();
        expect(within(row).getByText('gpu')).toBeInTheDocument();
        expect(screen.getByText('Every runner connected to this install: each person’s, and shared runners with no owner.')).toBeInTheDocument();
        expect(screen.getByText('Add a shared runner')).toBeInTheDocument();
        expect(screen.getByText(/A shared runner keeps Tasks moving when their owner’s machine is off\./)).toBeInTheDocument();
    });

    it('Edit saves labels and Tasks at once', async () => {
        const update = vi.spyOn(api.runners, 'update');
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(admin)),
            http.get(`${BASE}/admin/runners`, () =>
                HttpResponse.json([
                    runner({ id: 'r1', name: 'build-01', user_id: null, user_display_name: null, labels: ['linux'] }),
                    runner({ id: 'r2', name: 'old', revoked_at: '2026-10-27T00:00:00.000Z' }),
                ]),
            ),
            http.patch(`${BASE}/admin/runners/:id`, () => HttpResponse.json(runner({ id: 'r1', labels: ['mac'], max_parallel_jobs: 6 }))),
        );
        renderWithProviders(<Runners scope="all" />, { initialEntries: ['/admin/runners'] });
        const row = await screen.findByTestId('runner-row-build-01');
        // Revoked runners have nothing left to edit.
        expect(within(screen.getByTestId('runner-row-old')).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        await userEvent.click(within(row).getByRole('button', { name: 'Edit' }));
        const dialog = await screen.findByRole('dialog', { name: 'Edit runner build-01' });
        const labels = within(dialog).getByRole('textbox', { name: 'Labels' });
        expect(labels).toHaveValue('linux');
        expect(within(dialog).getByText('Comma-separated, for example: linux, gpu')).toBeInTheDocument();
        await userEvent.clear(labels);
        await userEvent.type(labels, 'mac');
        const slots = within(dialog).getByRole('spinbutton', { name: 'Tasks at once' });
        expect(slots).toHaveValue(2);
        expect(within(dialog).getByText('Queued Tasks this runner works on at the same time')).toBeInTheDocument();
        await userEvent.clear(slots);
        await userEvent.type(slots, '6');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(update).toHaveBeenCalledWith('r1', { labels: ['mac'], max_parallel_jobs: 6 }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        update.mockRestore();
    });

    it('Edit refuses a bad label or an out-of-range count without saving', async () => {
        const update = vi.spyOn(api.runners, 'update');
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(admin)),
            http.get(`${BASE}/admin/runners`, () => HttpResponse.json([runner({ id: 'r1', name: 'build-01', user_id: null, user_display_name: null })])),
        );
        renderWithProviders(<Runners scope="all" />, { initialEntries: ['/admin/runners'] });
        await userEvent.click(within(await screen.findByTestId('runner-row-build-01')).getByRole('button', { name: 'Edit' }));
        const dialog = await screen.findByRole('dialog');
        await userEvent.type(within(dialog).getByRole('textbox', { name: 'Labels' }), '-bad');
        const slots = within(dialog).getByRole('spinbutton', { name: 'Tasks at once' });
        await userEvent.clear(slots);
        await userEvent.type(slots, '33');
        expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
        expect(update).not.toHaveBeenCalled();
        update.mockRestore();
    });

    it('My runners has no Edit button', async () => {
        server.use(http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)), http.get(`${BASE}/runners`, () => HttpResponse.json([runner()])));
        renderWithProviders(<Runners />, { initialEntries: ['/runners'] });
        const row = await screen.findByTestId('runner-row-laptop');
        expect(within(row).getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
        expect(within(row).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
        expect(screen.getByText('Queued Tasks you own run on your runners first. With none free, they wait, or run on a shared runner if the project allows it.')).toBeInTheDocument();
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
        expect(screen.getByText('mia-mbp')).toBeInTheDocument();
        expect(screen.getByText('macOS')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Connect runner' }));
        await waitFor(() => expect(body).toEqual({ user_code: 'KQ7M-2XPD', approve: true }));
    });

    it('denies a runner without a hostname and says it will not connect', async () => {
        let body: unknown = null;
        let lookups = 0;
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners/connect-requests/:code`, () => {
                lookups++;
                return HttpResponse.json({ user_code: 'KQ7M-2XPD', name: 'box', hostname: null, os: null });
            }),
            http.post(`${BASE}/runners/approve`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json({ approved: false });
            }),
        );
        renderWithProviders(<RunnerConnect />, { initialEntries: ['/runners/connect'] });
        // No code in the link: type it (lower case is upper-cased for the user).
        await userEvent.type(screen.getByRole('textbox', { name: 'Code' }), 'kq7m-2xpd');
        expect(screen.getByRole('textbox', { name: 'Code' })).toHaveValue('KQ7M-2XPD');
        expect((await screen.findByText(/to Mia Member\?/)).textContent).toBe('Connect runner “box” to Mia Member?');
        expect(screen.getByText('unknown OS')).toBeInTheDocument();
        expect(screen.getByText('unknown')).toBeInTheDocument();
        const before = lookups;
        await userEvent.click(screen.getByRole('button', { name: 'Deny' }));
        expect(await screen.findByText(/Denied. The runner will not connect./)).toBeInTheDocument();
        expect(body).toEqual({ user_code: 'KQ7M-2XPD', approve: false });
        expect(screen.queryByRole('button', { name: 'Connect runner' })).not.toBeInTheDocument();
        // The spent code is not looked up again (the server would 404 it).
        await new Promise((r) => setTimeout(r, 50));
        expect(lookups).toBe(before);
    });

    it('shows why an approval failed', async () => {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/runners/connect-requests/:code`, () =>
                HttpResponse.json({ user_code: 'KQ7M-2XPD', name: 'laptop', hostname: 'mia-mbp', os: 'linux' }),
            ),
            http.post(`${BASE}/runners/approve`, () => HttpResponse.json({ error: 'Code already used' }, { status: 409 })),
        );
        renderWithProviders(<RunnerConnect />, { initialEntries: ['/runners/connect?code=KQ7M-2XPD'] });
        await userEvent.click(await screen.findByRole('button', { name: 'Connect runner' }));
        expect(await screen.findByText('Code already used')).toBeInTheDocument();
    });

    function mountConnect(who: ReturnType<typeof makeUser>, existing: IRunner[] = []) {
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(who)),
            http.get(`${BASE}/runners/connect-requests/:code`, () =>
                HttpResponse.json({ user_code: 'KQ7M-2XPD', name: 'build-01', hostname: 'ci-host', os: 'linux' }),
            ),
            http.post(`${BASE}/runners/approve`, () => HttpResponse.json({ approved: true, runner_id: 'r-9' })),
            http.get(`${BASE}/runners`, () => HttpResponse.json([])),
            http.get(`${BASE}/admin/runners`, () => HttpResponse.json(existing)),
        );
        renderWithProviders(
            <Routes>
                <Route path="/runners/connect" element={<RunnerConnect />} />
                <Route path="/runners" element={<>My runners page</>} />
                <Route path="/admin/runners" element={<>All runners page</>} />
            </Routes>,
            { initialEntries: ['/runners/connect?code=KQ7M-2XPD'] },
        );
    }

    it('a member sees no Shared runner checkbox', async () => {
        mountConnect(me);
        expect(await screen.findByText(/“build-01”/)).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: /shared runner/i })).toBeNull();
    });

    it('an org admin approves as shared with labels', async () => {
        const approve = vi.spyOn(api.runners, 'approve');
        mountConnect(makeUser({ id: 'u-a', org_role: 'admin', display_name: 'Ada Admin' }));
        await screen.findByText(/“build-01”/);
        expect(screen.queryByRole('textbox', { name: 'Labels' })).toBeNull();
        await userEvent.click(screen.getByRole('checkbox', { name: 'Shared runner: no owner, runs Tasks for projects that allow shared runners' }));
        expect(screen.getByText(/as a shared runner\?/).textContent).toBe('Connect runner “build-01” on ci-host as a shared runner?');
        expect(screen.getByText(/It will run Tasks from every project that allows shared runners/)).toBeInTheDocument();
        expect(screen.getByText('Comma-separated, for example: linux, gpu')).toBeInTheDocument();
        await userEvent.type(screen.getByRole('textbox', { name: 'Labels' }), 'Linux, gpu');
        await userEvent.click(screen.getByRole('button', { name: 'Connect runner' }));
        await waitFor(() => expect(approve).toHaveBeenCalledWith('KQ7M-2XPD', true, { labels: ['linux', 'gpu'] }));
        expect(await screen.findByText('All runners page')).toBeInTheDocument();
        approve.mockRestore();
    });

    it('warns when a shared approve replaces an existing shared runner of that name', async () => {
        mountConnect(makeUser({ id: 'u-a', org_role: 'admin' }), [
            runner({ id: 'r-old', name: 'build-01', user_id: null, user_display_name: null }),
            runner({ id: 'r-p', name: 'other', user_id: 'u-1' }),
        ]);
        await screen.findByText(/“build-01”/);
        expect(screen.queryByText(/replaces existing shared runner/)).toBeNull();
        await userEvent.click(screen.getByRole('checkbox', { name: /Shared runner/ }));
        expect(await screen.findByText('This replaces existing shared runner build-01: its old process is disconnected.')).toBeInTheDocument();
    });

    it('refuses a bad label before connecting', async () => {
        const approve = vi.spyOn(api.runners, 'approve');
        mountConnect(makeUser({ id: 'u-a', org_role: 'admin' }));
        await screen.findByText(/“build-01”/);
        await userEvent.click(screen.getByRole('checkbox', { name: /Shared runner/ }));
        await userEvent.type(screen.getByRole('textbox', { name: 'Labels' }), '-gpu');
        expect(screen.getByRole('button', { name: 'Connect runner' })).toBeDisabled();
        expect(approve).not.toHaveBeenCalled();
        approve.mockRestore();
    });

    it('a personal approve sends no shared argument', async () => {
        const approve = vi.spyOn(api.runners, 'approve');
        mountConnect(makeUser({ id: 'u-a', org_role: 'admin' }));
        await userEvent.click(await screen.findByRole('button', { name: 'Connect runner' }));
        await waitFor(() => expect(approve).toHaveBeenCalledWith('KQ7M-2XPD', true, undefined));
        expect(await screen.findByText('My runners page')).toBeInTheDocument();
        approve.mockRestore();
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
