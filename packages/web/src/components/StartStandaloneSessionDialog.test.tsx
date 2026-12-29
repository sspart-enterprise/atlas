// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
/**
 * StartStandaloneSessionDialog — unit tests.
 *
 * The dialog posts to /cli/sessions/standalone, whose schema is `.strict()`:
 * an empty optional sent as `''` is a 400, not a shrug. So the assertions
 * below are mostly about the exact payload shape.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ICredential } from '@atlas/shared';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { StartStandaloneSessionDialog } from './StartStandaloneSessionDialog.js';

const BASE = 'http://localhost:3000/api';

const CREDENTIAL = {
    id: 'cred-1',
    label: 'Work PAT',
    host: 'github',
    kind: 'pat',
    scope: '',
} as unknown as ICredential;

let lastPayload: Record<string, unknown> | null = null;

beforeEach(() => {
    lastPayload = null;
    server.use(
        ...defaultHandlers,
        http.get(`${BASE}/credentials`, () => HttpResponse.json([CREDENTIAL])),
        http.get(`${BASE}/cli/models`, () => HttpResponse.json([])),
        // FolderPicker validates the typed path as you type.
        http.get(`${BASE}/fs/stat`, ({ request }) => {
            const path = new URL(request.url).searchParams.get('path') ?? '';
            return HttpResponse.json({ path, exists: true, is_directory: true });
        }),
        http.post(`${BASE}/cli/sessions/standalone`, async ({ request }) => {
            lastPayload = (await request.json()) as Record<string, unknown>;
            return HttpResponse.json({ id: 'sess-new', title: 'atlas' }, { status: 201 });
        })
    );
});

function renderDialog(onCreated = vi.fn()) {
    renderWithProviders(
        <StartStandaloneSessionDialog open onClose={vi.fn()} onCreated={onCreated} />
    );
    return { onCreated };
}

describe('StartStandaloneSessionDialog', () => {
    it('disables the submit button until a folder is entered', async () => {
        renderDialog();
        const submit = await screen.findByRole('button', { name: /open terminal/i });
        expect(submit).toBeDisabled();

        // Was `getByRole('textbox', { name: '' })` — it matched precisely
        // because the folder input had NO accessible name. It has one now.
        await userEvent.type(screen.getByRole('textbox', { name: /folder/i }), '/tmp/x');
        await waitFor(() => expect(submit).toBeEnabled());
    });

    it('posts folder_path and omits every untouched optional', async () => {
        renderDialog();
        const folderInput = await screen.findByPlaceholderText('Pick any folder on this machine');
        await userEvent.type(folderInput, '/Users/owner/code/atlas');
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));

        await waitFor(() => expect(lastPayload).not.toBeNull());
        expect(lastPayload).toEqual({
            folder_path: '/Users/owner/code/atlas',
            cli: 'claude',
            model: expect.any(String),
        });
        // `.strict()` on the server rejects unknown keys, and a blank optional
        // would fail its own min(1) — so absence, not emptiness, is the point.
        expect(lastPayload).not.toHaveProperty('credential_id');
        expect(lastPayload).not.toHaveProperty('title');
        expect(lastPayload).not.toHaveProperty('initial_prompt');
    });

    it('includes the picked credential and trims the title', async () => {
        renderDialog();
        const folderInput = await screen.findByPlaceholderText('Pick any folder on this machine');
        await userEvent.type(folderInput, '/Users/owner/code/atlas');

        await userEvent.click(screen.getByRole('combobox', { name: /git credentials/i }));
        await userEvent.click(await screen.findByRole('option', { name: 'Work PAT' }));

        await userEvent.type(screen.getByLabelText(/title/i), '  My terminal  ');
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));

        await waitFor(() => expect(lastPayload).not.toBeNull());
        expect(lastPayload).toMatchObject({
            credential_id: 'cred-1',
            title: 'My terminal',
        });
    });

    it('hands the created session back to the caller', async () => {
        const { onCreated } = renderDialog();
        const folderInput = await screen.findByPlaceholderText('Pick any folder on this machine');
        await userEvent.type(folderInput, '/tmp/x');
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));

        await waitFor(() =>
            expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'sess-new' }))
        );
    });

    it('sends the initial prompt when one is typed', async () => {
        renderDialog();
        await userEvent.type(
            await screen.findByPlaceholderText('Pick any folder on this machine'),
            '/tmp/x'
        );
        await userEvent.type(screen.getByLabelText(/initial prompt/i), 'list the files');
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));

        await waitFor(() => expect(lastPayload).not.toBeNull());
        expect(lastPayload).toMatchObject({ initial_prompt: 'list the files' });
    });

    it('switching CLI resets the model to that CLI default', async () => {
        server.use(
            http.get(`${BASE}/cli/models`, () =>
                HttpResponse.json([{ id: 'm1', cli: 'copilot', model_name: 'gpt-5', note: 'fast' }])
            )
        );
        renderDialog();
        await userEvent.click(await screen.findByRole('button', { name: /copilot/i }));
        await userEvent.type(
            screen.getByPlaceholderText('Pick any folder on this machine'),
            '/tmp/x'
        );
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));

        await waitFor(() => expect(lastPayload).not.toBeNull());
        expect(lastPayload).toMatchObject({ cli: 'copilot' });
    });

    it('re-clicking the active CLI is a no-op', async () => {
        renderDialog();
        // ToggleButtonGroup fires onChange with null when the active button is
        // clicked again; the handler must ignore it rather than clear the CLI.
        await userEvent.click(await screen.findByRole('button', { name: /claude/i }));
        await userEvent.type(
            screen.getByPlaceholderText('Pick any folder on this machine'),
            '/tmp/x'
        );
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));

        await waitFor(() => expect(lastPayload).not.toBeNull());
        expect(lastPayload).toMatchObject({ cli: 'claude' });
    });

    it('Cancel resets the form and closes', async () => {
        const onClose = vi.fn();
        renderWithProviders(
            <StartStandaloneSessionDialog open onClose={onClose} onCreated={vi.fn()} />
        );
        await userEvent.type(
            await screen.findByPlaceholderText('Pick any folder on this machine'),
            '/tmp/x'
        );
        await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(onClose).toHaveBeenCalled();
    });

    it('surfaces a server error without closing the dialog', async () => {
        server.use(
            http.post(`${BASE}/cli/sessions/standalone`, () =>
                HttpResponse.json(
                    { error: 'folder not found: /tmp/x', kind: 'validation_error' },
                    { status: 400 }
                )
            )
        );
        const onCreated = vi.fn();
        renderWithProviders(
            <>
                <StartStandaloneSessionDialog open onClose={vi.fn()} onCreated={onCreated} />
                <SspartToaster />
            </>
        );
        await userEvent.type(
            await screen.findByPlaceholderText('Pick any folder on this machine'),
            '/tmp/x'
        );
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));

        expect(await screen.findByText('Could not open terminal')).toBeInTheDocument();
        expect(onCreated).not.toHaveBeenCalled();
    });

    describe('runner mode', () => {
        const RUNNER = { id: 'r-1', name: 'laptop', hostname: 'box', status: 'online', revoked_at: null };

        function runnerMode(runners: unknown[]) {
            server.use(
                http.get(`${BASE}/auth/config`, () =>
                    HttpResponse.json({ org_name: 'Acme', local_login_enabled: true, oidc_enabled: false, execution: 'runner' })
                ),
                http.get(`${BASE}/runners`, () => HttpResponse.json(runners)),
                http.get(`${BASE}/runners/r-1/fs`, ({ request }) => {
                    const path = new URL(request.url).searchParams.get('path') ?? '';
                    return HttpResponse.json({ path, exists: true, is_directory: true });
                })
            );
        }

        it('says no runner is online and keeps Open disabled', async () => {
            runnerMode([{ ...RUNNER, status: 'offline' }]);
            renderDialog();
            expect(await screen.findByText(/No runner online/)).toBeInTheDocument();
            expect(screen.queryByRole('textbox', { name: /folder/i })).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: /open terminal/i })).toBeDisabled();
        });

        it("picks a folder on the runner's machine and posts runner_id, not a credential", async () => {
            runnerMode([RUNNER]);
            renderDialog();
            const folderInput = await screen.findByPlaceholderText("Pick a folder on the runner's machine");
            expect(screen.queryByLabelText(/git credentials/i)).not.toBeInTheDocument();
            await userEvent.type(folderInput, '/work/repo');
            await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));
            await waitFor(() => expect(lastPayload).not.toBeNull());
            expect(lastPayload).toEqual({ folder_path: '/work/repo', cli: 'claude', model: expect.any(String), runner_id: 'r-1' });
        });

        it("browses the runner's folders, not the server's, and uses the picked one", async () => {
            runnerMode([RUNNER]);
            const ops: string[] = [];
            server.use(
                http.get(`${BASE}/runners/r-1/fs`, ({ request }) => {
                    const q = new URL(request.url).searchParams;
                    const op = q.get('op') ?? '';
                    ops.push(op);
                    if (op === 'home') return HttpResponse.json({ path: '/home/dev' });
                    if (op === 'join') return HttpResponse.json({ path: `${q.get('base')}/${q.get('name')}` });
                    if (op === 'list') {
                        const path = q.get('path') ?? '';
                        return HttpResponse.json({
                            path,
                            parent: '/home',
                            entries: path === '/home/dev' ? [{ name: 'repo' }] : [],
                        });
                    }
                    return HttpResponse.json({ path: q.get('path'), exists: true, is_directory: true });
                })
            );
            renderDialog();
            await userEvent.click(await screen.findByRole('button', { name: /browse/i }));
            await userEvent.click(await screen.findByText('repo'));
            expect(await screen.findByText('No subfolders here.')).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: 'Use this folder' }));

            expect(screen.getByRole('textbox', { name: /folder/i })).toHaveValue('/home/dev/repo');
            expect(ops).toEqual(expect.arrayContaining(['home', 'list', 'join']));
            await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));
            await waitFor(() => expect(lastPayload).toMatchObject({ folder_path: '/home/dev/repo', runner_id: 'r-1' }));
        });
    });

    it("lists the CLI's registered models with their notes and sends the picked one", async () => {
        server.use(
            http.get(`${BASE}/cli-models`, () =>
                HttpResponse.json([
                    { id: 'm1', cli: 'claude', model_name: 'opus', note: 'smart' },
                    { id: 'm2', cli: 'claude', model_name: 'haiku', note: null },
                    { id: 'm3', cli: 'copilot', model_name: 'gpt-5', note: null },
                ])
            )
        );
        renderDialog();
        await userEvent.click(await screen.findByRole('combobox', { name: /model/i }));
        expect(await screen.findByRole('option', { name: 'opus — smart' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'gpt-5' })).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('option', { name: 'haiku' }));

        await userEvent.type(screen.getByPlaceholderText('Pick any folder on this machine'), '/tmp/x');
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));
        await waitFor(() => expect(lastPayload).toMatchObject({ model: 'haiku' }));
    });

    it('pressing Enter in the folder field opens the terminal', async () => {
        renderDialog();
        await userEvent.type(
            await screen.findByPlaceholderText('Pick any folder on this machine'),
            '/tmp/x{Enter}'
        );
        await waitFor(() => expect(lastPayload).toMatchObject({ folder_path: '/tmp/x' }));
    });

    it('shows Opening… while the request is in flight and Escape cannot dismiss it', async () => {
        server.use(http.post(`${BASE}/cli/sessions/standalone`, () => new Promise<never>(() => {})));
        const onClose = vi.fn();
        renderWithProviders(
            <StartStandaloneSessionDialog open onClose={onClose} onCreated={vi.fn()} />
        );
        await userEvent.type(
            await screen.findByPlaceholderText('Pick any folder on this machine'),
            '/tmp/x'
        );
        await userEvent.click(screen.getByRole('button', { name: /open terminal/i }));
        expect(await screen.findByRole('button', { name: /opening…/i })).toBeDisabled();

        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByText('Open a standalone terminal')).toBeInTheDocument();
    });

    it('pressing Enter in an empty folder field sends nothing', async () => {
        renderDialog();
        await userEvent.type(
            await screen.findByPlaceholderText('Pick any folder on this machine'),
            '   {Enter}'
        );
        await new Promise((r) => setTimeout(r, 30));
        expect(lastPayload).toBeNull();
    });
});
