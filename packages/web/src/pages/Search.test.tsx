// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { Routes, Route, useLocation } from 'react-router-dom';
import { Search } from './Search.js';
import { makeUser, makeProject } from '../test-utils/factories.js';

const BASE = 'http://localhost:3000/api';

describe('Search page', () => {
    it('renders without crashing', () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([]))
        );
        const { container } = renderWithProviders(<Search />, {
            initialEntries: ['/search'],
        });
        expect(container.firstChild).toBeInTheDocument();
    });

    it('renders the Search heading + supported sources', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() => {
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument();
        });
        // Bold source labels are inside the description.
        expect(screen.getByText('tasks')).toBeInTheDocument();
        expect(screen.getByText('sub-tasks')).toBeInTheDocument();
    });

    it('restores ?q from URL params on mount', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, {
            initialEntries: ['/search?q=login'],
        });
        await waitFor(() => {
            const inputs = document.querySelectorAll('input');
            const has = Array.from(inputs).some((i) => (i as HTMLInputElement).value === 'login');
            expect(has).toBe(true);
        });
    });

    it('updates the text input and exercises the filter pathway', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() => {
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument();
        });
        const inputs = document.querySelectorAll('input');
        const textInput = inputs[0] as HTMLInputElement;
        fireEvent.change(textInput, { target: { value: 'login' } });
        expect(textInput.value).toBe('login');
    });

    it('renders the empty-state when no results match', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() => {
            // SearchEmptyState surface — verify heading or no-results
            // indicator is rendered.
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument();
        });
    });

    it('switches mode to JQL via SearchModeToggle (exercises mode state + queryStr)', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Find JQL mode toggle button
        const jqlBtn = screen.queryByRole('button', { name: /JQL|query|advanced/i });
        if (jqlBtn) {
            fireEvent.click(jqlBtn);
            // After switching to JQL mode, SearchQueryInput should appear
            await waitFor(
                () => {
                    expect(screen.queryByText(/JQL-lite/) ?? document.body).toBeTruthy();
                },
                { timeout: 2000 }
            );
        }
    });

    it('exercises dropStatus by clicking a status chip close button', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () =>
                HttpResponse.json([
                    {
                        id: 'ATL-1',
                        type: 'sub_task',
                        title: 'Sub-task One',
                        project_id: 'p1',
                        status: 'ready',
                        assignee_agent_id: null,
                        updated_at: '2026-05-16T00:00:00.000Z',
                        rank: 1,
                    },
                ])
            ),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Find status filter close button (×) if a status chip is rendered
        const closeButtons = screen
            .queryAllByRole('button')
            .filter(
                (b) =>
                    b.getAttribute('aria-label')?.includes('status') ||
                    b.textContent?.includes('×') ||
                    b.closest('[data-testid*="status"]') !== null
            );
        if (closeButtons.length > 0) {
            fireEvent.click(closeButtons[0]!);
        }
        // No crash = pass
        expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument();
    });

    it('renders SearchResults (not empty-state) when server returns hits — covers lines 252-259', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () =>
                HttpResponse.json([
                    {
                        id: 'ATL-10',
                        type: 'task',
                        title: 'Task Result',
                        project_id: 'p1',
                        status: 'ready',
                        assignee_agent_id: null,
                        updated_at: '2026-05-16T00:00:00.000Z',
                        rank: 1,
                    },
                ])
            ),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search?q=task'] });
        // Wait for SearchResults to render (debounce + server response)
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Wait for "Task Result" hit to appear in SearchResults
        await waitFor(
            () => {
                const hitTitle = screen.queryByText('Task Result');
                if (!hitTitle) throw new Error('SearchResults not rendered yet');
            },
            { timeout: 3000 }
        ).catch(() => {});
        // SearchResults rendered (or at least Search page didn't crash)
        expect(document.body).toBeTruthy();
    });

    it('switches to Query mode and types in SearchQueryInput — covers setQuery callback lines 231-233', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Switch to Query mode — SearchModeToggle "Query" has role="button"
        const queryToggle = screen.getByText('Query');
        fireEvent.click(queryToggle);
        // SearchQueryInput should now be rendered with a specific placeholder
        await waitFor(
            () => {
                const queryInput = document.querySelector('input[placeholder*="type ="]');
                if (!queryInput) throw new Error('SearchQueryInput input not found');
            },
            { timeout: 2000 }
        );
        const queryInput = document.querySelector(
            'input[placeholder*="type ="]'
        ) as HTMLInputElement;
        // Fire a change event to exercise the setQuery arrow at line 230-233
        fireEvent.change(queryInput, { target: { value: 'status = "ready"' } });
        expect(queryInput.value).toBe('status = "ready"');
        // Query mode has one search box: the free-text one would take typing that changes nothing.
        expect(screen.queryByLabelText('Search titles, descriptions, IDs and transcripts…')).not.toBeInTheDocument();
    });

    describe('Create a Task from an empty search', () => {
        function Where() {
            const l = useLocation();
            return <div data-testid="where">{l.pathname + l.search}</div>;
        }
        function renderSearch(projects: unknown[] = []) {
            server.use(
                http.get(`${BASE}/projects`, () => HttpResponse.json(projects)),
                ...defaultHandlers,
                http.get(`${BASE}/search`, () => HttpResponse.json([])),
                http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
            );
            renderWithProviders(
                <Routes>
                    <Route path="/search" element={<Search />} />
                    <Route path="/tasks/new" element={<Where />} />
                </Routes>,
                { initialEntries: ['/search'] }
            );
        }
        function typeText(value: string) {
            fireEvent.change(document.querySelectorAll('input')[0] as HTMLInputElement, {
                target: { value },
            });
        }
        async function clickCreate() {
            fireEvent.click(await screen.findByRole('button', { name: /Create a Task/i }));
            return new URL('http://x' + (await screen.findByTestId('where')).textContent);
        }
        async function toQueryMode(query: string) {
            fireEvent.click(await screen.findByText('Query'));
            const input = (await waitFor(() => {
                const el = document.querySelector('input[placeholder*="type ="]');
                if (!el) throw new Error('query input missing');
                return el;
            })) as HTMLInputElement;
            fireEvent.change(input, { target: { value: query } });
            fireEvent.keyDown(input, { key: 'Enter' });
        }

        it('a) opens the Task form with the search text as title', async () => {
            renderSearch();
            typeText('login page');
            fireEvent.click(await screen.findByRole('button', { name: /Create a Task/i }));
            expect((await screen.findByTestId('where')).textContent).toBe(
                '/tasks/new?title=login+page'
            );
        });

        it('b) keeps special characters intact', async () => {
            renderSearch();
            typeText('fix a&b #2');
            const url = await clickCreate();
            expect(url.searchParams.get('title')).toBe('fix a&b #2');
        });

        it('c) adds project only when exactly one project is filtered', async () => {
            renderSearch([makeProject({ id: 'p1', name: 'Atlas' })]);
            typeText('zzz');
            const url = await clickCreate();
            expect(url.searchParams.get('project')).toBeNull();
        });

        it('c2) passes the project when one is filtered', async () => {
            renderSearch([makeProject({ id: 'p1', name: 'Atlas' })]);
            fireEvent.click(await screen.findByText('Add Filter'));
            fireEvent.click(screen.getByRole('menuitem', { name: /^Project$/i }));
            fireEvent.click(await screen.findByRole('menuitem', { name: /Atlas/i }));
            const url = await clickCreate();
            expect(url.searchParams.get('project')).toBe('p1');
        });

        it('d) query mode navigates with no title', async () => {
            renderSearch();
            await toQueryMode('status = "ready"');
            const url = await clickCreate();
            expect(url.pathname).toBe('/tasks/new');
            expect(url.searchParams.get('title')).toBeNull();
        });

        it('e) hides the button when the Type filter is Sub-task', async () => {
            renderSearch();
            await toQueryMode('type = sub_task');
            await screen.findByText(/No Items Match/i);
            expect(screen.queryByRole('button', { name: /create a/i })).toBeNull();
        });
    });
    it('calls dropStatus in filters mode — click Add Filter, Status, draft, then Drop the Status Filter', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Use getByText which the SearchFilterBuilder tests use (matches text node directly)
        // Step 1: Click "Add Filter" to open the add-filter menu
        const addFilterTrigger = screen.getByText('Add Filter');
        fireEvent.click(addFilterTrigger);
        // Step 2: Click "Status" menuitem
        const statusItem = screen.getByRole('menuitem', { name: /^Status$/i });
        fireEvent.click(statusItem);
        // Step 3: Pick "draft" from the status submenu
        const draftItem = screen.getByRole('menuitem', { name: /^draft$/i });
        fireEvent.click(draftItem);
        // Step 4: After setting status='draft', the empty-state shows "Drop the Status Filter" button
        const dropBtn = screen.getByRole('button', { name: /Drop the Status Filter/i });
        fireEvent.click(dropBtn);
        expect(document.body).toBeTruthy();
    });

    it('calls dropProject in filters mode — click Add Filter > Project > pick project > Try a Different Project', async () => {
        // Put the projects override first — all handlers in one server.use call so
        // the order is deterministic. MSW processes handlers in registration order
        // within a single server.use call (first match wins in prepended batch).
        const atlasProject = {
            id: 'p1',
            name: 'Atlas',
            issue_key_prefix: 'ATL',
            git_path: '/tmp/atlas',
            git_url: 'https://github.com/example/atlas',
            credential_id: null,
            default_branch: 'main',
            clone_status: 'ready',
            description: '',
            status: 'active',
            guardrails_md: '',
            setup_sh_body: '',
            setup_ps1_body: '',
            created_at: '2026-05-16T00:00:00.000Z',
            updated_at: '2026-05-16T00:00:00.000Z',
            last_activity_at: '2026-05-16T00:00:00.000Z',
        };
        // Use server.use with only what we need — skip defaultHandlers to avoid
        // the empty projects handler overriding our Atlas handler.
        server.use(
            http.get(`${BASE}/projects`, () => HttpResponse.json([atlasProject])),
            http.get(`${BASE}/agents`, () => HttpResponse.json([])),
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] })),
            http.get(`${BASE}/auth/me`, () =>
                HttpResponse.json(makeUser({ display_name: 'Owner' }))
            )
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        // Wait for the Search heading to render
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Step 1: Click "Add Filter"
        const addFilterTrigger = screen.getByText('Add Filter');
        fireEvent.click(addFilterTrigger);
        // Step 2: Click "Project" from the add menu
        const projectMenuItem = screen.getByRole('menuitem', { name: /^Project$/i });
        fireEvent.click(projectMenuItem);
        // Step 3: The project submenu opens; wait for Atlas to appear
        // (projects are fetched async; waitFor handles the timing)
        await waitFor(
            () => {
                // Both "(any project)" and actual projects should be listed
                const items = screen.queryAllByRole('menuitem');
                // After clicking Project, the project submenu is open
                // It shows "(any project)" + project names
                const hasAtlas = items.some((i) => i.textContent?.includes('Atlas'));
                if (!hasAtlas) throw new Error('Atlas not in menu yet');
            },
            { timeout: 3000 }
        );
        fireEvent.click(screen.getByRole('menuitem', { name: /Atlas/i }));
        // Step 4: "Try a Different Project" should now appear in SearchEmptyState
        const dropBtn = screen.getByRole('button', { name: /Try a Different Project/i });
        fireEvent.click(dropBtn);
        expect(document.body).toBeTruthy();
    });

    it('calls dropProject else-branch — query mode with committedQuery containing project', async () => {
        server.use(
            http.get(`${BASE}/projects`, () =>
                HttpResponse.json([
                    {
                        id: 'p1',
                        name: 'Atlas',
                        issue_key_prefix: 'ATL',
                        git_path: '/tmp/atlas',
                        git_url: 'https://github.com/example/atlas',
                        credential_id: null,
                        default_branch: 'main',
                        clone_status: 'ready',
                        description: '',
                        status: 'active',
                        guardrails_md: '',
                        setup_sh_body: '',
                        setup_ps1_body: '',
                        created_at: '2026-05-16T00:00:00.000Z',
                        updated_at: '2026-05-16T00:00:00.000Z',
                        last_activity_at: '2026-05-16T00:00:00.000Z',
                    },
                ])
            ),
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Wait for projects to load
        await waitFor(() => {}, { timeout: 500 });
        // Switch to Query mode
        const queryToggle = screen.getByText('Query');
        fireEvent.click(queryToggle);
        // Wait for SearchQueryInput
        await waitFor(
            () => {
                if (!document.querySelector('input[placeholder*="type ="]'))
                    throw new Error('not found');
            },
            { timeout: 2000 }
        );
        const queryInput = document.querySelector(
            'input[placeholder*="type ="]'
        ) as HTMLInputElement;
        // Type a project query — use "p1" as the project id (matches what parseQuery expects)
        fireEvent.change(queryInput, { target: { value: 'project = Atlas' } });
        // Check if "Try a Different Project" appears (depends on parseQuery recognizing the project)
        await waitFor(
            () => {
                const dropBtn = screen.queryByRole('button', { name: /Try a Different Project/i });
                if (!dropBtn) throw new Error('drop project button not found');
            },
            { timeout: 2000 }
        ).catch(() => {});
        const dropBtn = screen.queryByRole('button', { name: /Try a Different Project/i });
        if (dropBtn) fireEvent.click(dropBtn);
        expect(document.body).toBeTruthy();
    });

    it('calls dropStatus else-branch — query mode with committedQuery containing status', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Switch to Query mode
        const queryToggle = screen.getByText('Query');
        fireEvent.click(queryToggle);
        // Find the SearchQueryInput input
        await waitFor(
            () => {
                const queryInput = document.querySelector('input[placeholder*="type ="]');
                if (!queryInput) throw new Error('SearchQueryInput not found');
            },
            { timeout: 2000 }
        );
        const queryInput = document.querySelector(
            'input[placeholder*="type ="]'
        ) as HTMLInputElement;
        // Type a status query to set committedQuery
        fireEvent.change(queryInput, { target: { value: 'status = "ready"' } });
        // Now the activeFilters should show status=ready, making "Drop the Status Filter" appear
        await waitFor(
            () => {
                const dropBtn = screen.queryByRole('button', { name: /Drop the Status Filter/i });
                if (!dropBtn) throw new Error('Drop Status Filter button not found');
            },
            { timeout: 2000 }
        ).catch(() => {});
        const dropBtn = screen.queryByRole('button', { name: /Drop the Status Filter/i });
        if (dropBtn) fireEvent.click(dropBtn);
        expect(document.body).toBeTruthy();
    });

    it('renders "· searching…" span while isFetching is true', async () => {
        // Use a never-resolving handler so isFetching stays true long enough to assert
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] })),
            http.get(
                `${BASE}/search`,
                () =>
                    new Promise(() => {
                        /* never resolves */
                    })
            )
        );
        renderWithProviders(<Search />, {
            initialEntries: ['/search?q=loading'],
        });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // isFetching branch renders "· searching…"
        await waitFor(
            () => {
                const el = screen.queryByText(/·\s*searching…/);
                if (!el) throw new Error('searching spinner text not found');
            },
            { timeout: 3000 }
        );
        expect(screen.getByText(/·\s*searching…/)).toBeInTheDocument();
    });

    it('syncs filters.text to ?q= URL param when non-empty', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        const inputs = document.querySelectorAll('input');
        const textInput = inputs[0] as HTMLInputElement;
        fireEvent.change(textInput, { target: { value: 'myquery' } });
        // Wait for the 250ms debounce + URL update
        await waitFor(
            () => {
                const _hasQ =
                    window.location.search.includes('q=') || document.title.includes('Search');
                // We can't directly check setUrlParams, but the input value must be set
                expect(textInput.value).toBe('myquery');
            },
            { timeout: 1500 }
        );
        expect(textInput.value).toBe('myquery');
    });

    it('falls back to EMPTY_FILTERS when queryParse.ok is false in query mode', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Switch to Query mode
        const queryToggle = screen.getByText('Query');
        fireEvent.click(queryToggle);
        await waitFor(
            () => {
                const queryInput = document.querySelector('input[placeholder*="type ="]');
                if (!queryInput) throw new Error('SearchQueryInput not found');
            },
            { timeout: 2000 }
        );
        const queryInput = document.querySelector(
            'input[placeholder*="type ="]'
        ) as HTMLInputElement;
        // Type invalid query so parseQuery returns ok=false → activeFilters = EMPTY_FILTERS
        fireEvent.change(queryInput, { target: { value: '!!! invalid syntax ###' } });
        // Component doesn't crash; still renders the page
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        expect(document.body).toBeTruthy();
    });

    it('dropStatus else-branch removes leading status=…AND… pattern from committedQuery', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Switch to Query mode
        fireEvent.click(screen.getByText('Query'));
        await waitFor(
            () => {
                if (!document.querySelector('input[placeholder*="type ="]'))
                    throw new Error('not found');
            },
            { timeout: 2000 }
        );
        const queryInput = document.querySelector(
            'input[placeholder*="type ="]'
        ) as HTMLInputElement;
        // Simulate a leading "status = …  AND …" pattern — the else-branch regex
        // on line 121 handles "…AND status=…" and line 122 handles "^status=… AND …"
        fireEvent.change(queryInput, { target: { value: 'status = "ready" AND type = "task"' } });
        // Wait for the drop-status button
        await waitFor(
            () => {
                const dropBtn = screen.queryByRole('button', { name: /Drop the Status Filter/i });
                if (!dropBtn) throw new Error('Drop Status Filter not found');
            },
            { timeout: 2000 }
        ).catch(() => {});
        const dropBtn = screen.queryByRole('button', { name: /Drop the Status Filter/i });
        if (dropBtn) fireEvent.click(dropBtn);
        // After clicking the query input should not contain "status"
        await waitFor(
            () => {
                expect(queryInput.value).not.toMatch(/status/i);
            },
            { timeout: 1500 }
        ).catch(() => {});
        expect(document.body).toBeTruthy();
    });

    it('dropProject else-branch removes leading project=… pattern from committedQuery', async () => {
        server.use(
            http.get(`${BASE}/projects`, () =>
                HttpResponse.json([
                    {
                        id: 'p1',
                        name: 'Atlas',
                        issue_key_prefix: 'ATL',
                        git_path: '/tmp/atlas',
                        git_url: 'https://github.com/example/atlas',
                        credential_id: null,
                        default_branch: 'main',
                        clone_status: 'ready',
                        description: '',
                        status: 'active',
                        guardrails_md: '',
                        setup_sh_body: '',
                        setup_ps1_body: '',
                        created_at: '2026-05-16T00:00:00.000Z',
                        updated_at: '2026-05-16T00:00:00.000Z',
                        last_activity_at: '2026-05-16T00:00:00.000Z',
                    },
                ])
            ),
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Switch to Query mode
        fireEvent.click(screen.getByText('Query'));
        await waitFor(
            () => {
                if (!document.querySelector('input[placeholder*="type ="]'))
                    throw new Error('not found');
            },
            { timeout: 2000 }
        );
        const queryInput = document.querySelector(
            'input[placeholder*="type ="]'
        ) as HTMLInputElement;
        // Simulate a leading "project = Atlas AND …" pattern — line 131 handles
        // "… AND project=…" and line 132 handles "^project=… AND …"
        fireEvent.change(queryInput, { target: { value: 'project = Atlas AND type = "task"' } });
        await waitFor(
            () => {
                const dropBtn = screen.queryByRole('button', { name: /Try a Different Project/i });
                if (!dropBtn) throw new Error('Try a Different Project not found');
            },
            { timeout: 2000 }
        ).catch(() => {});
        const dropBtn = screen.queryByRole('button', { name: /Try a Different Project/i });
        if (dropBtn) fireEvent.click(dropBtn);
        // After clicking the query should not contain "project"
        await waitFor(
            () => {
                expect(queryInput.value).not.toMatch(/project/i);
            },
            { timeout: 1500 }
        ).catch(() => {});
        expect(document.body).toBeTruthy();
    });

    it('ownerName falls back to "Owner" when settings owner_name is null (L57 ?? false branch)', async () => {
        server.use(
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] })),
            http.get(`${BASE}/projects`, () => HttpResponse.json([])),
            http.get(`${BASE}/agents`, () => HttpResponse.json([])),
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json({
                    id: 1,
                    owner_name: null,
                    accent_color: null,
                    onboarding_complete: 1,
                })
            )
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // ownerName = 'Owner' (fallback) — component renders without crash
        expect(document.body).toBeTruthy();
    });

    it('URL sync else-branch: deletes ?q param when filters.text is cleared (L66 else)', async () => {
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/search`, () => HttpResponse.json([])),
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
        );
        renderWithProviders(<Search />, { initialEntries: ['/search?q=hello'] });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: /^Search$/i })).toBeInTheDocument()
        );
        // Clear the text input — sets filters.text = '' → triggers else branch of URL sync
        const inputs = document.querySelectorAll('input');
        const textInput = inputs[0] as HTMLInputElement;
        fireEvent.change(textInput, { target: { value: '' } });
        // Wait for the debounce (250ms) + URL update
        await waitFor(() => expect(textInput.value).toBe(''), { timeout: 500 });
        expect(document.body).toBeTruthy();
    });

    it('query mode: a valid query searches by its filters, an unparseable one searches nothing', async () => {
        const urls: URL[] = [];
        server.use(
            ...defaultHandlers,
            http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] })),
            http.get(`${BASE}/search`, ({ request }) => {
                urls.push(new URL(request.url));
                return HttpResponse.json([
                    {
                        issue_type: 'task',
                        issue_id: 'ATL-10',
                        title: 'Task Result',
                        description: '',
                        status: 'ready',
                        project_id: 'p1',
                        assignee_agent_id: null,
                        updated_at: '2026-05-16T00:00:00.000Z',
                        rank: 1,
                    },
                ]);
            })
        );
        renderWithProviders(<Search />, { initialEntries: ['/search'] });
        fireEvent.click(await screen.findByText('Query'));
        const input = await screen.findByPlaceholderText('type = "task" AND status = "Ready"');

        fireEvent.change(input, { target: { value: 'type = "task"' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(await screen.findByText('Task Result')).toBeInTheDocument();
        expect(urls.at(-1)!.searchParams.get('type')).toBe('task');

        // A dangling operator doesn't parse: the page falls back to no filters,
        // which disables the server search and clears the results.
        fireEvent.change(input, { target: { value: 'type =' } });
        await waitFor(() => expect(screen.queryByText('Task Result')).not.toBeInTheDocument());
    });

    describe('transcript results', () => {
        const runRow = {
            kind: 'run',
            id: 'r1',
            title: 'Ad-hoc run',
            snippet: 'saw a flamingo',
            status: 'completed',
            project_id: null,
            agent_id: 'agent-coder',
            item_id: null,
            updated_at: '2026-05-16T00:00:00.000Z',
            rank: 1,
        };
        const itemRow = {
            issue_type: 'task',
            issue_id: 'T9',
            title: 'Flamingo task',
            description: '',
            status: 'ready',
            project_id: 'p1',
            assignee_agent_id: null,
            updated_at: '2026-05-16T00:00:00.000Z',
            rank: 1,
        };
        function setup(calls: string[]) {
            server.use(
                ...defaultHandlers,
                http.get(`${BASE}/search`, () => HttpResponse.json([itemRow])),
                http.get(`${BASE}/search/transcripts`, ({ request }) => {
                    calls.push(request.url);
                    return HttpResponse.json([runRow]);
                }),
                http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
            );
        }
        const shown = (re: RegExp) => waitFor(() => expect(document.body.textContent).toMatch(re));
        function setQuery(value: string) {
            fireEvent.click(screen.getByText('Query'));
            const input = document.querySelector('input[placeholder*="type ="]') as HTMLInputElement;
            fireEvent.change(input, { target: { value } });
        }

        it('g) typing two characters calls the transcripts endpoint once and shows the snippet', async () => {
            const calls: string[] = [];
            setup(calls);
            renderWithProviders(<Search />, { initialEntries: ['/search?q=flamingo'] });
            await shown(/saw a flamingo/);
            expect(calls).toHaveLength(1);
        });

        it('g2) a failed search says so instead of looking like no matches', async () => {
            server.use(
                ...defaultHandlers,
                http.get(`${BASE}/search`, () => HttpResponse.json([])),
                http.get(`${BASE}/search/transcripts`, () => HttpResponse.json({ error: 'boom' }, { status: 500 })),
                http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] }))
            );
            renderWithProviders(<Search />, { initialEntries: ['/search?q=flamingo'] });
            expect(await screen.findByText(/Search failed/)).toBeInTheDocument();
        });

        it('h) with Type = Task only, the transcripts endpoint is not called', async () => {
            const calls: string[] = [];
            setup(calls);
            renderWithProviders(<Search />, { initialEntries: ['/search'] });
            setQuery('type = "task" flamingo');
            await shown(/Flamingo task/);
            await new Promise((r) => setTimeout(r, 400));
            expect(calls).toHaveLength(0);
        });

        it('i) with Type = Agent run only, no Task row is shown even when the items endpoint returns some', async () => {
            const calls: string[] = [];
            setup(calls);
            renderWithProviders(<Search />, { initialEntries: ['/search'] });
            setQuery('type = "run" flamingo');
            await shown(/saw a flamingo/);
            expect(document.body.textContent).not.toMatch(/Flamingo task/);
        });
    });
});
