// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { IProjectRepo } from '@atlas/shared';
import { makeProject, makeProjectRepo, makeUser } from '../../test-utils/factories.js';
import * as apiModule from '../../api/api.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { ProjectReposCard } from './ProjectReposCard.js';

const BASE = 'http://localhost:3000/api';

const PROJECT = makeProject({ id: 'p1', name: 'Acme' });

const API = makeProjectRepo({
    name: 'api',
    git_url: 'https://github.com/acme/api.git',
    git_path: '/ws/api',
    credential_id: 'cred-1',
});
const WEB = makeProjectRepo({
    id: 'r-web',
    name: 'web',
    git_url: 'https://github.com/acme/web.git',
    git_path: '/ws/web',
    default_branch: 'develop',
});
const CREDENTIAL = {
    id: 'cred-1',
    label: 'My PAT',
    host: 'github',
    kind: 'pat',
    scope: 'repo',
    username: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
};

const ROW_ACTIONS = ['Edit', 'Pull from remote…', 'Open folder', 'Remove'];

/** Serves the list from a mutable array so a POST / DELETE shows on refetch. */
function mockRepos(initial: IProjectRepo[]) {
    const rows = [...initial];
    server.use(
        http.get(`${BASE}/projects/p1/repos`, () => HttpResponse.json(rows)),
        http.get(`${BASE}/credentials`, () => HttpResponse.json([CREDENTIAL])),
        http.get(`${BASE}/credentials/:id/repos`, () => HttpResponse.json({ supported: true, repos: [] })),
        http.get(`${BASE}/fs/stat`, () => HttpResponse.json({ exists: true, is_directory: true })),
        http.get(`${BASE}/projects/folder-origin`, () => HttpResponse.json({ origin: null }))
    );
    return rows;
}

/** Signed in from the first paint: the Add repo dialog's server-folder mode is org admins'. */
function renderCard(user = makeUser()) {
    return renderWithProviders(
        <>
            <ProjectReposCard project={PROJECT} displayId="ACM" />
            <SspartToaster />
        </>,
        { user }
    );
}

/** Opens a row's kebab menu and returns the open <Menu>. */
async function openRowMenu(repoName: string) {
    fireEvent.click(await screen.findByRole('button', { name: `Actions for ${repoName}` }));
    return screen.findByRole('menu');
}

async function clickRowAction(repoName: string, action: string) {
    const menu = await openRowMenu(repoName);
    fireEvent.click(within(menu).getByRole('menuitem', { name: action }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
}

/** The Advanced accordion holds clone and connect; Link (the default) lists repos instead of a URL field. */
function openAdvanced(dialog: HTMLElement, mode: RegExp) {
    const summary = within(dialog).getByRole('button', { name: 'Advanced' });
    if (summary.getAttribute('aria-expanded') !== 'true') fireEvent.click(summary);
    fireEvent.click(within(dialog).getByRole('button', { name: mode }));
}

async function openClone(dialog: HTMLElement) {
    openAdvanced(dialog, /clone on the server/i);
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Paste URL instead' }));
}

async function fillConnectForm() {
    fireEvent.click(await screen.findByRole('button', { name: /add repo/i }));
    const dialog = await screen.findByRole('dialog');
    openAdvanced(dialog, /use existing folder/i);
    fireEvent.change(within(dialog).getByLabelText('Existing folder'), {
        target: { value: '/ws/web' },
    });
    fireEvent.change(within(dialog).getByLabelText(/repository url/i), {
        target: { value: 'https://github.com/acme/web.git' },
    });
    // The name follows the URL until typed over.
    await waitFor(() => expect(within(dialog).getByLabelText(/^name/i)).toHaveValue('web'));
    return dialog;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('ProjectReposCard', () => {
    it('a failed repo load says so with Retry, and Retry recovers', async () => {
        let fail = true;
        mockRepos([]);
        server.use(
            http.get(`${BASE}/projects/p1/repos`, () =>
                fail
                    ? HttpResponse.json({ error: 'db down' }, { status: 500 })
                    : HttpResponse.json([])
            )
        );
        renderCard();
        expect(await screen.findByText(/Could not load the repos/)).toBeInTheDocument();
        expect(screen.queryByText('No repos yet')).not.toBeInTheDocument();
        fail = false;
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByText('No repos yet')).toBeInTheDocument();
    });

    it('lists the repos; no repo is primary and every row offers the same actions', async () => {
        mockRepos([API, WEB]);
        renderCard();

        const apiRow = await screen.findByTestId('repo-row-api');
        expect(within(apiRow).getByText('github.com/acme/api')).toHaveAttribute(
            'href',
            'https://github.com/acme/api.git'
        );
        // ADR 0018 — the "Primary" chip is gone; the repos are all equal.
        expect(screen.queryByText('Primary')).toBeNull();

        const webRow = screen.getByTestId('repo-row-web');
        expect(within(webRow).getByText('develop')).toBeInTheDocument();

        // Both rows — including the first, which used to be the locked-down
        // primary — carry the same menu.
        for (const name of ['api', 'web']) {
            const menu = await openRowMenu(name);
            for (const action of ROW_ACTIONS) {
                expect(within(menu).getByRole('menuitem', { name: action })).toBeInTheDocument();
            }
            fireEvent.keyDown(menu, { key: 'Escape' });
            await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
        }
    });

    it('shows an empty state when the project has no repos', async () => {
        mockRepos([]);
        renderCard();

        expect(await screen.findByText('No repos yet')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /add repo/i })).toBeInTheDocument();
    });

    it('connects a local clone and shows it in the list', async () => {
        const rows = mockRepos([API]);
        let body: unknown;
        server.use(
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                body = await request.json();
                rows.push(WEB);
                return HttpResponse.json(WEB, { status: 201 });
            })
        );
        renderCard();

        const dialog = await fillConnectForm();
        const submit = within(dialog).getByRole('button', { name: /verify & add/i });
        await waitFor(() => expect(submit).toBeEnabled());
        fireEvent.click(submit);

        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(body).toEqual({
            mode: 'connect',
            name: 'web',
            folder_path: '/ws/web',
            repo_url: 'https://github.com/acme/web.git',
            credential_id: 'cred-1',
        });
        expect(await screen.findByTestId('repo-row-web')).toBeInTheDocument();
        expect(screen.getByText('Repo added — web')).toBeInTheDocument();
    });

    it('renders a failed connect check like the New project dialog', async () => {
        mockRepos([API]);
        server.use(
            http.post(`${BASE}/projects/p1/repos`, () =>
                HttpResponse.json(
                    {
                        ok: false,
                        checks: {
                            folder_exists: true,
                            has_git: true,
                            origin_matches: false,
                            ls_remote_ok: false,
                        },
                        error_kind: 'origin_mismatch',
                        folder_origin: 'https://github.com/acme/other.git',
                        head_branch: 'main',
                        head_sha: 'abc1234',
                    },
                    { status: 400 }
                )
            )
        );
        renderCard();

        const dialog = await fillConnectForm();
        const submit = within(dialog).getByRole('button', { name: /verify & add/i });
        await waitFor(() => expect(submit).toBeEnabled());
        fireEvent.click(submit);

        expect(await within(dialog).findByText('Remote URL mismatch')).toBeInTheDocument();
        expect(within(dialog).getAllByText(/acme\/other\.git/).length).toBeGreaterThan(0);
        // Back to the form to fix the details.
        fireEvent.click(within(dialog).getByRole('button', { name: /edit details/i }));
        expect(within(dialog).getByLabelText(/repository url/i)).toBeInTheDocument();
    });

    it('clones a repo and closes when the clone registers it', async () => {
        const rows = mockRepos([API]);
        let body: unknown;
        server.use(
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                body = await request.json();
                const { clone_id } = body as { clone_id: string };
                return HttpResponse.json(
                    { clone_id, destination: '/ws/acme-web' },
                    { status: 202 }
                );
            })
        );
        renderCard();

        fireEvent.click(await screen.findByRole('button', { name: /add repo/i }));
        const dialog = await screen.findByRole('dialog');
        await openClone(dialog);
        fireEvent.change(within(dialog).getByLabelText(/repository url/i), {
            target: { value: 'https://github.com/acme/web.git' },
        });
        const submit = within(dialog).getByRole('button', { name: /clone repo/i });
        await waitFor(() => expect(submit).toBeEnabled());
        fireEvent.click(submit);

        expect(await within(dialog).findByText('Cloning…')).toBeInTheDocument();
        expect(body).toEqual({
            mode: 'clone',
            name: 'web',
            repo_url: 'https://github.com/acme/web.git',
            credential_id: 'cred-1',
            default_branch: 'main',
            clone_id: expect.stringMatching(/^[0-9a-f]{32}$/),
        });
        const cloneId = (body as { clone_id: string }).clone_id;

        rows.push(WEB);
        const pushSse = (window as Window & { __pushSse?: (e: object) => void }).__pushSse;
        act(() => pushSse?.({ type: 'clone_completed', cloneId, status: 'ready', repo: WEB }));

        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(await screen.findByTestId('repo-row-web')).toBeInTheDocument();
    });

    it('removes a repo after confirming', async () => {
        const rows = mockRepos([API, WEB]);
        let deleted = false;
        server.use(
            http.delete(`${BASE}/projects/p1/repos/r-web`, () => {
                deleted = true;
                rows.pop();
                return new HttpResponse(null, { status: 204 });
            })
        );
        renderCard();

        await clickRowAction('web', 'Remove');
        const confirm = await screen.findByRole('dialog');
        expect(within(confirm).getByText('Remove web?')).toBeInTheDocument();
        fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));

        await waitFor(() => expect(deleted).toBe(true));
        await waitFor(() => expect(screen.queryByTestId('repo-row-web')).toBeNull());
    });

    it('removes the LAST repo too — the folder stays on disk', async () => {
        const rows = mockRepos([API]);
        let deleted = false;
        server.use(
            http.delete(`${BASE}/projects/p1/repos/${API.id}`, () => {
                deleted = true;
                rows.pop();
                return new HttpResponse(null, { status: 204 });
            })
        );
        renderCard();

        await clickRowAction('api', 'Remove');
        const confirm = await screen.findByRole('dialog');
        expect(within(confirm).getByText('Remove api?')).toBeInTheDocument();
        expect(within(confirm).getByText(/folder stays on disk/i)).toBeInTheDocument();
        fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));

        await waitFor(() => expect(deleted).toBe(true));
        await waitFor(() => expect(screen.queryByTestId('repo-row-api')).toBeNull());
        expect(await screen.findByText('No repos yet')).toBeInTheDocument();
    });

    it('swaps a repo’s git credential from the Edit dialog', async () => {
        mockRepos([API, WEB]);
        let body: unknown;
        server.use(
            http.patch(`${BASE}/projects/p1/repos/r-web`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json({ ...WEB, credential_id: 'cred-1' });
            })
        );
        renderCard();

        await clickRowAction('web', 'Edit');
        const dialog = await screen.findByRole('dialog');
        fireEvent.mouseDown(await within(dialog).findByRole('combobox'));
        fireEvent.click(await screen.findByRole('option', { name: /My PAT/ }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

        await waitFor(() =>
            expect(body).toEqual({ default_branch: 'develop', credential_id: 'cred-1' })
        );
    });

    it('the Edit dialog offers only credentials of the repo’s provider', async () => {
        const gl = makeProjectRepo({ id: 'r-gl', name: 'gl', provider: 'gitlab', git_url: 'https://gitlab.com/acme/gl.git' });
        mockRepos([gl]);
        server.use(
            http.get(`${BASE}/credentials`, () =>
                HttpResponse.json([CREDENTIAL, { ...CREDENTIAL, id: 'cred-gl', label: 'GL bot', host: 'gitlab' }])
            )
        );
        renderCard();

        await clickRowAction('gl', 'Edit');
        const dialog = await screen.findByRole('dialog');
        fireEvent.mouseDown(await within(dialog).findByRole('combobox'));
        await screen.findByRole('option', { name: /GL bot/ });
        expect(screen.queryByRole('option', { name: /My PAT/ })).toBeNull();
    });

    // W6b Task 5 (53df7133) deferred: EditRepoDialog warns about a credential of another provider.
    it('Edit warns when a Bitbucket Cloud repo still uses a Generic git credential, and offers none', async () => {
        const bb = makeProjectRepo({
            id: 'r-bb',
            name: 'bb',
            provider: 'bitbucket',
            git_url: 'https://bitbucket.org/ws/bb.git',
            credential_id: 'cred-gen',
        });
        mockRepos([bb]);
        server.use(
            http.get(`${BASE}/credentials`, () =>
                HttpResponse.json([
                    { ...CREDENTIAL, id: 'cred-gen', label: 'Old gen', host: 'generic' },
                    { ...CREDENTIAL, id: 'cred-bb', label: 'BB app', host: 'bitbucket' },
                ])
            )
        );
        renderCard();
        await clickRowAction('bb', 'Edit');
        const dialog = within(await screen.findByRole('dialog'));
        expect(
            await dialog.findByText(
                'Old gen is a Generic git credential, but this is a Bitbucket Cloud repo. Pushes and pull requests stop until you pick a Bitbucket Cloud credential.'
            )
        ).toBeTruthy();
        const combo = dialog.getByRole('combobox');
        expect(combo).not.toHaveTextContent('Old gen');
        fireEvent.mouseDown(combo);
        expect(
            screen
                .getAllByRole('option')
                .filter((o) => o.getAttribute('aria-disabled') !== 'true')
                .map((o) => o.textContent)
        ).toEqual([
            expect.stringContaining('BB app'),
        ]);
    });

    it('Edit shows no provider warning when the credential matches the repo', async () => {
        mockRepos([API]);
        renderCard();
        await clickRowAction('api', 'Edit');
        const dialog = within(await screen.findByRole('dialog'));
        expect(await dialog.findByRole('combobox')).toHaveTextContent('My PAT');
        expect(dialog.queryByText(/Pushes and pull requests stop/)).toBeNull();
    });

    describe('generic git (push only)', () => {
        const GEN = makeProjectRepo({ id: 'r-gen', name: 'gen', provider: 'generic', git_url: 'https://git.example.com/acme/gen.git' });
        const TEMPLATE = 'https://git.example.com/{owner}/{repo}/src/branch/{branch}';

        it('the row says "Generic git: push only"; a GitHub row does not', async () => {
            mockRepos([API, GEN]);
            renderCard();
            expect(await screen.findByTestId('repo-row-gen')).toHaveTextContent('Generic git: push only');
            expect(screen.getByTestId('repo-row-api')).not.toHaveTextContent('Generic git');
        });

        it('Edit sets the branch link only when changed, blank sends null; GitHub repos have no such field', async () => {
            const bodies: unknown[] = [];
            mockRepos([API, GEN, { ...GEN, id: 'r-gen2', name: 'gen2', branch_url_template: TEMPLATE }]);
            server.use(
                http.patch(`${BASE}/projects/p1/repos/:id`, async ({ request }) => {
                    bodies.push(await request.json());
                    return HttpResponse.json(GEN);
                })
            );
            renderCard();

            await clickRowAction('gen', 'Edit');
            let dialog = within(await screen.findByRole('dialog'));
            const field = dialog.getByLabelText('Branch link');
            expect(field).toHaveAttribute('placeholder', TEMPLATE);
            expect(dialog.getByText('Optional. Where a pushed branch opens on your git host. Without it Atlas shows only the branch name.')).toBeTruthy();
            fireEvent.change(field, { target: { value: ` ${TEMPLATE} ` } });
            fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(bodies.at(-1)).toEqual({ default_branch: 'main', branch_url_template: TEMPLATE }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

            await clickRowAction('gen2', 'Edit');
            dialog = within(await screen.findByRole('dialog'));
            expect(dialog.getByLabelText('Branch link')).toHaveValue(TEMPLATE);
            fireEvent.change(dialog.getByLabelText('Branch link'), { target: { value: '' } });
            fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(bodies.at(-1)).toEqual({ default_branch: 'main', branch_url_template: null }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

            await clickRowAction('api', 'Edit');
            dialog = within(await screen.findByRole('dialog'));
            expect(dialog.queryByLabelText('Branch link')).toBeNull();
        });

        it('with no credential of its provider, Edit names the provider to add one for', async () => {
            mockRepos([GEN]);
            renderCard();
            await clickRowAction('gen', 'Edit');
            const dialog = within(await screen.findByRole('dialog'));
            expect(await dialog.findByText('Add a Generic git credential in Admin → Service credentials first.')).toBeTruthy();
        });
    });

    it('saves a repo’s default branch; setup scripts moved to the Setup tab', async () => {
        mockRepos([API, WEB]);
        let body: unknown;
        server.use(
            http.patch(`${BASE}/projects/p1/repos/r-web`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json({ ...WEB, default_branch: 'main' });
            })
        );
        renderCard();

        await clickRowAction('web', 'Edit');
        const dialog = await screen.findByRole('dialog');
        // The script editors live on the Setup tab now — exactly one place.
        expect(within(dialog).queryByLabelText('.sh')).toBeNull();
        expect(within(dialog).queryByLabelText('.ps1')).toBeNull();
        fireEvent.change(within(dialog).getByLabelText(/default branch/i), {
            target: { value: 'main' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(body).toEqual({ default_branch: 'main' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    describe('Tasks at once', () => {
        const BUSY = makeProjectRepo({ id: 'r-busy', name: 'busy', max_concurrent_tasks: 3 });
        async function openWeb(onPatch?: (b: unknown) => void) {
            mockRepos([API, WEB, BUSY]);
            server.use(
                http.patch(`${BASE}/projects/p1/repos/:id`, async ({ request }) => {
                    onPatch?.(await request.json());
                    return HttpResponse.json(WEB);
                })
            );
            renderCard();
            await clickRowAction('web', 'Edit');
            return within(await screen.findByRole('dialog'));
        }

        it('a) shows the saved limit and saves a new one', async () => {
            let body: unknown;
            const dialog = await openWeb((b) => (body = b));
            const field = dialog.getByLabelText('Tasks at once');
            expect(field).toHaveValue(1);
            fireEvent.change(field, { target: { value: '3' } });
            fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
            await waitFor(() =>
                expect(body).toEqual(expect.objectContaining({ max_concurrent_tasks: 3 }))
            );
        });

        it.each(['0', '11', '1.5'])('b) %s disables Save with a hint', async (value) => {
            const dialog = await openWeb();
            fireEvent.change(dialog.getByLabelText('Tasks at once'), { target: { value } });
            expect(dialog.getByText('Enter a whole number from 1 to 10.')).toBeTruthy();
            expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
        });

        it('c) the row says "up to 3 Tasks at once" only above 1', async () => {
            mockRepos([API, BUSY]);
            renderCard();
            expect(await screen.findByTestId('repo-row-busy')).toHaveTextContent(
                'up to 3 Tasks at once'
            );
            expect(screen.getByTestId('repo-row-api')).not.toHaveTextContent('Tasks at once');
        });

        it('d) an untouched limit is not sent', async () => {
            let body: unknown;
            const dialog = await openWeb((b) => (body = b));
            fireEvent.change(dialog.getByLabelText(/default branch/i), {
                target: { value: 'main' },
            });
            fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(body).toEqual({ default_branch: 'main' }));
        });
    });

    it('opens the repo folder through the repo-scoped reveal endpoint', async () => {
        mockRepos([API, WEB]);
        let revealed: string | null = null;
        server.use(
            http.post(`${BASE}/projects/p1/repos/r-web/reveal`, () => {
                revealed = '/ws/web';
                return HttpResponse.json({ ok: true, path: '/ws/web', opened_in: 'Finder' });
            })
        );
        renderCard();

        await clickRowAction('web', 'Open folder');
        await waitFor(() => expect(revealed).toBe('/ws/web'));
        // The API names the app it used; the toast does not assume Windows.
        expect(await screen.findByText('Opened in Finder')).toBeInTheDocument();
    });

    it('says the folder could not be opened when the API refuses', async () => {
        mockRepos([API, WEB]);
        server.use(
            http.post(`${BASE}/projects/p1/repos/r-web/reveal`, () =>
                HttpResponse.json({ error: 'Folder not found on disk: /ws/web' }, { status: 409 })
            )
        );
        renderCard();

        await clickRowAction('web', 'Open folder');
        expect(await screen.findByText('Could not open folder')).toBeInTheDocument();
        expect(screen.getByText('Folder not found on disk: /ws/web')).toBeInTheDocument();
    });

    it('pulls the repo the row menu names', async () => {
        mockRepos([API, WEB]);
        server.use(
            http.get(`${BASE}/projects/p1/repos/r-web/status`, () =>
                HttpResponse.json({
                    local_head: 'abc123',
                    remote_head: 'def456',
                    behind: 1,
                    uncommitted: 0,
                })
            )
        );
        renderCard();

        await clickRowAction('web', 'Pull from remote…');
        expect(await screen.findByText('Pull from remote?')).toBeInTheDocument();
        // The status panel is keyed on the repo, not the project.
        expect(await screen.findByText('abc123')).toBeInTheDocument();
    });

    // ─── Backing out of a row action ────────────────────────────────────────
    //
    // Every one of these dialogs is opened from the kebab of a specific row.
    // Dismissing one must leave that repo exactly as it was — a Cancel that
    // silently acts, or a dialog that won't close, is worse than no dialog.

    it('keeps the repo when the Remove confirmation is cancelled', async () => {
        mockRepos([API, WEB]);
        let deleted = false;
        server.use(
            http.delete(`${BASE}/projects/p1/repos/r-web`, () => {
                deleted = true;
                return new HttpResponse(null, { status: 204 });
            })
        );
        renderCard();

        await clickRowAction('web', 'Remove');
        const confirm = await screen.findByRole('dialog');
        fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));

        await waitFor(() => expect(screen.queryByText('Remove web?')).toBeNull());
        expect(deleted).toBe(false);
        expect(screen.getByTestId('repo-row-web')).toBeInTheDocument();
    });

    it('closes the pull dialog without pulling', async () => {
        mockRepos([API, WEB]);
        let recloned = false;
        server.use(
            http.get(`${BASE}/projects/p1/repos/r-web/status`, () =>
                HttpResponse.json({
                    local_head: 'abc123',
                    remote_head: 'def456',
                    behind: 1,
                    uncommitted: 0,
                })
            ),
            http.post(`${BASE}/projects/p1/repos/r-web/reclone`, () => {
                recloned = true;
                return HttpResponse.json({ clone_id: 'c1' });
            })
        );
        renderCard();

        await clickRowAction('web', 'Pull from remote…');
        await screen.findByText('Pull from remote?');
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        await waitFor(() => expect(screen.queryByText('Pull from remote?')).toBeNull());
        expect(recloned).toBe(false);
    });

    it('keeps the edit dialog open and names the error when the branch save fails', async () => {
        // Closing on failure would look like it saved. The Owner would walk
        // away believing the default branch changed when it did not.
        mockRepos([API, WEB]);
        server.use(
            http.patch(`${BASE}/projects/p1/repos/r-web`, () =>
                HttpResponse.json(
                    { error: 'branch "main" does not exist on the remote' },
                    { status: 400 }
                )
            )
        );
        renderCard();

        await clickRowAction('web', 'Edit');
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/default branch/i), {
            target: { value: 'main' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

        expect(
            await screen.findByText('branch "main" does not exist on the remote')
        ).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    // ─── Add-repo dialog form fields (AddRepoDialog) ────────────────────────

    it('lets the Owner type over the name the repo URL filled in', async () => {
        // The name is the repo's folder inside every Task workspace, so it is
        // a deliberate choice, not a derived value. If typing stopped taking,
        // two repos from the same URL would collide on one folder.
        mockRepos([API]);
        renderCard();
        const dialog = await fillConnectForm();

        fireEvent.change(within(dialog).getByLabelText(/^name/i), {
            target: { value: 'web-ui' },
        });
        await waitFor(() => expect(within(dialog).getByLabelText(/^name/i)).toHaveValue('web-ui'));
    });

    it('offers a default branch only when cloning, and takes an edit to it', async () => {
        // A connected folder already has whatever branch is checked out; only
        // a fresh clone needs to be told which to take.
        mockRepos([API]);
        renderCard();
        fireEvent.click(await screen.findByRole('button', { name: /add repo/i }));
        const dialog = await screen.findByRole('dialog');
        await openClone(dialog);

        fireEvent.change(within(dialog).getByLabelText(/repository url/i), {
            target: { value: 'https://github.com/acme/web.git' },
        });
        await waitFor(() => expect(within(dialog).getByLabelText(/^name/i)).toHaveValue('web'));

        const branch = within(dialog).getByLabelText(/default branch/i);
        fireEvent.change(branch, { target: { value: 'develop' } });
        expect(branch).toHaveValue('develop');

        // Switching to "use existing folder" retires the field entirely.
        openAdvanced(dialog, /use existing folder/i);
        await waitFor(() => expect(within(dialog).queryByLabelText(/default branch/i)).toBeNull());
    });

    it('leaves the dialog for Admin → Service credentials when asked to manage them', async () => {
        // The Owner hits this when the repo needs a credential they have not
        // created yet; leaving the dialog open behind the navigation would
        // strand a modal over the settings page.
        mockRepos([API]);
        renderCard();
        fireEvent.click(await screen.findByRole('button', { name: /add repo/i }));
        const dialog = await screen.findByRole('dialog');

        fireEvent.click(within(dialog).getByText('manage in Settings'));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('keeps the repo and toasts the reason when removing fails, generic for a non-Error', async () => {
        mockRepos([API, WEB]);
        server.use(
            http.delete(`${BASE}/projects/p1/repos/r-web`, () =>
                HttpResponse.json({ error: 'A running Task uses web' }, { status: 409 })
            )
        );
        renderCard();

        await clickRowAction('web', 'Remove');
        fireEvent.click(
            within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' })
        );
        expect(await screen.findByText('A running Task uses web')).toBeInTheDocument();
        expect(screen.getByTestId('repo-row-web')).toBeInTheDocument();

        vi.spyOn(apiModule.api.projects, 'removeRepo').mockRejectedValueOnce('nope');
        await clickRowAction('web', 'Remove');
        fireEvent.click(
            within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' })
        );
        expect(await screen.findByText('Could not remove the repo')).toBeInTheDocument();
    });

    it('a non-Error failure to open the folder says "Unknown error"', async () => {
        mockRepos([API, WEB]);
        vi.spyOn(apiModule.api.projects, 'reveal').mockRejectedValueOnce('nope');
        renderCard();

        await clickRowAction('web', 'Open folder');
        expect(await screen.findByText('Could not open folder')).toBeInTheDocument();
        expect(screen.getByText('Unknown error')).toBeInTheDocument();
    });

    it('the edit dialog shows Saving… while saving, then closes with a toast', async () => {
        mockRepos([API, WEB]);
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        server.use(
            http.patch(`${BASE}/projects/p1/repos/r-web`, async () => {
                await gate;
                return HttpResponse.json({ ...WEB, default_branch: 'main' });
            })
        );
        renderCard();

        await clickRowAction('web', 'Edit');
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/default branch/i), {
            target: { value: 'main' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByRole('button', { name: 'Saving…' })).toBeDisabled();
        expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
        release();
        expect(await screen.findByText('Saved web')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('a non-Error save failure says "Could not save"', async () => {
        mockRepos([API, WEB]);
        vi.spyOn(apiModule.api.projects, 'updateRepo').mockRejectedValueOnce('nope');
        renderCard();

        await clickRowAction('web', 'Edit');
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByText('Could not save')).toBeInTheDocument();
    });

    it('the edit dialog leaves for Admin → Service credentials when asked to manage them', async () => {
        mockRepos([API, WEB]);
        renderCard();

        await clickRowAction('web', 'Edit');
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(await within(dialog).findByRole('button', { name: 'manage in Settings' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('a project member may only open a checkout; a viewer gets no row actions', async () => {
        mockRepos([API, WEB]);
        let role: 'member' | 'viewer' = 'member';
        server.use(
            http.get(`${BASE}/auth/me`, () =>
                HttpResponse.json(makeUser({ id: 'u1', org_role: 'member' }))
            ),
            http.get(`${BASE}/projects/p1/members`, () =>
                HttpResponse.json([
                    {
                        project_id: 'p1',
                        user_id: 'u1',
                        role,
                        display_name: 'Me',
                        email: 'me@x.io',
                        accent_color: '#000',
                        status: 'active',
                    },
                ])
            )
        );
        const member = makeUser({ id: 'u1', org_role: 'member' });
        const { unmount } = renderCard(member);
        // Until the role loads nothing is hidden; wait for the admin-only button to go.
        await screen.findByTestId('repo-row-web');
        await waitFor(() => expect(screen.queryByRole('button', { name: /add repo/i })).toBeNull());
        const menu = await openRowMenu('web');
        expect(
            within(menu)
                .getAllByRole('menuitem')
                .map((m) => m.textContent)
        ).toEqual(['Open folder']);
        unmount();

        role = 'viewer';
        renderCard(member);
        expect(await screen.findByTestId('repo-row-web')).toBeInTheDocument();
        await waitFor(() =>
            expect(screen.queryByRole('button', { name: 'Actions for web' })).toBeNull()
        );
    });
});
