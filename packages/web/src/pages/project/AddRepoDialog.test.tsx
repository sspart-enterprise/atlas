// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { renderAsAdmin, renderAsMember } from '../../test-utils/renderWithProviders.js';
import { makeOrgSettings, makeProject, makeProjectRepo } from '../../test-utils/factories.js';
import * as apiModule from '../../api/api.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { AddRepoDialog } from './AddRepoDialog.js';

const BASE = 'http://localhost:3000/api';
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
const pushSse = (e: object) =>
    act(() => (window as Window & { __pushSse?: (e: object) => void }).__pushSse?.(e));

beforeEach(() => {
    server.use(
        http.get(`${BASE}/credentials`, () => HttpResponse.json([CREDENTIAL])),
        http.get(`${BASE}/fs/stat`, () => HttpResponse.json({ exists: true, is_directory: true })),
        http.get(`${BASE}/projects/folder-origin`, () => HttpResponse.json({ origin: null })),
        http.get(`${BASE}/credentials/:id/repos`, () => HttpResponse.json({ supported: true, repos: [] }))
    );
});

afterEach(() => {
    vi.restoreAllMocks();
});

// Link (the default) lists repos; these tests drive the Advanced clone path with a pasted URL.
async function renderDialog(onClose = vi.fn()) {
    renderAsAdmin(
        <>
            <AddRepoDialog projectId="p1" onClose={onClose} />
            <SspartToaster />
        </>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clone on the server' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Paste URL instead' }));
    return onClose;
}

const url = () => screen.getByLabelText(/repository url/i);
const name = () => screen.getByLabelText(/^name/i);
const cloneButton = () => screen.getByRole('button', { name: 'Clone repo' });

describe('AddRepoDialog', () => {
    it('link (default): picks a repo from the credential list grouped by owner and links it', async () => {
        let body: unknown;
        let query = '';
        server.use(
            http.get(`${BASE}/credentials/:id/repos`, ({ request }) => {
                query = new URL(request.url).search;
                return HttpResponse.json({
                    supported: true,
                    repos: [
                        { owner: 'acme', name: 'web', full_name: 'acme/web', clone_url: 'https://github.com/acme/web.git', default_branch: 'trunk', private: true },
                        { owner: 'zeta', name: 'api', full_name: 'zeta/api', clone_url: 'https://github.com/zeta/api.git', default_branch: 'main', private: false },
                    ],
                });
            }),
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeProjectRepo({ name: 'web' }), { status: 201 });
            })
        );
        const onClose = vi.fn();
        renderAsAdmin(<AddRepoDialog projectId="p1" onClose={onClose} />);
        fireEvent.click(await screen.findByRole('button', { name: /acme/ }));
        fireEvent.click(await screen.findByRole('button', { name: /^web/ }));
        expect(query).toContain('project_id=p1');
        expect(name()).toHaveValue('web');
        expect(screen.getByLabelText('Default branch')).toHaveValue('trunk');
        const link = screen.getByRole('button', { name: 'Link repo' });
        await waitFor(() => expect(link).toBeEnabled());
        fireEvent.click(link);
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(body).toEqual({
            mode: 'link',
            name: 'web',
            repo_url: 'https://github.com/acme/web.git',
            credential_id: 'cred-1',
            default_branch: 'trunk',
        });
    });

    it('with GitHub connected: browses "My GitHub" and still links with the chosen credential', async () => {
        let body: unknown;
        server.use(
            http.get(`${BASE}/me/connections`, () =>
                HttpResponse.json([
                    { provider: 'github', configured: true, connected: true, account_id: '1', account_name: 'ada', scopes: null, site_url: null, sites: [], connected_at: null },
                ])
            ),
            http.get(`${BASE}/me/connections/github/repos`, () =>
                HttpResponse.json({
                    supported: true,
                    repos: [{ owner: 'ada', name: 'engine', full_name: 'ada/engine', clone_url: 'https://github.com/ada/engine.git', default_branch: 'main', private: true }],
                })
            ),
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeProjectRepo({ name: 'engine' }), { status: 201 });
            })
        );
        const onClose = vi.fn();
        renderAsAdmin(<AddRepoDialog projectId="p1" onClose={onClose} />);
        fireEvent.click(await screen.findByRole('button', { name: 'My GitHub' }));
        fireEvent.click(await screen.findByRole('button', { name: /^engine/ }));
        const link = screen.getByRole('button', { name: 'Link repo' });
        await waitFor(() => expect(link).toBeEnabled());
        fireEvent.click(link);
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(body).toMatchObject({ mode: 'link', repo_url: 'https://github.com/ada/engine.git', credential_id: 'cred-1' });
    });

    it('names the credential picker and makes "manage in Settings" a real button', async () => {
        const onClose = await renderDialog();
        await screen.findByText(/My PAT/);
        expect(screen.getByRole('combobox', { name: 'Git credential' })).toBeInTheDocument();
        const manage = screen.getByRole('button', { name: 'manage in Settings' });
        expect(manage.tagName).toBe('BUTTON');
        fireEvent.click(manage);
        expect(onClose).toHaveBeenCalled();
    });

    it('clone mode: the name follows the URL and the branch defaults to main', async () => {
        await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/Orion_Web.git' } });

        expect(name()).toHaveValue('orion-web');
        expect(screen.getByLabelText('Default branch')).toHaveValue('main');
        await waitFor(() => expect(cloneButton()).toBeEnabled());
    });

    it('keeps submit disabled for a non-github or http URL', async () => {
        await renderDialog();
        await screen.findByText(/My PAT/);
        for (const bad of ['http://github.com/acme/web.git', 'https://gitlab.com/acme/web.git']) {
            fireEvent.change(url(), { target: { value: bad } });
            fireEvent.change(name(), { target: { value: 'web' } });
            expect(cloneButton()).toBeDisabled();
        }
    });

    it('on a GHES host, names it in the helper and accepts only its URLs', async () => {
        server.use(
            http.get(`${BASE}/settings`, () => HttpResponse.json(makeOrgSettings({ github_host: 'ghe.example.com' })))
        );
        await renderDialog();
        await screen.findByText(/My PAT/);
        expect(
            await screen.findByText(
                'HTTPS. ghe.example.com, gitlab.com, bitbucket.org get pull requests; any other host is push only.'
            )
        ).toBeInTheDocument();
        expect(url()).toHaveAttribute('placeholder', 'https://ghe.example.com/acme/orion-web.git');
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        fireEvent.change(name(), { target: { value: 'web' } });
        expect(cloneButton()).toBeDisabled();
        fireEvent.change(url(), { target: { value: 'https://ghe.example.com/acme/web.git' } });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
    });

    it('a GitLab URL lists only GitLab credentials and names the provider', async () => {
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json(makeOrgSettings({ gitlab_host: 'gitlab.example.com' }))
            ),
            http.get(`${BASE}/credentials`, () =>
                HttpResponse.json([CREDENTIAL, { ...CREDENTIAL, id: 'cred-gl', label: 'GL bot', host: 'gitlab' }])
            )
        );
        let body: unknown;
        server.use(
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json({ clone_id: 'x', destination: '/ws/proj' }, { status: 202 });
            })
        );
        await renderDialog();
        await screen.findByText(/gitlab\.example\.com, bitbucket\.org get pull requests/);
        fireEvent.change(url(), { target: { value: 'https://gitlab.example.com/grp/sub/proj.git' } });
        expect(name()).toHaveValue('proj');
        expect(screen.getByText('GitLab')).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'Git credential' })).toHaveTextContent('GitLab · GL bot');
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Git credential' }));
        expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('GL bot')]);
        fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
        fireEvent.click(cloneButton());
        await waitFor(() => expect(body).toMatchObject({ credential_id: 'cred-gl' }));
    });

    it('a generic URL says push only, and with no generic credential submit stays disabled', async () => {
        await renderDialog();
        await screen.findByText(/My PAT/);
        fireEvent.change(url(), { target: { value: 'https://git.example.com/acme/web.git' } });
        expect(name()).toHaveValue('web');
        expect(screen.getByText('Generic git: push only (no pull requests)')).toBeInTheDocument();
        expect(
            screen.getByText('Add a Generic git credential in Admin → Service credentials first.')
        ).toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: 'Git credential' })).toBeNull();
        expect(cloneButton()).toBeDisabled();
    });

    // W6b Task 5 (53df7133) deferred cases e, f, g.
    it('e) a bitbucket.org URL lists only Bitbucket Cloud credentials and names the provider', async () => {
        server.use(
            http.get(`${BASE}/credentials`, () =>
                HttpResponse.json([
                    CREDENTIAL,
                    { ...CREDENTIAL, id: 'cred-bb', label: 'BB app', host: 'bitbucket' },
                    { ...CREDENTIAL, id: 'cred-dc', label: 'DC bot', host: 'bitbucket_dc' },
                    { ...CREDENTIAL, id: 'cred-gen', label: 'Gen', host: 'generic' },
                ])
            )
        );
        await renderDialog();
        await screen.findByText(/My PAT/);
        fireEvent.change(url(), { target: { value: 'https://bitbucket.org/ws/repo.git' } });
        expect(await screen.findByText('Bitbucket Cloud')).toBeInTheDocument();
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Git credential' }));
        expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
            expect.stringContaining('BB app'),
        ]);
        fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
    });

    it('f) a bitbucket.org URL with no Cloud credential disables submit and says what to add', async () => {
        await renderDialog();
        await screen.findByText(/My PAT/);
        fireEvent.change(url(), { target: { value: 'https://bitbucket.org/ws/repo.git' } });
        expect(
            await screen.findByText('Add a Bitbucket Cloud credential in Admin → Service credentials first.')
        ).toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: 'Git credential' })).toBeNull();
        expect(cloneButton()).toBeDisabled();
    });

    it('g) a URL with userinfo names only the user part and never the password', async () => {
        await renderDialog();
        await screen.findByText(/My PAT/);
        fireEvent.change(url(), { target: { value: ['https://alice', 's3cret@bitbucket.org/ws/repo.git'].join(':') } });
        const hint = screen.getByText('Remove "alice@" from the URL: Atlas signs in with the credential.');
        expect(hint).toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('s3cret');
    });

    it('with a Data Center host, the helper names it after "and"', async () => {
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json(makeOrgSettings({ bitbucket_dc_host: 'bitbucket.corp.example' }))
            )
        );
        await renderDialog();
        expect(
            await screen.findByText(
                'HTTPS. github.com, gitlab.com, bitbucket.org and bitbucket.corp.example get pull requests; any other host is push only.'
            )
        ).toBeInTheDocument();
    });

    it('flags an invalid name and keeps submit disabled', async () => {
        await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        fireEvent.change(name(), { target: { value: 'Web App' } });

        expect(screen.getByText('Lowercase letters, digits and dashes (max 40).')).toBeInTheDocument();
        expect(cloneButton()).toBeDisabled();
    });

    it('keeps submit disabled with an empty default branch', async () => {
        await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
        fireEvent.change(screen.getByLabelText('Default branch'), { target: { value: ' ' } });
        expect(cloneButton()).toBeDisabled();
    });

    it('clones, then closes with a toast when the clone registers the repo', async () => {
        let body: unknown;
        server.use(
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                body = await request.json();
                const { clone_id } = body as { clone_id: string };
                return HttpResponse.json({ clone_id, destination: '/ws/web' }, { status: 202 });
            })
        );
        const onClose = await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        fireEvent.change(screen.getByLabelText('Default branch'), { target: { value: 'develop' } });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
        fireEvent.click(cloneButton());

        expect(await screen.findByText('Cloning…')).toBeInTheDocument();
        const cloneId = (body as { clone_id: string }).clone_id;
        expect(cloneId).toMatch(/^[0-9a-f]{32}$/);
        expect(body).toEqual({
            mode: 'clone',
            name: 'web',
            repo_url: 'https://github.com/acme/web.git',
            credential_id: 'cred-1',
            default_branch: 'develop',
            clone_id: cloneId,
        });
        // Busy: no way out until the clone ends.
        expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

        pushSse({
            type: 'clone_completed',
            cloneId,
            status: 'ready',
            repo: makeProjectRepo({ name: 'web' }),
        });
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(screen.getByText('Repo added — web')).toBeInTheDocument();
    });

    it('a clone that finishes before the POST answers still completes (subscribed first)', async () => {
        server.use(
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                const { clone_id } = (await request.json()) as { clone_id: string };
                // The runner's clone_completed beats the 202.
                pushSse({
                    type: 'clone_completed',
                    cloneId: clone_id,
                    status: 'ready',
                    repo: makeProjectRepo({ name: 'web' }),
                });
                return HttpResponse.json({ clone_id, destination: '/ws/web' }, { status: 202 });
            })
        );
        const onClose = await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
        fireEvent.click(cloneButton());
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(screen.getByText('Repo added — web')).toBeInTheDocument();
    });

    it('shows the API error when the clone cannot start, and stays open', async () => {
        server.use(
            http.post(`${BASE}/projects/p1/repos`, () =>
                HttpResponse.json({ error: 'A repo named "web" already exists' }, { status: 409 })
            )
        );
        const onClose = await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
        fireEvent.click(cloneButton());

        expect(await screen.findByText('A repo named "web" already exists')).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
        expect(cloneButton()).toBeEnabled();
    });

    it('shows a failed clone and goes back to the form on "Edit details"', async () => {
        let cloneId = '';
        server.use(
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                cloneId = ((await request.json()) as { clone_id: string }).clone_id;
                return HttpResponse.json({ clone_id: cloneId, destination: '/ws/web' }, { status: 202 });
            })
        );
        await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
        fireEvent.click(cloneButton());
        await screen.findByText('Cloning…');

        pushSse({ type: 'clone_error', cloneId, status: 'error', errorDetail: 'auth failed' });
        expect(await screen.findByText('auth failed')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /edit details/i }));
        expect(url()).toHaveValue('https://github.com/acme/web.git');
    });

    it('a member is offered no server folder and no Generic credential (org admins only)', async () => {
        server.use(
            http.get(`${BASE}/credentials`, () =>
                HttpResponse.json([CREDENTIAL, { ...CREDENTIAL, id: 'cred-gen', label: 'Gen', host: 'generic' }])
            )
        );
        renderAsMember(<AddRepoDialog projectId="p1" onClose={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
        expect(screen.queryByRole('button', { name: /use existing folder/i })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Clone on the server' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Paste URL instead' }));
        fireEvent.change(url(), { target: { value: 'https://git.example.com/acme/web.git' } });
        expect(
            await screen.findByText('Add a Generic git credential in Admin → Service credentials first.')
        ).toBeInTheDocument();
        expect(screen.queryByText(/Gen\b/)).toBeNull();
    });

    it('connect mode: needs a folder, then verifies and adds the existing clone', async () => {
        let body: unknown;
        server.use(
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                body = await request.json();
                return HttpResponse.json(makeProjectRepo({ name: 'web' }), { status: 201 });
            })
        );
        const onClose = await renderDialog();
        fireEvent.click(screen.getByRole('button', { name: /use existing folder/i }));
        expect(screen.queryByLabelText('Default branch')).toBeNull();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        const verify = screen.getByRole('button', { name: 'Verify & add' });
        await screen.findByText(/My PAT/);
        expect(verify).toBeDisabled();

        fireEvent.change(screen.getByLabelText('Existing folder'), { target: { value: '/ws/web' } });
        await waitFor(() => expect(verify).toBeEnabled());
        fireEvent.click(verify);

        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(body).toEqual({
            mode: 'connect',
            name: 'web',
            folder_path: '/ws/web',
            repo_url: 'https://github.com/acme/web.git',
            credential_id: 'cred-1',
        });
        expect(screen.getByText('Repo added — web')).toBeInTheDocument();
    });

    it('streams the clone output, and names the toast after the form when the event has no repo', async () => {
        let cloneId = '';
        server.use(
            http.post(`${BASE}/projects/p1/repos`, async ({ request }) => {
                cloneId = ((await request.json()) as { clone_id: string }).clone_id;
                return HttpResponse.json({ clone_id: cloneId, destination: '/ws/web' }, { status: 202 });
            })
        );
        const onClose = await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
        fireEvent.click(cloneButton());
        await screen.findByText('Cloning…');

        pushSse({ type: 'clone_output', cloneId, output: 'Receiving objects:  42% (420/1000)' });
        await waitFor(() => expect(screen.getByTestId('clone-log')).toHaveTextContent('Receiving objects: 42% (420/1000)'));
        // git's own percentage drives the bar; long lines scroll, never wrap.
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
        expect(getComputedStyle(screen.getByTestId('clone-log')).whiteSpace).toBe('pre');

        pushSse({ type: 'clone_completed', cloneId, status: 'ready', project: makeProject() });
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(screen.getByText('Repo added — web')).toBeInTheDocument();
    });

    it('a non-Error failure to start the clone shows a generic message', async () => {
        vi.spyOn(apiModule.api.projects, 'cloneRepo').mockRejectedValueOnce('nope');
        await renderDialog();
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        await waitFor(() => expect(cloneButton()).toBeEnabled());
        fireEvent.click(cloneButton());
        expect(await screen.findByText('Could not add the repo')).toBeInTheDocument();
    });

    it("connect mode: the folder's origin fills the URL; a blank folder or failed lookup leaves it", async () => {
        const looked: string[] = [];
        server.use(
            http.get(`${BASE}/projects/folder-origin`, ({ request }) => {
                const path = new URL(request.url).searchParams.get('path') ?? '';
                looked.push(path);
                if (path === '/ws/broken') return HttpResponse.json({ error: 'x' }, { status: 500 });
                return HttpResponse.json({ origin: 'https://github.com/acme/from-folder.git' });
            })
        );
        await renderDialog();
        fireEvent.click(screen.getByRole('button', { name: /use existing folder/i }));
        const folder = screen.getByLabelText('Existing folder');

        fireEvent.change(folder, { target: { value: '/ws/web' } });
        await waitFor(() => expect(url()).toHaveValue('https://github.com/acme/from-folder.git'));
        expect(name()).toHaveValue('from-folder');

        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        fireEvent.change(folder, { target: { value: '/ws/broken' } });
        fireEvent.change(folder, { target: { value: '   ' } });
        await waitFor(() => expect(looked).toEqual(['/ws/web', '/ws/broken']));
        expect(url()).toHaveValue('https://github.com/acme/web.git');
    });

    async function submitConnect() {
        fireEvent.click(screen.getByRole('button', { name: /use existing folder/i }));
        fireEvent.change(url(), { target: { value: 'https://github.com/acme/web.git' } });
        fireEvent.change(screen.getByLabelText('Existing folder'), { target: { value: '/ws/web' } });
        const verify = screen.getByRole('button', { name: 'Verify & add' });
        await waitFor(() => expect(verify).toBeEnabled());
        fireEvent.click(verify);
    }

    it('connect mode: a failed check shows the details, and "Edit details" returns to the form', async () => {
        server.use(
            http.post(`${BASE}/projects/p1/repos`, () =>
                HttpResponse.json(
                    {
                        ok: false,
                        error_kind: 'not_git',
                        checks: { folder_exists: true, has_git: false, origin_matches: false, ls_remote_ok: true },
                    },
                    { status: 400 }
                )
            )
        );
        await renderDialog();
        await submitConnect();
        expect(await screen.findByText('Folder is not a git repository')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /edit details/i }));
        expect(screen.getByLabelText('Existing folder')).toHaveValue('/ws/web');
    });

    it('connect mode: shows the API error, or a generic one when the body has none', async () => {
        server.use(
            http.post(`${BASE}/projects/p1/repos`, () =>
                HttpResponse.json({ error: 'Folder is outside the workspace' }, { status: 403 }), { once: true }
            ),
            http.post(`${BASE}/projects/p1/repos`, () => HttpResponse.json({}, { status: 500 }))
        );
        await renderDialog();
        await submitConnect();
        expect(await screen.findByText('Folder is outside the workspace')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Verify & add' }));
        expect(await screen.findByText('Could not add the repo')).toBeInTheDocument();
    });
});

describe('AddRepoDialog — before settings answer', () => {
    it('a GitLab URL is not read as generic, and the helper names no empty host', async () => {
        let answer!: () => void;
        const answered = new Promise<void>((r) => (answer = r));
        server.use(
            http.get(`${BASE}/settings`, async () => {
                await answered;
                return HttpResponse.json(makeOrgSettings({ gitlab_host: 'gitlab.com' }));
            })
        );
        await renderDialog();
        await screen.findByText(/My PAT/);
        expect(
            screen.getByText('HTTPS. github.com, bitbucket.org get pull requests; any other host is push only.')
        ).toBeInTheDocument();
        fireEvent.change(url(), { target: { value: 'https://gitlab.com/acme/web.git' } });
        expect(name()).toHaveValue('web');
        expect(screen.queryByText('Generic git: push only (no pull requests)')).toBeNull();
        expect(cloneButton()).toBeDisabled();
        answer();
        expect(await screen.findByText('GitLab')).toBeInTheDocument();
        expect(screen.queryByText('Generic git: push only (no pull requests)')).toBeNull();
    });
});
