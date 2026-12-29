// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IAzdoConnection, IAzdoSource } from '@atlas/shared';
import { makeProject, makeProjectRepo, makeUser } from '../../test-utils/factories.js';
import { makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { ProjectAzdoCard } from './ProjectAzdoCard.js';

const BASE = 'http://localhost:3000/api';
const PROJECT = makeProject({ id: 'p1', name: 'Acme' });
const ME = makeUser({ id: 'u-me' });
const ORG = 'https://dev.azure.com/acme';

const CONNECTED: IAzdoConnection = { configured: true, org_url: ORG, key_owner_name: 'Bot Owner' };
const NOT_CONNECTED: IAzdoConnection = { configured: false, org_url: null, key_owner_name: null };

const SOURCE: IAzdoSource = {
    id: 7,
    project_id: 'p1',
    azdo_project_id: 'proj-1',
    azdo_project_name: 'Fabrikam',
    area_path: 'Fabrikam\\Web',
    work_item_types: ['Task', 'Bug'],
    done_state: 'Closed',
    workflow_id: 'wf-1',
    repo_ids: ['r-api'],
    owner_user_id: 'u-1',
    owner_name: 'Alice',
    last_sync_at: null,
    last_sync_ok: null,
    last_sync_message: null,
    personal: false,
};

type Role = 'org-admin' | 'project-admin' | 'member';

interface Calls {
    keys: unknown[];
    cleared: number;
    created: unknown[];
    patched: unknown[];
    deleted: string[];
    synced: number;
    statesAsked: string[];
}

function mock({
    role = 'org-admin',
    conn = CONNECTED,
    sources = [SOURCE],
}: { role?: Role; conn?: IAzdoConnection; sources?: IAzdoSource[] | 'error' } = {}) {
    const calls: Calls = { keys: [], cleared: 0, created: [], patched: [], deleted: [], synced: 0, statesAsked: [] };
    let connection = conn;
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json({ ...ME, org_role: role === 'org-admin' ? 'admin' : 'member' })),
        http.get(`${BASE}/projects/p1/members`, () =>
            HttpResponse.json([{ user_id: 'u-me', role: role === 'member' ? 'member' : 'admin' }]),
        ),
        http.get(`${BASE}/azdo/connection`, () => HttpResponse.json(connection)),
        http.get(`${BASE}/me/connections`, () => HttpResponse.json([])),
        http.get(`${BASE}/azdo/sources/:id/my-query`, () => HttpResponse.json({ error: 'No query yet' }, { status: 404 })),
        http.put(`${BASE}/azdo/connection`, async ({ request }) => {
            calls.keys.push(await request.json());
            connection = CONNECTED;
            return HttpResponse.json(connection);
        }),
        http.delete(`${BASE}/azdo/connection`, () => {
            calls.cleared++;
            connection = NOT_CONNECTED;
            return new HttpResponse(null, { status: 204 });
        }),
        http.get(`${BASE}/projects/p1/azdo-sources`, () =>
            sources === 'error' ? HttpResponse.json({ error: 'Boom' }, { status: 500 }) : HttpResponse.json(sources),
        ),
        http.get(`${BASE}/projects/p1/azdo-projects`, () =>
            HttpResponse.json([
                { id: 'proj-1', name: 'Fabrikam' },
                { id: 'proj-2', name: 'Contoso' },
            ]),
        ),
        http.get(`${BASE}/projects/p1/azdo-areas`, ({ request }) => {
            const p = new URL(request.url).searchParams.get('azdo_project');
            return HttpResponse.json(p === 'proj-2' ? ['Contoso', 'Contoso\\Ops'] : ['Fabrikam', 'Fabrikam\\Web']);
        }),
        http.get(`${BASE}/projects/p1/azdo-states`, ({ request }) => {
            const u = new URL(request.url);
            calls.statesAsked.push(`${u.searchParams.get('azdo_project')}:${u.searchParams.get('types')}`);
            return HttpResponse.json(['New', 'Active', 'Closed', 'Shipped']);
        }),
        http.get(`${BASE}/projects/p1/repos`, () =>
            HttpResponse.json([
                makeProjectRepo({ id: 'r-api', project_id: 'p1', name: 'api' }),
                makeProjectRepo({ id: 'r-web', project_id: 'p1', name: 'web' }),
            ]),
        ),
        http.get(`${BASE}/workflows`, () =>
            HttpResponse.json([
                makeWorkflow({ id: 'wf-1', name: 'Delivery', project_id: 'p1' }),
                makeWorkflow({ id: 'wf-sub', name: 'Build sub-task', input_kind: 'sub_task' }),
                makeWorkflow({ id: 'wf-other', name: 'Other project', project_id: 'p2' }),
            ]),
        ),
        http.post(`${BASE}/projects/p1/azdo-sources`, async ({ request }) => {
            calls.created.push(await request.json());
            return HttpResponse.json(SOURCE, { status: 201 });
        }),
        http.patch(`${BASE}/projects/p1/azdo-sources/:id`, async ({ request }) => {
            calls.patched.push(await request.json());
            return HttpResponse.json(SOURCE);
        }),
        http.delete(`${BASE}/projects/p1/azdo-sources/:id`, ({ params }) => {
            calls.deleted.push(String(params['id']));
            return new HttpResponse(null, { status: 204 });
        }),
        http.post(`${BASE}/projects/p1/azdo-sync`, () => {
            calls.synced++;
            return HttpResponse.json({ imported: 2, queued: 1, needs_workflow: 1, updated: 3, comments_posted: 4 });
        }),
    );
    renderWithProviders(
        <>
            <SspartToaster />
            <ProjectAzdoCard project={PROJECT} />
        </>,
    );
    return calls;
}

describe('ProjectAzdoCard', () => {
    it('an org admin sees Connect when Azure DevOps is not connected', async () => {
        mock({ conn: NOT_CONNECTED, sources: [] });
        expect(await screen.findByText('Not connected')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
        expect(screen.queryByText('An org admin has to connect Azure DevOps first.')).toBeNull();
        expect(screen.queryByRole('button', { name: /Add Azure DevOps source/ })).toBeNull();
        expect(await screen.findByText('No Azure DevOps sources yet.')).toBeInTheDocument();
    });

    it('a project admin who is not an org admin is told to ask an org admin, with no Connect or Add', async () => {
        mock({ role: 'project-admin', conn: NOT_CONNECTED, sources: [] });
        expect(await screen.findByText('An org admin has to connect Azure DevOps first.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add Azure DevOps source/ })).toBeNull();
    });

    it('Connect PUTs the trimmed org URL and token (a password field) and toasts', async () => {
        const calls = mock({ conn: NOT_CONNECTED, sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Connect Azure DevOps' }));
        const token = dialog.getByLabelText('Personal access token');
        expect(token).toHaveAttribute('type', 'password');
        const connect = dialog.getByRole('button', { name: 'Connect' });
        await userEvent.type(dialog.getByLabelText('Organization URL'), ` ${ORG} `);
        expect(connect).toBeDisabled();
        await userEvent.type(token, ' pat123 ');
        await userEvent.click(connect);
        await waitFor(() => expect(calls.keys).toEqual([{ org_url: ORG, token: 'pat123' }]));
        expect(await screen.findByText('Azure DevOps connected')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(await screen.findByText(`Connected to ${ORG} as Bot Owner`)).toBeInTheDocument();
    });

    it('a refused token shows the error in the dialog; Cancel closes it', async () => {
        mock({ conn: NOT_CONNECTED, sources: [] });
        server.use(
            http.put(`${BASE}/azdo/connection`, () => HttpResponse.json({ error: 'Azure DevOps refused this access token' }, { status: 400 })),
        );
        await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
        const dialog = within(await screen.findByRole('dialog'));
        await userEvent.type(dialog.getByLabelText('Organization URL'), ORG);
        await userEvent.type(dialog.getByLabelText('Personal access token'), 'bad');
        await userEvent.click(dialog.getByRole('button', { name: 'Connect' }));
        expect(await dialog.findByText('Azure DevOps refused this access token')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('Replace token pre-fills the org URL; Disconnect asks and clears', async () => {
        const calls = mock();
        await userEvent.click(await screen.findByRole('button', { name: 'Replace token' }));
        const connect = within(await screen.findByRole('dialog', { name: 'Connect Azure DevOps' }));
        expect(connect.getByLabelText('Organization URL')).toHaveValue(ORG);
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText(/Every project's Azure DevOps sources stop syncing/)).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Disconnect' }));
        await waitFor(() => expect(calls.cleared).toBe(1));
        expect(await screen.findByText('Not connected')).toBeInTheDocument();
    });

    it('a failed Disconnect toasts; a project admin sees no Replace token or Disconnect', async () => {
        mock({ conn: { configured: true, org_url: null, key_owner_name: null } });
        expect(await screen.findByText('Connected')).toBeInTheDocument();
        server.use(http.delete(`${BASE}/azdo/connection`, () => HttpResponse.json({ error: 'Nope' }, { status: 500 })));
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));
        expect(await screen.findByText('Nope')).toBeInTheDocument();
    });

    it('a project admin sees the connection and Add, but no Replace token or Disconnect (hidden, not greyed)', async () => {
        mock({ role: 'project-admin' });
        expect(await screen.findByText(`Connected to ${ORG} as Bot Owner`)).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: /Add Azure DevOps source/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Replace token' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    });

    it('lists a source: project, area, types, repos, workflow, done state and owner', async () => {
        mock();
        const row = within(await screen.findByTestId('azdo-source-7'));
        expect(row.getByText('Fabrikam')).toBeInTheDocument();
        expect(row.getByText('Fabrikam\\Web')).toBeVisible();
        expect(row.getByText('Task')).toBeInTheDocument();
        expect(row.getByText('Bug')).toBeInTheDocument();
        expect(row.getByText('api')).toBeInTheDocument();
        expect(row.getByText('Delivery · Done sets Closed · Syncs as Alice')).toBeInTheDocument();
    });

    it('a member sees only personal sources, with no Add, Sync now or row menu', async () => {
        mock({ role: 'member', sources: [{ ...SOURCE, workflow_id: null, owner_name: null, personal: true }, { ...SOURCE, id: 8, area_path: 'Team only' }] });
        expect(await screen.findByText('No workflow: Tasks stay Draft · Done sets Closed · Personal: each member adds their own query')).toBeInTheDocument();
        expect(screen.queryByText('Team only')).toBeNull();
        await waitFor(() => expect(screen.queryByRole('button', { name: /Add Azure DevOps source/ })).toBeNull());
        expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Actions for source 7' })).toBeNull();
    });

    it('a failed last sync shows its message; Sync now toasts the summary; a failed sync toasts its error', async () => {
        const calls = mock({ sources: [{ ...SOURCE, last_sync_ok: false, last_sync_message: 'Azure DevOps refused the access token' }] });
        expect(await screen.findByText('Azure DevOps refused the access token')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: /Sync now/ }));
        expect(await screen.findByText('Imported 2 (1 queued, 1 need a workflow), refreshed 3, 4 comment(s) out.')).toBeInTheDocument();
        expect(calls.synced).toBe(1);
        server.use(http.post(`${BASE}/projects/p1/azdo-sync`, () => HttpResponse.json({ error: 'Rate limited' }, { status: 429 })));
        await userEvent.click(screen.getByRole('button', { name: /Sync now/ }));
        expect(await screen.findByText('Rate limited')).toBeInTheDocument();
    });

    it('Sync now is disabled with no sources', async () => {
        mock({ sources: [] });
        expect(await screen.findByRole('button', { name: /Sync now/ })).toBeDisabled();
    });

    it('a sources load error is shown', async () => {
        mock({ sources: 'error' });
        expect(await screen.findByText('Boom')).toBeInTheDocument();
    });

    it('Add source defaults the project, its root area, the three types and Closed; switching project reloads areas', async () => {
        const calls = mock({ sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: /Add Azure DevOps source/ }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Add Azure DevOps source' }));
        await waitFor(() => expect(dialog.getByLabelText('Azure project')).toHaveTextContent('Fabrikam'));
        await waitFor(() => expect(dialog.getByLabelText('Area path')).toHaveTextContent('Fabrikam'));
        await waitFor(() => expect(dialog.getByLabelText('Done state')).toHaveTextContent('Closed'));
        expect(calls.statesAsked).toContain('proj-1:Task,Bug,User Story');
        expect(dialog.getByLabelText('Repos')).toHaveTextContent(/api.*web/);

        await userEvent.click(dialog.getByLabelText('Azure project'));
        await userEvent.click(await screen.findByRole('option', { name: 'Contoso' }));
        await waitFor(() => expect(dialog.getByLabelText('Area path')).toHaveTextContent('Contoso'));
        await userEvent.click(dialog.getByLabelText('Area path'));
        await userEvent.click(await screen.findByRole('option', { name: 'Contoso\\Ops' }));
        await userEvent.click(dialog.getByLabelText('Done state'));
        await userEvent.click(await screen.findByRole('option', { name: 'Shipped' }));
        await userEvent.click(dialog.getByLabelText('Workflow'));
        const listbox = within(await screen.findByRole('listbox'));
        expect(listbox.queryByText('Build sub-task')).toBeNull();
        expect(listbox.queryByText('Other project')).toBeNull();
        await userEvent.click(listbox.getByText('Delivery'));

        await userEvent.click(dialog.getByRole('button', { name: 'Add source' }));
        await waitFor(() =>
            expect(calls.created).toEqual([
                {
                    azdo_project_id: 'proj-2',
                    area_path: 'Contoso\\Ops',
                    work_item_types: ['Task', 'Bug', 'User Story'],
                    done_state: 'Shipped',
                    workflow_id: 'wf-1',
                    repo_ids: ['r-api', 'r-web'],
                    personal: false,
                },
            ]),
        );
        expect(await screen.findByText('Source added')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('no types or no repos blocks Add and says why', async () => {
        mock({ sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: /Add Azure DevOps source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        await waitFor(() => expect(dialog.getByLabelText('Done state')).toHaveTextContent('Closed'));
        const add = dialog.getByRole('button', { name: 'Add source' });
        expect(add).toBeEnabled();
        const typesInput = dialog.getByLabelText('Work item types');
        for (let i = 0; i < 3; i++) await userEvent.type(typesInput, '{Backspace}');
        expect(await dialog.findByText('Pick at least one work item type.')).toBeInTheDocument();
        expect(add).toBeDisabled();
        await userEvent.type(typesInput, 'Issue{Enter}');
        await userEvent.click(dialog.getByLabelText('Repos'));
        const listbox = within(await screen.findByRole('listbox'));
        await userEvent.click(listbox.getByRole('option', { name: 'api' }));
        await userEvent.click(listbox.getByRole('option', { name: 'web' }));
        await userEvent.keyboard('{Escape}');
        expect(await dialog.findByText('Pick at least one repo: an imported Task needs a repo to work on.')).toBeInTheDocument();
        expect(add).toBeDisabled();
    });

    it('projects that fail to load say so; a refused add shows the API error inside the dialog', async () => {
        mock({ sources: [] });
        server.use(http.get(`${BASE}/projects/p1/azdo-projects`, () => HttpResponse.json({ error: 'Azure DevOps is not connected' }, { status: 409 })));
        await userEvent.click(await screen.findByRole('button', { name: /Add Azure DevOps source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        expect(await dialog.findByText('Azure DevOps is not connected')).toBeInTheDocument();
        expect(dialog.getByRole('button', { name: 'Add source' })).toBeDisabled();
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        server.use(
            http.get(`${BASE}/projects/p1/azdo-projects`, () => HttpResponse.json([{ id: 'proj-1', name: 'Fabrikam' }])),
            http.post(`${BASE}/projects/p1/azdo-sources`, () => HttpResponse.json({ error: 'Bug has no state Closed' }, { status: 400 })),
        );
        await userEvent.click(screen.getByRole('button', { name: /Add Azure DevOps source/ }));
        const again = within(await screen.findByRole('dialog'));
        await waitFor(() => expect(again.getByLabelText('Done state')).toHaveTextContent('Closed'));
        await userEvent.click(again.getByRole('button', { name: 'Add source' }));
        expect(await again.findByText('Bug has no state Closed')).toBeInTheDocument();
    });

    it('Edit PATCHes area, types, done state, workflow and repos (never the project)', async () => {
        const calls = mock();
        fireEvent.click(await screen.findByRole('button', { name: 'Actions for source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Edit Azure DevOps source' }));
        expect(dialog.queryByLabelText('Azure project')).toBeNull();
        expect(dialog.getByLabelText('Area path')).toHaveTextContent('Fabrikam\\Web');
        expect(dialog.getByLabelText('Done state')).toHaveTextContent('Closed');
        await userEvent.click(dialog.getByLabelText('Workflow'));
        await userEvent.click(await screen.findByRole('option', { name: 'No workflow (leave Tasks as Draft)' }));
        await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(calls.patched).toEqual([
                { area_path: 'Fabrikam\\Web', work_item_types: ['Task', 'Bug'], done_state: 'Closed', workflow_id: null, repo_ids: ['r-api'], personal: false },
            ]),
        );
        expect(await screen.findByText('Source saved')).toBeInTheDocument();
    });

    it('Delete asks, deletes and toasts; a failed delete toasts its error', async () => {
        const calls = mock();
        fireEvent.click(await screen.findByRole('button', { name: 'Actions for source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        let dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText('Atlas stops importing work items that match it. Tasks it already created stay.')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(calls.deleted).toEqual(['7']));
        expect(await screen.findByText('Source deleted')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        server.use(http.delete(`${BASE}/projects/p1/azdo-sources/:id`, () => HttpResponse.json({ error: 'Locked' }, { status: 409 })));
        fireEvent.click(screen.getByRole('button', { name: 'Actions for source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        dialog = within(await screen.findByRole('dialog'));
        await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
        expect(await screen.findByText('Locked')).toBeInTheDocument();
    });
});

describe('ProjectAzdoCard — personal sources', () => {
    it('a member is told to connect Azure DevOps, tests their clause (owned by) and saves it with their workflow', async () => {
        const saved: unknown[] = [];
        server.use(
            http.post(`${BASE}/azdo/sources/7/my-query/test`, () =>
                HttpResponse.json({
                    wiql: 'x',
                    count: 2,
                    items: [
                        { id: 12, title: 'a', owned_by: null },
                        { id: 13, title: 'b', owned_by: 'Ann' },
                    ],
                }),
            ),
            http.put(`${BASE}/azdo/sources/7/my-query`, async ({ request }) => {
                const body = (await request.json()) as { wiql: string; workflow_id: string | null };
                saved.push(body);
                return HttpResponse.json({ source_id: 7, ...body, last_sync_at: null, last_sync_ok: null, last_sync_message: null, created_at: '2026-11-30T00:00:00.000Z' });
            }),
        );
        mock({ role: 'member', sources: [{ ...SOURCE, personal: true }] });
        expect(await screen.findByText(/to\s+sync your own query/)).toBeInTheDocument();
        await userEvent.click(await screen.findByRole('textbox', { name: 'My query' }));
        await userEvent.paste('[System.AssignedTo] = @Me');
        await userEvent.click(screen.getByRole('button', { name: 'Test' }));
        expect(await screen.findByText(/matches: AB#12, AB#13 \(owned by Ann\)/)).toBeInTheDocument();
        await userEvent.click(screen.getByLabelText('My workflow'));
        const listbox = within(await screen.findByRole('listbox'));
        expect(listbox.getByText('Team workflow (Delivery)')).toBeInTheDocument();
        await userEvent.click(listbox.getByText('Delivery'));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(saved).toEqual([{ wiql: '[System.AssignedTo] = @Me', workflow_id: 'wf-1' }]));
    });

    it('a member with no personal source sees no card', async () => {
        mock({ role: 'member', sources: [SOURCE] });
        await waitFor(() => expect(screen.queryByTestId('project-azdo-card')).toBeNull());
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByTestId('project-azdo-card')).toBeNull();
    });

    it('an admin marks a new source personal', async () => {
        const calls = mock({ sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: /Add Azure DevOps source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        await waitFor(() => expect(dialog.getByLabelText('Done state')).toHaveTextContent('Closed'));
        await userEvent.click(dialog.getByLabelText(/Personal: each member adds their own query/));
        await userEvent.click(dialog.getByRole('button', { name: 'Add source' }));
        await waitFor(() => expect(calls.created).toEqual([expect.objectContaining({ personal: true })]));
    });
});
