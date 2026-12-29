// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IJiraSource } from '@atlas/shared';
import { makeProject, makeProjectRepo } from '../../test-utils/factories.js';
import { makeWorkflow } from '../../test-utils/workflowFixtures.js';
import * as apiModule from '../../api/api.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { ProjectJiraCard } from './ProjectJiraCard.js';

const BASE = 'http://localhost:3000/api';
const PROJECT = makeProject({ id: 'p1', name: 'Acme' });

const SOURCE: IJiraSource = {
    id: 1,
    project_id: 'p1',
    jql: 'project = ATL AND labels = api',
    workflow_id: 'wf-1',
    repo_ids: ['r-api'],
    owner_user_id: 'u-1',
    owner_name: 'Alice',
};

let posted: unknown[] = [];

function mockSources(initial: IJiraSource[]) {
    let rows = [...initial];
    server.use(
        http.get(`${BASE}/projects/p1/jira-sources`, () => HttpResponse.json(rows)),
        http.get(`${BASE}/projects/p1/repos`, () =>
            HttpResponse.json([
                makeProjectRepo({ id: 'r-api', project_id: 'p1', name: 'api' }),
                makeProjectRepo({ id: 'r-web', project_id: 'p1', name: 'web' }),
            ])
        ),
        http.get(`${BASE}/workflows`, () =>
            HttpResponse.json([
                makeWorkflow({ id: 'wf-1', name: 'Delivery', project_id: 'p1' }),
                // A sub-workflow can't take a Task, so it must not be offered.
                makeWorkflow({ id: 'wf-sub', name: 'Build sub-task', input_kind: 'sub_task' }),
                makeWorkflow({ id: 'wf-other', name: 'Other project', project_id: 'p2' }),
            ])
        ),
        http.get(`${BASE}/me/jira`, () =>
            HttpResponse.json({ api_token_set: true, enabled: true })
        ),
        http.get(`${BASE}/me/connections`, () => HttpResponse.json([])),
        http.get(`${BASE}/jira/sources/:id/my-query`, () =>
            HttpResponse.json({ error: 'No query yet', kind: 'not_found' }, { status: 404 })
        ),
        http.post(`${BASE}/projects/p1/jira-sources`, async ({ request }) => {
            const body = (await request.json()) as Record<string, unknown>;
            posted.push(body);
            const row = { id: rows.length + 1, project_id: 'p1', ...body } as IJiraSource;
            rows = [...rows, row];
            return HttpResponse.json(row, { status: 201 });
        }),
        http.patch(`${BASE}/projects/p1/jira-sources/:id`, async ({ request }) => {
            const body = (await request.json()) as Record<string, unknown>;
            posted.push(body);
            return HttpResponse.json({ ...SOURCE, ...body });
        }),
        http.delete(`${BASE}/projects/p1/jira-sources/:id`, () => {
            rows = [];
            return new HttpResponse(null, { status: 204 });
        })
    );
}

function renderCard() {
    renderWithProviders(
        <>
            <SspartToaster />
            <ProjectJiraCard project={PROJECT} />
        </>
    );
}

beforeEach(() => {
    posted = [];
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe('ProjectJiraCard', () => {
    it('lists a source as its query, workflow, repos and the person it syncs as', async () => {
        mockSources([SOURCE]);
        renderCard();
        expect(await screen.findByText('project = ATL AND labels = api')).toBeInTheDocument();
        expect(screen.getByText('Delivery')).toBeInTheDocument();
        expect(screen.getByText('api')).toBeInTheDocument();
        expect(screen.getByText(/Syncs as Alice/)).toBeInTheDocument();
    });

    it('says so when the project has no sources', async () => {
        mockSources([]);
        renderCard();
        expect(await screen.findByText('No Jira sources yet')).toBeInTheDocument();
    });

    it('adds a combo, offering only workflows that take this project’s Tasks', async () => {
        mockSources([]);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Add source/i }));

        await userEvent.type(screen.getByLabelText(/JQL/i), 'labels = web');
        await userEvent.click(screen.getByLabelText(/Workflow/i));
        const listbox = await screen.findByRole('listbox');
        expect(within(listbox).getByText('Delivery')).toBeInTheDocument();
        // A sub-workflow and another project's workflow can't work these Tasks.
        expect(within(listbox).queryByText('Build sub-task')).not.toBeInTheDocument();
        expect(within(listbox).queryByText('Other project')).not.toBeInTheDocument();
        await userEvent.click(within(listbox).getByText('Delivery'));

        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(posted).toContainEqual(
                expect.objectContaining({ jql: 'labels = web', workflow_id: 'wf-1' })
            )
        );
    });

    it('edits a source without recreating it — the id is the global order', async () => {
        mockSources([SOURCE]);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Actions for source 1/i }));
        await userEvent.click(await screen.findByText('Edit'));

        const jql = screen.getByLabelText(/JQL/i);
        await userEvent.clear(jql);
        await userEvent.type(jql, 'project = ATL');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() =>
            expect(posted).toContainEqual(expect.objectContaining({ jql: 'project = ATL' }))
        );
    });

    it('removes a source after confirmation', async () => {
        mockSources([SOURCE]);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Actions for source 1/i }));
        await userEvent.click(await screen.findByText('Remove'));
        await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
        expect(await screen.findByText('No Jira sources yet')).toBeInTheDocument();
    });

    it("Sync now syncs only this project's sources, not every project", async () => {
        mockSources([SOURCE]);
        let projectSync = 0;
        let globalSync = 0;
        server.use(
            http.post(`${BASE}/projects/p1/jira-sync`, () => {
                projectSync++;
                return HttpResponse.json({
                    imported: 2,
                    queued: 0,
                    needs_workflow: 0,
                    updated: 0,
                    comments_imported: 0,
                    comments_posted: 1,
                });
            }),
            http.post(`${BASE}/me/jira/sync`, () => {
                globalSync++;
                return HttpResponse.json({});
            })
        );
        renderCard();
        const btn = await screen.findByRole('button', { name: /Sync now/i });
        await waitFor(() => expect(btn).toBeEnabled());
        await userEvent.click(btn);
        expect(
            await screen.findByText('Jira sync for Acme: 2 imported, 1 comment(s) posted')
        ).toBeInTheDocument();
        expect(projectSync).toBe(1);
        expect(globalSync).toBe(0);
    });

    it('Sync now waits for a source, and says each one syncs as its owner', async () => {
        mockSources([]);
        renderCard();
        const btn = await screen.findByRole('button', { name: /Sync now/i });
        await waitFor(() => expect(btn).toBeDisabled());
        await userEvent.hover(btn.parentElement as HTMLElement);
        expect(await screen.findByRole('tooltip')).toHaveTextContent(/each with its owner's Jira connection/);
    });

    it('points at Settings → Connections, and holds Add source, until you connect', async () => {
        mockSources([SOURCE]);
        server.use(
            http.get(`${BASE}/me/jira`, () =>
                HttpResponse.json({ api_token_set: false, enabled: false })
            )
        );
        renderCard();
        expect(await screen.findByText(/Connect Atlassian in/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Settings → Connections' })).toHaveAttribute('href', '/settings?tab=connections');
        const add = screen.getByRole('button', { name: /Add source/i });
        expect(add).toBeDisabled();
        await userEvent.hover(add.parentElement as HTMLElement);
        expect(await screen.findByRole('tooltip')).toHaveTextContent(/a source syncs as you/);
        // Someone else's source can still be synced from here.
        expect(screen.getByRole('button', { name: /Sync now/i })).toBeEnabled();
    });

    // Connected but switched off is the silent case: sources look configured and
    // nothing is polled, so the card has to say so rather than look healthy.
    it('warns when the site is connected but Import is switched off', async () => {
        mockSources([]);
        server.use(
            http.get(`${BASE}/me/jira`, () =>
                HttpResponse.json({ api_token_set: true, enabled: false })
            )
        );
        renderCard();
        expect(await screen.findByText(/Your Jira import is switched off/)).toBeInTheDocument();
        expect(screen.queryByText(/Connect Atlassian in/)).not.toBeInTheDocument();
    });

    it('shows why the sources could not load', async () => {
        mockSources([]);
        server.use(
            http.get(`${BASE}/projects/p1/jira-sources`, () =>
                HttpResponse.json({ error: 'Sources unavailable' }, { status: 500 })
            )
        );
        renderCard();
        expect(await screen.findByText('Sources unavailable')).toBeInTheDocument();
        expect(screen.queryByText('No Jira sources yet')).not.toBeInTheDocument();
    });

    it('names unknown workflows and repos by id, and a source with no workflow as such', async () => {
        mockSources([
            { ...SOURCE, id: 1, workflow_id: 'wf-gone', repo_ids: ['r-gone'] },
            { ...SOURCE, id: 2, jql: 'labels = ops', workflow_id: null },
        ]);
        renderCard();
        expect(await screen.findByText('wf-gone')).toBeInTheDocument();
        expect(screen.getByText('r-gone')).toBeInTheDocument();
        expect(
            within(screen.getByTestId('jira-source-2')).getByText('No workflow — you pick one')
        ).toBeInTheDocument();
    });

    it('keeps the source and toasts the error when removing fails', async () => {
        mockSources([SOURCE]);
        server.use(
            http.delete(`${BASE}/projects/p1/jira-sources/:id`, () =>
                HttpResponse.json({ error: 'Source is locked' }, { status: 409 })
            )
        );
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Actions for source 1/i }));
        await userEvent.click(await screen.findByText('Remove'));
        await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
        expect(await screen.findByText('Source is locked')).toBeInTheDocument();
        expect(screen.getByText('project = ATL AND labels = api')).toBeInTheDocument();
    });

    it('falls back to a generic message when removing rejects with a non-Error', async () => {
        mockSources([SOURCE]);
        vi.spyOn(apiModule.api.jiraSources, 'remove').mockRejectedValueOnce('nope');
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Actions for source 1/i }));
        await userEvent.click(await screen.findByText('Remove'));
        await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
        expect(await screen.findByText('Could not remove the source')).toBeInTheDocument();
    });

    it('cancelling the remove confirmation keeps the source', async () => {
        mockSources([SOURCE]);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Actions for source 1/i }));
        await userEvent.click(await screen.findByText('Remove'));
        await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
        await waitFor(() =>
            expect(screen.queryByText('Remove this source?')).not.toBeInTheDocument()
        );
        expect(screen.getByText('project = ATL AND labels = api')).toBeInTheDocument();
    });

    it('toasts a failed sync, with a generic fallback for a non-Error', async () => {
        mockSources([SOURCE]);
        server.use(
            http.post(`${BASE}/projects/p1/jira-sync`, () =>
                HttpResponse.json({ error: 'Jira is down' }, { status: 502 })
            )
        );
        renderCard();
        const btn = await screen.findByRole('button', { name: /Sync now/i });
        await waitFor(() => expect(btn).toBeEnabled());
        await userEvent.click(btn);
        expect(await screen.findByText('Jira is down')).toBeInTheDocument();

        vi.spyOn(apiModule.api.jira, 'syncProject').mockRejectedValueOnce('nope');
        await waitFor(() => expect(btn).toBeEnabled());
        await userEvent.click(btn);
        expect(await screen.findByText('Sync failed')).toBeInTheDocument();
    });

    it('keeps the dialog open with the error when saving fails', async () => {
        mockSources([]);
        server.use(
            http.post(`${BASE}/projects/p1/jira-sources`, () =>
                HttpResponse.json({ error: 'Invalid JQL' }, { status: 400 })
            )
        );
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Add source/i }));
        await userEvent.type(screen.getByLabelText(/JQL/i), 'bad (');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText('Invalid JQL')).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toBeInTheDocument();

        vi.spyOn(apiModule.api.jiraSources, 'create').mockRejectedValueOnce('nope');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText('Could not save the source')).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('a new source starts with every repo; clearing them all blocks Save', async () => {
        mockSources([SOURCE]);
        renderCard();
        // The repo chip means the repos have loaded, so the dialog seeds its selection from them.
        expect(await screen.findByText('api')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: /Add source/i }));
        await userEvent.type(screen.getByLabelText(/JQL/i), 'labels = web');
        const save = screen.getByRole('button', { name: 'Save' });
        expect(save).toBeEnabled();

        await userEvent.click(screen.getByLabelText(/Repos/i));
        const listbox = await screen.findByRole('listbox');
        await userEvent.click(within(listbox).getByText('api'));
        await userEvent.click(within(listbox).getByText('web'));
        expect(save).toBeDisabled();
    });

    it('falls back to a generic message when loading rejects with a non-Error', async () => {
        mockSources([]);
        vi.spyOn(apiModule.api.jiraSources, 'list').mockRejectedValue('nope');
        renderCard();
        expect(await screen.findByText('Could not load the sources')).toBeInTheDocument();
    });

    it('shows Syncing… while a sync is in flight', async () => {
        mockSources([SOURCE]);
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        server.use(
            http.post(`${BASE}/projects/p1/jira-sync`, async () => {
                await gate;
                return HttpResponse.json({ imported: 0, comments_posted: 0 });
            })
        );
        renderCard();
        const btn = await screen.findByRole('button', { name: /Sync now/i });
        await waitFor(() => expect(btn).toBeEnabled());
        await userEvent.click(btn);
        expect(await screen.findByRole('button', { name: /Syncing…/ })).toBeDisabled();
        release();
        expect(
            await screen.findByText('Jira sync for Acme: 0 imported, 0 comment(s) posted')
        ).toBeInTheDocument();
    });
});

describe('ProjectJiraCard — personal sources', () => {
    afterEach(() => vi.restoreAllMocks());

    it('shows a member their own query on a personal source, and tests and saves it', async () => {
        mockSources([{ ...SOURCE, personal: true }]);
        const saved: unknown[] = [];
        server.use(
            http.post(`${BASE}/jira/sources/1/my-query/test`, () =>
                HttpResponse.json({
                    jql: '(x) AND (y)',
                    count: 2,
                    issues: [
                        { key: 'ATL-1', summary: 'a', owned_by: null },
                        { key: 'ATL-2', summary: 'b', owned_by: 'Ann' },
                    ],
                })
            ),
            http.put(`${BASE}/jira/sources/1/my-query`, async ({ request }) => {
                const body = (await request.json()) as { jql: string; workflow_id: string | null };
                saved.push(body);
                return HttpResponse.json({ source_id: 1, ...body, created_at: '2026-11-30T00:00:00.000Z' });
            })
        );
        renderCard();
        expect(await screen.findByText(/Personal: each member adds their own query/)).toBeInTheDocument();
        const box = await screen.findByRole('textbox', { name: 'My query' });
        await userEvent.type(box, 'assignee = currentUser()');
        await userEvent.click(screen.getByRole('button', { name: 'Test' }));
        // One issue is one Task: a match someone else already owns says so.
        expect(await screen.findByText(/matches: ATL-1, ATL-2 \(owned by Ann\)/)).toBeInTheDocument();
        // The member picks their own workflow; the team one is the default.
        await userEvent.click(screen.getByLabelText('My workflow'));
        const listbox = await screen.findByRole('listbox');
        expect(within(listbox).getByText('Team workflow (Delivery)')).toBeInTheDocument();
        expect(within(listbox).queryByText('Other project')).not.toBeInTheDocument();
        await userEvent.click(within(listbox).getByText('Delivery'));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(saved).toEqual([{ jql: 'assignee = currentUser()', workflow_id: 'wf-1' }])
        );
    });

    it('lets an admin mark a new source personal', async () => {
        mockSources([]);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Add source/i }));
        await userEvent.type(screen.getByLabelText('JQL'), 'project = ATL');
        await userEvent.click(screen.getByLabelText(/Personal/));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(posted).toContainEqual(expect.objectContaining({ jql: 'project = ATL', personal: true })));
    });
});
