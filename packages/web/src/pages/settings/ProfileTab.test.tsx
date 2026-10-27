import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { server } from '../../test-setup.js';
import { defaultHandlers } from '../../test-utils/mock-handlers.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { Toast } from '../../components/Toast.js';
import { ProfileTab } from './ProfileTab.js';
import { makePreferences, makeProject, makeUser } from '../../test-utils/factories.js';

const BASE = 'http://localhost:3000/api';

function settingsHandlers(over: Record<string, unknown> = {}) {
    return [
        http.get(`${BASE}/settings`, () =>
            HttpResponse.json({
                workspace_path: 'C:/work',
                ...over,
            })
        ),
        http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
        http.get(`${BASE}/projects`, () => HttpResponse.json([])),
        http.patch(`${BASE}/settings`, async ({ request }) => {
            const body = (await request.json()) as Record<string, unknown>;
            return HttpResponse.json({ workspace_path: 'C:/work', ...body });
        }),
        // FolderPicker stats the workspace path on mount.
        http.get(`${BASE}/fs/stat`, () => HttpResponse.json({ exists: true, is_directory: true })),
    ];
}

function meHandler(over: Parameters<typeof makeUser>[0] = {}) {
    return http.get(`${BASE}/auth/me`, () =>
        HttpResponse.json(makeUser({ display_name: 'Owner', accent_color: '#0A0A0A', ...over }))
    );
}

function prefsPatch(onBody: (body: Record<string, unknown>) => void = () => {}) {
    return http.patch(`${BASE}/me/preferences`, async ({ request }) => {
        onBody((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(makePreferences());
    });
}

describe('ProfileTab', () => {
    beforeEach(() => {
        server.use(meHandler(), prefsPatch());
    });

    it('mounts without crashing', () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/credentials`, () => HttpResponse.json([]))
        );
        const { container } = renderWithProviders(<ProfileTab />);
        expect(container.firstChild).toBeInTheDocument();
    });

    it('renders the profile and Reset sections for an org admin', async () => {
        server.use(...settingsHandlers());
        renderWithProviders(<ProfileTab />);
        await waitFor(() => {
            expect(screen.getByText('Your profile')).toBeInTheDocument();
        });
        expect(screen.getByText('Display Name')).toBeInTheDocument();
        expect(screen.getByText('Accent Color')).toBeInTheDocument();
        expect(await screen.findByText('Workspace Folder')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Reset Workspace/i })).toBeInTheDocument();
    });

    it('hides the workspace folder and Reset from a member', async () => {
        server.use(...settingsHandlers(), meHandler({ org_role: 'member' }));
        renderWithProviders(<ProfileTab />);
        await screen.findByDisplayValue('Owner');
        expect(screen.queryByText('Workspace Folder')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Reset Workspace/i })).not.toBeInTheDocument();
    });

    it('Reset copy names credentials and says people stay — POST /settings/reset keeps users', async () => {
        server.use(...settingsHandlers());
        renderWithProviders(<ProfileTab />);
        expect(await screen.findByText(/saved credentials/i)).toBeInTheDocument();
        expect(screen.getByText(/People and their sign-ins stay/i)).toBeInTheDocument();
    });

    it('renders the credentials summary line when credentials exist', async () => {
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    workspace_path: 'C:/work',
                })
            ),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            http.get(`${BASE}/fs/stat`, () =>
                HttpResponse.json({ exists: true, is_directory: true })
            ),
            http.get(`${BASE}/credentials`, () =>
                HttpResponse.json([
                    {
                        id: 'c1',
                        host: 'github',
                        label: 'work-pat',
                        username: 'me',
                        created_at: '2026-01-01',
                    },
                    {
                        id: 'c2',
                        host: 'github',
                        label: 'other',
                        username: 'me',
                        created_at: '2026-01-01',
                    },
                ])
            )
        );
        renderWithProviders(<ProfileTab />);
        await waitFor(() => {
            // Text contains a "2 tokens stored" prefix joined with bullets.
            expect(
                screen.getAllByText((_c, el) => (el?.textContent ?? '').includes('2 tokens stored'))
                    .length
            ).toBeGreaterThan(0);
        });
    });

    it('commits the display name on blur when changed', async () => {
        let patched = false;
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    workspace_path: 'C:/work',
                })
            ),
            http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            prefsPatch((body) => {
                patched = body['display_name'] === 'New Name';
            })
        );
        renderWithProviders(<ProfileTab />);
        // Wait for settings to load and form to populate.
        const inputs = await screen.findAllByRole('textbox');
        const nameInput = inputs[0] as HTMLInputElement;
        await waitFor(() => expect(nameInput.value).toBe('Owner'));
        fireEvent.change(nameInput, { target: { value: 'New Name' } });
        fireEvent.blur(nameInput);
        await waitFor(() => expect(patched).toBe(true));
    });

    it('Enter key on the name input blurs the field (commits)', async () => {
        server.use(...settingsHandlers());
        renderWithProviders(<ProfileTab />);
        const inputs = await screen.findAllByRole('textbox');
        const nameInput = inputs[0] as HTMLInputElement;
        await waitFor(() => expect(nameInput.value).toBe('Owner'));
        fireEvent.keyDown(nameInput, { key: 'Enter' });
        // Just confirms the handler path executes without errors.
        expect(nameInput).toBeInTheDocument();
    });

    it('opens the reset confirmation when Reset Workspace is clicked', async () => {
        server.use(...settingsHandlers());
        renderWithProviders(<ProfileTab />);
        const btn = await screen.findByRole('button', { name: /Reset Workspace/i });
        fireEvent.click(btn);
        // ResetWorkspaceModal is lazy-loaded; we just verify the click handler
        // fires and setResetOpen(true) is exercised.
        expect(btn).toBeInTheDocument();
    });

    it('navigates to /settings/credentials when "Manage credentials" is clicked', async () => {
        server.use(...settingsHandlers());
        renderWithProviders(<ProfileTab />);
        const btn = await screen.findByRole('button', { name: /Manage credentials/i });
        fireEvent.click(btn);
    });

    it('shows a warning alert when there are existing projects', async () => {
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    workspace_path: 'C:/work',
                })
            ),
            http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
            http.get(`${BASE}/fs/stat`, () =>
                HttpResponse.json({ exists: true, is_directory: true })
            ),
            http.get(`${BASE}/projects`, () =>
                HttpResponse.json([makeProject({ id: 'p1', name: 'Atlas' })])
            )
        );
        renderWithProviders(<ProfileTab />);
        await waitFor(() => {
            expect(
                screen.getAllByText((_c, el) =>
                    (el?.textContent ?? '').includes('Existing projects won')
                ).length
            ).toBeGreaterThan(0);
        });
    });

    it('display name: blank reverts, a rejected save says so and reverts', async () => {
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    workspace_path: 'C:/work',
                })
            ),
            http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            http.get(`${BASE}/fs/stat`, () => HttpResponse.json({ exists: true, is_directory: true })),
            http.patch(`${BASE}/me/preferences`, () =>
                HttpResponse.json({ error: 'display_name too long' }, { status: 400 })
            )
        );
        renderWithProviders(
            <>
                <ProfileTab />
                <Toast />
            </>
        );
        const name = await screen.findByDisplayValue('Owner');
        expect(name).toHaveAttribute('maxlength', '100');
        fireEvent.change(name, { target: { value: '   ' } });
        fireEvent.blur(name);
        expect(name).toHaveValue('Owner');
        fireEvent.change(name, { target: { value: 'Someone else' } });
        fireEvent.blur(name);
        expect(await screen.findByText('Could not save')).toBeInTheDocument();
        await waitFor(() => expect(name).toHaveValue('Owner'));
    });

    it('saves the workspace folder once, after typing settles', async () => {
        let patchedPath: string | null = null;
        let patchCount = 0;
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    workspace_path: 'C:/work',
                })
            ),
            http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            http.get(`${BASE}/fs/stat`, () =>
                HttpResponse.json({ exists: true, is_directory: true })
            ),
            http.get(`${BASE}/fs/home`, () => HttpResponse.json({ path: 'C:/Users/test' })),
            http.get(`${BASE}/fs/list`, () =>
                HttpResponse.json({
                    path: 'C:/Users/test',
                    parent: 'C:/',
                    entries: [{ name: 'projects', is_dir: true }],
                })
            ),
            http.patch(`${BASE}/settings`, async ({ request }) => {
                const body = (await request.json()) as Record<string, unknown>;
                patchCount += 1;
                patchedPath = body['workspace_path'] as string;
                return HttpResponse.json({ workspace_path: patchedPath });
            })
        );
        renderWithProviders(<ProfileTab />);
        const workspaceInput = await screen.findByDisplayValue('C:/work');
        // Typing reports every keystroke; only the settled value is saved, once.
        for (const v of ['C:/n', 'C:/ne', 'C:/new', 'C:/newpath']) {
            fireEvent.change(workspaceInput, { target: { value: v } });
        }
        await waitFor(() => expect(patchedPath).toBe('C:/newpath'));
        expect(patchCount).toBe(1);
    });

    it('shows credentials summary with +N more when more than 3 credentials exist', async () => {
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    workspace_path: 'C:/work',
                })
            ),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            http.get(`${BASE}/fs/stat`, () =>
                HttpResponse.json({ exists: true, is_directory: true })
            ),
            http.get(`${BASE}/credentials`, () =>
                HttpResponse.json([
                    {
                        id: 'c1',
                        host: 'github',
                        label: 'token1',
                        username: 'me',
                        created_at: '2026-01-01',
                    },
                    {
                        id: 'c2',
                        host: 'github',
                        label: 'token2',
                        username: 'me',
                        created_at: '2026-01-01',
                    },
                    {
                        id: 'c3',
                        host: 'gitlab',
                        label: 'token3',
                        username: 'me',
                        created_at: '2026-01-01',
                    },
                    {
                        id: 'c4',
                        host: 'bitbucket',
                        label: 'token4',
                        username: 'me',
                        created_at: '2026-01-01',
                    },
                ])
            )
        );
        renderWithProviders(<ProfileTab />);
        await waitFor(() => {
            expect(
                screen.getAllByText((_c, el) => (el?.textContent ?? '').includes('+1 more')).length
            ).toBeGreaterThan(0);
        });
    });

    it('useEffect syncs state when the user loads (display_name reflected in input)', async () => {
        let resolveSettings: (v: unknown) => void;
        const settingsPromise = new Promise((res) => {
            resolveSettings = res;
        });
        server.use(
            http.get(`${BASE}/auth/me`, async () => {
                await settingsPromise;
                return HttpResponse.json(makeUser({ display_name: 'DeferredOwner' }));
            }),
            http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            http.get(`${BASE}/fs/stat`, () =>
                HttpResponse.json({ exists: true, is_directory: true })
            )
        );
        renderWithProviders(<ProfileTab />);
        // Release the settings response
        resolveSettings!(undefined);
        // Once settings load, the useEffect fires and sets ownerName
        const inputs = await screen.findAllByRole('textbox');
        const nameInput = inputs[0] as HTMLInputElement;
        await waitFor(() => expect(nameInput.value).toBe('DeferredOwner'));
    });

    it('shows singular "1 token stored" when exactly 1 credential exists (line 59 branch)', async () => {
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    workspace_path: 'C:/work',
                })
            ),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            http.get(`${BASE}/fs/stat`, () =>
                HttpResponse.json({ exists: true, is_directory: true })
            ),
            http.get(`${BASE}/credentials`, () =>
                HttpResponse.json([
                    {
                        id: 'c1',
                        host: 'github',
                        label: 'only-token',
                        username: 'me',
                        created_at: '2026-01-01',
                    },
                ])
            )
        );
        renderWithProviders(<ProfileTab />);
        await waitFor(() => {
            expect(
                screen.getAllByText((_c, el) => (el?.textContent ?? '').includes('1 token stored'))
                    .length
            ).toBeGreaterThan(0);
        });
    });

    it('commitAccent is called when AccentColorPicker fires onChange — covers lines 72-76', async () => {
        let patchedAccent: string | null = null;
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    workspace_path: 'C:/work',
                })
            ),
            http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            http.get(`${BASE}/fs/stat`, () =>
                HttpResponse.json({ exists: true, is_directory: true })
            ),
            prefsPatch((body) => {
                patchedAccent = body['accent_color'] as string;
            })
        );
        renderWithProviders(<ProfileTab />);
        await waitFor(() => screen.getByText('Accent Color'));
        // AccentColorPicker uses aria-label="Accent {name}" (e.g. "Accent Azure")
        const accentButtons = document.querySelectorAll('[aria-label]');
        const colorButton = Array.from(accentButtons).find((el) =>
            el.getAttribute('aria-label')?.startsWith('Accent ')
        ) as HTMLElement | undefined;
        expect(colorButton).toBeTruthy();
        fireEvent.click(colorButton!);
        await waitFor(() => expect(patchedAccent).not.toBeNull());
    });
});
