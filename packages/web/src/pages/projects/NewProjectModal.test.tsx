// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import * as apiModule from '../../api/api.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import type * as RouterModule from 'react-router-dom';
import { NewProjectModal } from './NewProjectModal.js';

const BASE = 'http://localhost:3000/api';

const navigate = vi.fn();
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof RouterModule>('react-router-dom');
    return { ...actual, useNavigate: () => navigate };
});

function mount(onClose = vi.fn()) {
    renderWithProviders(<NewProjectModal open onClose={onClose} />);
    return { onClose };
}

beforeEach(() => {
    navigate.mockClear();
    server.use(
        http.get(`${BASE}/projects/prefix-available`, () =>
            HttpResponse.json({ available: true })
        )
    );
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('NewProjectModal', () => {
    // ADR 0018 made a project a container of equal repos; creation still asked
    // for one repo URL, a credential and a branch. A project is a wrapper now.
    it('asks for a name, key and description — and nothing about repos', async () => {
        mount();
        expect(screen.getByLabelText(/^Name/)).toBeInTheDocument();
        expect(screen.getByLabelText(/Issue key prefix/)).toBeInTheDocument();
        expect(screen.getByLabelText(/Description/)).toBeInTheDocument();

        expect(screen.queryByLabelText(/Repository URL/i)).not.toBeInTheDocument();
        expect(screen.queryByLabelText(/credential/i)).not.toBeInTheDocument();
        expect(screen.queryByLabelText(/Default branch/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/Use existing folder/i)).not.toBeInTheDocument();
    });

    it('derives the key from the name until it is typed over', async () => {
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        expect(screen.getByLabelText(/Issue key prefix/)).toHaveValue('ATL');

        await userEvent.clear(screen.getByLabelText(/Issue key prefix/));
        await userEvent.type(screen.getByLabelText(/Issue key prefix/), 'XYZ');
        await userEvent.type(screen.getByLabelText(/^Name/), ' Two');
        expect(screen.getByLabelText(/Issue key prefix/)).toHaveValue('XYZ');
    });

    it('creates the project and lands on its Repos tab', async () => {
        let body: unknown;
        server.use(
            http.post(`${BASE}/projects`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json({ id: 'p9', name: 'Atlas Web' }, { status: 201 });
            })
        );
        const { onClose } = mount();

        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        await screen.findByText(/Available\./);
        await userEvent.click(screen.getByRole('button', { name: /Create project/i }));

        await waitFor(() => expect(navigate).toHaveBeenCalledWith('/projects/p9?tab=repos'));
        expect(body).toEqual({ name: 'Atlas Web', issue_key_prefix: 'ATL' });
        expect(onClose).toHaveBeenCalled();
    });

    it("doesn't hang on \"Checking availability…\" when the probe fails", async () => {
        server.use(
            http.get(`${BASE}/projects/prefix-available`, () => HttpResponse.error())
        );
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        expect(await screen.findByText(/Couldn't check availability/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Create project/i })).toBeEnabled();
    });

    it('refuses a prefix another project already holds', async () => {
        server.use(
            http.get(`${BASE}/projects/prefix-available`, () =>
                HttpResponse.json({ available: false, reason: 'in_use', conflict: 'Atlas API' })
            )
        );
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');

        expect(await screen.findByText(/Already used by "Atlas API"/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Create project/i })).toBeDisabled();
    });

    it('surfaces a server error instead of navigating', async () => {
        server.use(
            http.post(`${BASE}/projects`, () =>
                HttpResponse.json({ error: 'Workspace path is not set' }, { status: 400 })
            )
        );
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        await screen.findByText(/Available\./);
        await userEvent.click(screen.getByRole('button', { name: /Create project/i }));

        expect(await screen.findByText(/Workspace path is not set/)).toBeInTheDocument();
        expect(navigate).not.toHaveBeenCalled();
    });

    it('sends a trimmed description when one is given', async () => {
        let body: unknown;
        server.use(
            http.post(`${BASE}/projects`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json({ id: 'p9' }, { status: 201 });
            })
        );
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        await userEvent.type(screen.getByLabelText(/Description/), '  The web app  ');
        await screen.findByText(/Available\./);
        await userEvent.click(screen.getByRole('button', { name: /Create project/i }));
        await waitFor(() =>
            expect(body).toEqual({
                name: 'Atlas Web',
                issue_key_prefix: 'ATL',
                description: 'The web app',
            })
        );
    });

    it('a prefix taken between the probe and Create marks the key as used', async () => {
        server.use(
            http.post(`${BASE}/projects`, () =>
                HttpResponse.json({ error: 'Issue key prefix ATL is already in use' }, { status: 409 })
            )
        );
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        await screen.findByText(/Available\./);
        await userEvent.click(screen.getByRole('button', { name: /Create project/i }));

        expect(await screen.findByText('Already used by "another project"')).toBeInTheDocument();
        expect(screen.getByText('Issue key prefix ATL is already in use')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Create project/i })).toBeDisabled();
    });

    it('a non-Error failure shows a generic message', async () => {
        vi.spyOn(apiModule.api.projects, 'create').mockRejectedValueOnce('nope');
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        await screen.findByText(/Available\./);
        await userEvent.click(screen.getByRole('button', { name: /Create project/i }));
        expect(await screen.findByText('Could not create the project')).toBeInTheDocument();
        expect(navigate).not.toHaveBeenCalled();
    });

    it('a prefix in use by a project the caller cannot see names no project', async () => {
        server.use(
            http.get(`${BASE}/projects/prefix-available`, () =>
                HttpResponse.json({ available: false, reason: 'in_use' })
            )
        );
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        expect(await screen.findByText('Already used by "another project"')).toBeInTheDocument();
    });

    it('a prefix the server calls invalid is flagged, not offered', async () => {
        server.use(
            http.get(`${BASE}/projects/prefix-available`, () =>
                HttpResponse.json({ available: false, reason: 'invalid' })
            )
        );
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        expect(await screen.findByText(/no digits or symbols/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Create project/i })).toBeDisabled();
    });

    it('ignores a probe answer for a prefix that has since changed', async () => {
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        let atl: 'idle' | 'asked' | 'answered' = 'idle';
        server.use(
            http.get(`${BASE}/projects/prefix-available`, async ({ request }) => {
                const prefix = new URL(request.url).searchParams.get('prefix');
                if (prefix === 'ATL') {
                    atl = 'asked';
                    await gate;
                    atl = 'answered';
                    return HttpResponse.json({ available: false, reason: 'in_use', conflict: 'Old' });
                }
                return HttpResponse.json({ available: true });
            })
        );
        mount();
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas');
        // Let the ATL probe go out (after the debounce), then switch the key.
        await waitFor(() => expect(atl).toBe('asked'));
        const prefix = screen.getByLabelText(/Issue key prefix/);
        await userEvent.clear(prefix);
        await userEvent.type(prefix, 'XYZ');
        expect(await screen.findByText(/Available\. New items will be XYZ-1/)).toBeInTheDocument();
        release();
        await waitFor(() => expect(atl).toBe('answered'));
        await new Promise((r) => setTimeout(r, 20));
        expect(screen.queryByText(/Already used by/)).not.toBeInTheDocument();
    });

    it('closing clears the form for the next open', async () => {
        const onClose = vi.fn();
        const { rerender } = renderWithProviders(<NewProjectModal open onClose={onClose} />);
        await userEvent.type(screen.getByLabelText(/^Name/), 'Atlas Web');
        await userEvent.type(screen.getByLabelText(/Description/), 'Notes');
        rerender(<NewProjectModal open={false} onClose={onClose} />);
        rerender(<NewProjectModal open onClose={onClose} />);
        expect(await screen.findByLabelText(/^Name/)).toHaveValue('');
        expect(screen.getByLabelText(/Description/)).toHaveValue('');
        expect(screen.getByLabelText(/Issue key prefix/)).toHaveValue('');
    });
});
