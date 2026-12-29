// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { QueryClient } from '@tanstack/react-query';
import type { IOnboardingStatus, OnboardingStepId } from '@atlas/shared';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeUser } from '../../test-utils/factories.js';
import { CURRENT_USER_KEY } from '../../hooks/useAuth.js';
import { GetStartedCard } from './GetStartedCard.js';

vi.mock('../projects/NewProjectModal.js', () => ({
    NewProjectModal: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
        open ? (
            <div role="dialog" aria-label="New project">
                <button onClick={onClose}>Close modal</button>
            </div>
        ) : null,
}));

const BASE = 'http://localhost:3000/api';
const MEMBER_STEPS: OnboardingStepId[] = ['runner', 'cli', 'project', 'first_pr'];
const ADMIN_STEPS: OnboardingStepId[] = [...MEMBER_STEPS, 'sso', 'git_credential'];

function status(ids: OnboardingStepId[], done: OnboardingStepId[] = [], over: Partial<IOnboardingStatus> = {}): IOnboardingStatus {
    return {
        steps: ids.map((id) => ({ id, done: done.includes(id) })),
        runner_id: null,
        runner_name: null,
        runner_simulated: false,
        quick_workflow_id: null,
        ...over,
    };
}

let requests = 0;
function renderCard(role: 'admin' | 'member', data: IOnboardingStatus, userId = 'u1') {
    requests = 0;
    server.use(
        http.get(`${BASE}/onboarding`, () => {
            requests++;
            return HttpResponse.json(data);
        })
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    // AuthGate renders the shell only once `me` is loaded, so the card always mounts with it.
    queryClient.setQueryData(CURRENT_USER_KEY, makeUser({ id: userId, org_role: role }));
    return renderWithProviders(<GetStartedCard />, { queryClient });
}

const card = async () => within(await screen.findByRole('region', { name: 'Get started' }));

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
});

describe('GetStartedCard (W11 Task 13)', () => {
    it('a member sees four steps and no "Your organisation" group', async () => {
        renderCard('member', status(MEMBER_STEPS, ['runner']));
        const c = await card();
        expect(c.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
            'Install a runner on your machine',
            'Log in to an AI CLI on that runner',
            'Join a project',
            'Run your first Task to a pull request',
        ]);
        expect(c.queryByText('Your organisation')).toBeNull();
        expect(c.getByText('1 of 4 done')).toBeInTheDocument();
    });

    it('an admin sees six steps, the org two under "Your organisation"', async () => {
        renderCard('admin', status(ADMIN_STEPS, ['runner', 'project']));
        const c = await card();
        expect(c.getByRole('heading', { name: 'Your organisation' })).toBeInTheDocument();
        expect(c.getByText('2 of 6 done')).toBeInTheDocument();
        // A done step keeps its title but drops its action.
        expect(c.getByRole('heading', { name: 'Add your first project' })).toBeInTheDocument();
        expect(c.queryByRole('button', { name: 'New project' })).toBeNull();
        expect(c.getByRole('link', { name: 'Admin → SSO' })).toHaveAttribute('href', '/admin/sso');
        expect(c.getByRole('link', { name: 'Service credentials' })).toHaveAttribute('href', '/admin/credentials');
    });

    it('ticks carry Done / Not done yet as text', async () => {
        renderCard('member', status(MEMBER_STEPS, ['runner', 'cli']));
        const c = await card();
        expect(c.getAllByText('Done')).toHaveLength(2);
        expect(c.getAllByText('Not done yet')).toHaveLength(2);
    });

    it('member actions: runner install + connect, My runners, Projects, New Task', async () => {
        renderCard('member', status(MEMBER_STEPS));
        const c = await card();
        expect(c.getByRole('link', { name: 'Approve a connection' })).toHaveAttribute('href', '/runners/connect');
        expect(c.getByRole('link', { name: 'My runners' })).toHaveAttribute('href', '/runners');
        expect(c.getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects');
        expect(c.getByRole('link', { name: 'New Task' })).toHaveAttribute('href', '/tasks/new');
        expect(c.queryByText(/ATLAS_AI_ENABLED=false/)).toBeNull();
    });

    it('with a runner and Quick change: Check <runner>, the simulated line, and New Task preselects the workflow', async () => {
        renderCard(
            'member',
            status(MEMBER_STEPS, ['runner'], {
                runner_id: 'r-1',
                runner_name: 'alice-laptop',
                runner_simulated: true,
                quick_workflow_id: 'wf quick',
            })
        );
        const c = await card();
        expect(c.getByRole('link', { name: 'Check alice-laptop' })).toHaveAttribute('href', '/runners/r-1');
        expect(c.getByText(/started with ATLAS_AI_ENABLED=false/)).toBeInTheDocument();
        expect(c.getByRole('link', { name: 'New Task' })).toHaveAttribute('href', '/tasks/new?workflow=wf%20quick');
    });

    it('an admin without Quick change is sent to add it; New project opens the modal', async () => {
        renderCard('admin', status(ADMIN_STEPS));
        const c = await card();
        expect(c.getByRole('link', { name: 'Add Quick change' })).toHaveAttribute(
            'href',
            '/agents/marketplace/workflows/quick'
        );
        await userEvent.click(c.getByRole('button', { name: 'New project' }));
        await userEvent.click(await screen.findByRole('button', { name: 'Close modal' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('hides when every step is done', async () => {
        renderCard('member', status(MEMBER_STEPS, MEMBER_STEPS));
        await waitFor(() => expect(requests).toBe(1));
        expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull();
    });

    it('Hide stores atlas.getStarted.dismissed.<userId> and the card disappears; it stays hidden next time', async () => {
        const { unmount } = renderCard('member', status(MEMBER_STEPS), 'u-7');
        const c = await card();
        await userEvent.click(c.getByRole('button', { name: 'Hide the Get started checklist' }));
        expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull();
        expect(window.localStorage.getItem('atlas.getStarted.dismissed.u-7')).toBe('1');
        unmount();
        renderCard('member', status(MEMBER_STEPS), 'u-7');
        await act(() => new Promise((r) => setTimeout(r, 50)));
        expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull();
        // Hidden from the start: the checklist is never fetched.
        expect(requests).toBe(0);
    });

    it('a localStorage that throws still renders the card', async () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('SecurityError');
        });
        renderCard('member', status(MEMBER_STEPS));
        expect(await card()).toBeTruthy();
    });

    it('M5: once hidden, no further /api/onboarding requests (past the 15 s poll)', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        renderCard('member', status(MEMBER_STEPS));
        const c = await card();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(15_500);
        });
        await waitFor(() => expect(requests).toBe(2));
        await userEvent.click(c.getByRole('button', { name: 'Hide the Get started checklist' }));
        const after = requests;
        await act(async () => {
            await vi.advanceTimersByTimeAsync(45_000);
        });
        expect(requests).toBe(after);
    });
});

describe('useOnboarding polling (W11 Task 13)', () => {
    it('stops polling once every step is done', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        let n = 0;
        server.use(
            http.get(`${BASE}/onboarding`, () => {
                n++;
                return HttpResponse.json(status(MEMBER_STEPS, n >= 2 ? MEMBER_STEPS : []));
            })
        );
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
        queryClient.setQueryData(CURRENT_USER_KEY, makeUser({ org_role: 'member' }));
        renderWithProviders(<GetStartedCard />, { queryClient });
        await card();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(15_500);
        });
        await waitFor(() => expect(n).toBe(2));
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
        });
        expect(n).toBe(2);
    });
});
