// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ILinearConnection, ILinearSource } from '@atlas/shared';
import { makeProject, makeProjectRepo, makeUser } from '../../test-utils/factories.js';
import { makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { ProjectLinearCard } from './ProjectLinearCard.js';

const BASE = 'http://localhost:3000/api';
const PROJECT = makeProject({ id: 'p1', name: 'Acme' });
const ME = makeUser({ id: 'u-me' });

const CONNECTED: ILinearConnection = { configured: true, workspace_name: 'Acme Inc', key_owner_name: 'Bot Owner' };
const NOT_CONNECTED: ILinearConnection = { configured: false, workspace_name: null, key_owner_name: null };

const SOURCE: ILinearSource = {
    id: 7,
    project_id: 'p1',
    team_id: 'team-eng',
    team_key: 'ENG',
    team_name: 'Engineering',
    labels: ['atlas'],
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
}

function mock({
    role = 'org-admin',
    conn = CONNECTED,
    sources = [SOURCE],
}: { role?: Role; conn?: ILinearConnection; sources?: ILinearSource[] | 'error' } = {}) {
    const calls: Calls = { keys: [], cleared: 0, created: [], patched: [], deleted: [], synced: 0 };
    let connection = conn;
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json({ ...ME, org_role: role === 'org-admin' ? 'admin' : 'member' })),
        http.get(`${BASE}/projects/p1/members`, () =>
            HttpResponse.json([{ user_id: 'u-me', role: role === 'member' ? 'member' : 'admin' }]),
        ),
        http.get(`${BASE}/linear/connection`, () => HttpResponse.json(connection)),
        http.get(`${BASE}/me/connections`, () => HttpResponse.json([])),
        http.get(`${BASE}/linear/sources/:id/my-query`, () => HttpResponse.json({ error: 'No filter yet' }, { status: 404 })),
        http.put(`${BASE}/linear/connection`, async ({ request }) => {
            calls.keys.push(await request.json());
            connection = CONNECTED;
            return HttpResponse.json(connection);
        }),
        http.delete(`${BASE}/linear/connection`, () => {
            calls.cleared++;
            connection = NOT_CONNECTED;
            return new HttpResponse(null, { status: 204 });
        }),
        http.get(`${BASE}/projects/p1/linear-sources`, () =>
            sources === 'error' ? HttpResponse.json({ error: 'Boom' }, { status: 500 }) : HttpResponse.json(sources),
        ),
        http.get(`${BASE}/projects/p1/linear-teams`, () =>
            HttpResponse.json([
                { id: 'team-eng', key: 'ENG', name: 'Engineering' },
                { id: 'team-ops', key: 'OPS', name: 'Operations' },
            ]),
        ),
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
        http.post(`${BASE}/projects/p1/linear-sources`, async ({ request }) => {
            calls.created.push(await request.json());
            return HttpResponse.json(SOURCE, { status: 201 });
        }),
        http.patch(`${BASE}/projects/p1/linear-sources/:id`, async ({ request }) => {
            calls.patched.push(await request.json());
            return HttpResponse.json(SOURCE);
        }),
        http.delete(`${BASE}/projects/p1/linear-sources/:id`, ({ params }) => {
            calls.deleted.push(String(params['id']));
            return new HttpResponse(null, { status: 204 });
        }),
        http.post(`${BASE}/projects/p1/linear-sync`, () => {
            calls.synced++;
            return HttpResponse.json({ imported: 2, queued: 1, needs_workflow: 1, updated: 3, comments_posted: 4 });
        }),
    );
    renderWithProviders(
        <>
            <SspartToaster />
            <ProjectLinearCard project={PROJECT} />
        </>,
    );
    return calls;
}

describe('ProjectLinearCard', () => {
    it('a) an org admin sees Connect when Linear is not connected', async () => {
        mock({ conn: NOT_CONNECTED, sources: [] });
        expect(await screen.findByText('Not connected')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
        expect(screen.queryByText('An org admin has to connect Linear first.')).toBeNull();
        expect(screen.queryByRole('button', { name: /Add Linear source/ })).toBeNull();
        expect(await screen.findByText('No Linear sources yet.')).toBeInTheDocument();
    });

    it('a) a project admin who is not an org admin is told to ask an org admin, with no Connect or Add', async () => {
        mock({ role: 'project-admin', conn: NOT_CONNECTED, sources: [] });
        expect(await screen.findByText('An org admin has to connect Linear first.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add Linear source/ })).toBeNull();
    });

    it('b) Connect PUTs the trimmed key from a password field and toasts', async () => {
        const calls = mock({ conn: NOT_CONNECTED, sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
        const dialog = within(await screen.findByRole('dialog'));
        const key = dialog.getByLabelText('API key');
        expect(key).toHaveAttribute('type', 'password');
        const connect = dialog.getByRole('button', { name: 'Connect' });
        expect(connect).toBeDisabled();
        await userEvent.type(key, ' lin_api_123 ');
        await userEvent.click(connect);
        await waitFor(() => expect(calls.keys).toEqual([{ api_key: 'lin_api_123' }]));
        expect(await screen.findByText('Linear connected')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(await screen.findByText('Connected to Acme Inc as Bot Owner')).toBeInTheDocument();
    });

    it('b) a refused key shows the error in the dialog; Cancel closes it', async () => {
        mock({ conn: NOT_CONNECTED, sources: [] });
        server.use(
            http.put(`${BASE}/linear/connection`, () => HttpResponse.json({ error: 'Linear refused this API key' }, { status: 400 })),
        );
        await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
        const dialog = within(await screen.findByRole('dialog'));
        await userEvent.type(dialog.getByLabelText('API key'), 'bad');
        await userEvent.click(dialog.getByRole('button', { name: 'Connect' }));
        expect(await dialog.findByText('Linear refused this API key')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('f) the connected line names workspace and owner; Replace key and Disconnect are for org admins', async () => {
        const calls = mock();
        expect(await screen.findByText('Connected to Acme Inc as Bot Owner')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Replace key' })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText(/Every project's Linear sources stop syncing/)).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Disconnect' }));
        await waitFor(() => expect(calls.cleared).toBe(1));
        expect(await screen.findByText('Not connected')).toBeInTheDocument();
    });

    it('f) a connection without names says only Connected; Disconnect can be cancelled or fail', async () => {
        const calls = mock({ conn: { configured: true, workspace_name: null, key_owner_name: null } });
        expect(await screen.findByText('Connected')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(calls.cleared).toBe(0);
        server.use(http.delete(`${BASE}/linear/connection`, () => HttpResponse.json({ error: 'Nope' }, { status: 500 })));
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));
        expect(await screen.findByText('Nope')).toBeInTheDocument();
    });

    it('f) a project admin sees the connection but no Replace key or Disconnect (hidden, not greyed)', async () => {
        mock({ role: 'project-admin' });
        expect(await screen.findByText('Connected to Acme Inc as Bot Owner')).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: /Add Linear source/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Replace key' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    });

    it('lists a source; M10: the team name is visible beside the key chip', async () => {
        mock();
        const row = within(await screen.findByTestId('linear-source-7'));
        expect(row.getByText('ENG')).toBeInTheDocument();
        expect(row.getByText('Engineering')).toBeVisible();
        expect(row.getByText('atlas')).toBeInTheDocument();
        expect(row.getByText('api')).toBeInTheDocument();
        expect(row.getByText('Delivery · Syncs as Alice')).toBeInTheDocument();
    });

    it('a source with no workflow and no owner says so; an unknown repo or workflow shows its id', async () => {
        mock({
            sources: [
                { ...SOURCE, id: 8, workflow_id: null, owner_name: null },
                { ...SOURCE, id: 9, workflow_id: 'wf-gone', repo_ids: ['r-gone'] },
            ],
        });
        expect(await screen.findByText('No workflow: Tasks stay Draft · Syncs as nobody')).toBeInTheDocument();
        const row = within(screen.getByTestId('linear-source-9'));
        expect(row.getByText('wf-gone · Syncs as Alice')).toBeInTheDocument();
        expect(row.getByText('r-gone')).toBeInTheDocument();
    });

    it('d) a member sees only personal sources, with no Add, Sync now or row menu', async () => {
        mock({ role: 'member', sources: [{ ...SOURCE, personal: true }, { ...SOURCE, id: 8, team_name: 'Team only' }] });
        expect(await screen.findByTestId('linear-source-7')).toBeInTheDocument();
        expect(screen.getByText('Delivery · Personal: each member adds their own filter')).toBeInTheDocument();
        expect(screen.queryByText('Team only')).toBeNull();
        await waitFor(() => expect(screen.queryByRole('button', { name: /Add Linear source/ })).toBeNull());
        expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Actions for source 7' })).toBeNull();
    });

    it('e) a failed last sync shows its message; Sync now toasts the summary', async () => {
        const calls = mock({ sources: [{ ...SOURCE, last_sync_ok: false, last_sync_message: 'Linear refused the key' }] });
        expect(await screen.findByText('Linear refused the key')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: /Sync now/ }));
        expect(
            await screen.findByText('Imported 2 (1 queued, 1 need a workflow), refreshed 3, 4 comment(s) out.'),
        ).toBeInTheDocument();
        expect(calls.synced).toBe(1);
    });

    it('e) Sync now is disabled with no sources', async () => {
        mock({ sources: [] });
        expect(await screen.findByRole('button', { name: /Sync now/ })).toBeDisabled();
    });

    it('e) a failed sync toasts its error', async () => {
        mock();
        server.use(http.post(`${BASE}/projects/p1/linear-sync`, () => HttpResponse.json({ error: 'Rate limited' }, { status: 429 })));
        await userEvent.click(await screen.findByRole('button', { name: /Sync now/ }));
        expect(await screen.findByText('Rate limited')).toBeInTheDocument();
    });

    it('Sync now reads Syncing… while the sync runs; Escape closes the Connect dialog', async () => {
        mock();
        server.use(http.post(`${BASE}/projects/p1/linear-sync`, () => new Promise<Response>(() => {})));
        await userEvent.click(await screen.findByRole('button', { name: /Sync now/ }));
        expect(await screen.findByRole('button', { name: /Syncing…/ })).toBeDisabled();

        await userEvent.click(screen.getByRole('button', { name: 'Replace key' }));
        await screen.findByRole('dialog', { name: 'Connect Linear' });
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('a sources load error is shown', async () => {
        mock({ sources: 'error' });
        expect(await screen.findByText('Boom')).toBeInTheDocument();
    });

    it('c) Add source posts team, labels, every repo pre-filled and the workflow; Add waits for a label', async () => {
        const calls = mock({ sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: /Add Linear source/ }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Add Linear source' }));
        const add = dialog.getByRole('button', { name: 'Add source' });
        await waitFor(() => expect(dialog.getByLabelText('Team')).toHaveTextContent('ENG · Engineering'));
        expect(dialog.getByLabelText('Repos')).toHaveTextContent(/api.*web/);
        expect(add).toBeDisabled();
        await userEvent.type(dialog.getByLabelText('Labels'), 'atlas{Enter}');
        expect(add).toBeEnabled();

        await userEvent.click(dialog.getByLabelText('Team'));
        await userEvent.click(await screen.findByRole('option', { name: 'OPS · Operations' }));
        await userEvent.click(dialog.getByLabelText('Workflow'));
        const listbox = within(await screen.findByRole('listbox'));
        expect(listbox.queryByText('Build sub-task')).toBeNull();
        expect(listbox.queryByText('Other project')).toBeNull();
        await userEvent.click(listbox.getByText('Delivery'));

        await userEvent.click(add);
        await waitFor(() =>
            expect(calls.created).toEqual([
                { team_id: 'team-ops', labels: ['atlas'], workflow_id: 'wf-1', repo_ids: ['r-api', 'r-web'], personal: false },
            ]),
        );
        expect(await screen.findByText('Source added')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('M10: an empty Repos field says why and blocks Add; an over-long label is named', async () => {
        mock({ sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: /Add Linear source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        await userEvent.type(dialog.getByLabelText('Labels'), 'atlas{Enter}');
        await waitFor(() => expect(dialog.getByLabelText('Repos')).toHaveTextContent(/api.*web/));
        await userEvent.click(dialog.getByLabelText('Repos'));
        const listbox = within(await screen.findByRole('listbox'));
        await userEvent.click(listbox.getByRole('option', { name: 'api' }));
        await userEvent.click(listbox.getByRole('option', { name: 'web' }));
        await userEvent.keyboard('{Escape}');
        expect(
            await dialog.findByText('Pick at least one repo: an imported Task needs a repo to work on.'),
        ).toBeInTheDocument();
        expect(dialog.getByRole('button', { name: 'Add source' })).toBeDisabled();

        const long = 'x'.repeat(51);
        await userEvent.type(dialog.getByLabelText('Labels'), `${long}{Enter}`);
        expect(dialog.getByText(`A label can be at most 50 characters: ${long}`)).toBeInTheDocument();
    });

    it('teams that fail to load say so under the Team field; a refused save shows in the dialog', async () => {
        mock({ sources: [] });
        server.use(
            http.get(`${BASE}/projects/p1/linear-teams`, () =>
                HttpResponse.json({ error: 'Linear is not connected' }, { status: 409 }),
            ),
        );
        await userEvent.click(await screen.findByRole('button', { name: /Add Linear source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        expect(await dialog.findByText('Linear is not connected')).toBeInTheDocument();
        await userEvent.type(dialog.getByLabelText('Labels'), 'atlas{Enter}');
        expect(dialog.getByRole('button', { name: 'Add source' })).toBeDisabled();
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('a refused add shows the API error inside the dialog', async () => {
        mock({ sources: [] });
        server.use(
            http.post(`${BASE}/projects/p1/linear-sources`, () =>
                HttpResponse.json({ error: 'A source for this team already exists' }, { status: 409 }),
            ),
        );
        await userEvent.click(await screen.findByRole('button', { name: /Add Linear source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        await waitFor(() => expect(dialog.getByLabelText('Team')).toHaveTextContent('ENG'));
        await userEvent.type(dialog.getByLabelText('Labels'), 'atlas{Enter}');
        await userEvent.click(dialog.getByRole('button', { name: 'Add source' }));
        expect(await dialog.findByText('A source for this team already exists')).toBeInTheDocument();
    });

    it('Edit PATCHes labels, workflow and repos (never the team)', async () => {
        const calls = mock();
        fireEvent.click(await screen.findByRole('button', { name: 'Actions for source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Edit Linear source' }));
        expect(dialog.queryByLabelText('Team')).toBeNull();
        expect(dialog.getByLabelText('Repos')).toHaveTextContent('api');
        await userEvent.click(dialog.getByLabelText('Workflow'));
        await userEvent.click(await screen.findByRole('option', { name: 'No workflow (leave Tasks as Draft)' }));
        await userEvent.type(dialog.getByLabelText('Labels'), 'eng{Enter}');
        await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(calls.patched).toEqual([{ labels: ['atlas', 'eng'], workflow_id: null, repo_ids: ['r-api'], personal: false }]),
        );
        expect(await screen.findByText('Source saved')).toBeInTheDocument();
    });

    it('Delete asks, deletes and toasts; a failed delete toasts its error', async () => {
        const calls = mock();
        fireEvent.click(await screen.findByRole('button', { name: 'Actions for source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        let dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText('Atlas stops importing issues that match it. Tasks it already created stay.')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(calls.deleted).toEqual(['7']));
        expect(await screen.findByText('Source deleted')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        server.use(http.delete(`${BASE}/projects/p1/linear-sources/:id`, () => HttpResponse.json({ error: 'Locked' }, { status: 409 })));
        fireEvent.click(screen.getByRole('button', { name: 'Actions for source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        dialog = within(await screen.findByRole('dialog'));
        await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
        expect(await screen.findByText('Locked')).toBeInTheDocument();
    });
});

describe('ProjectLinearCard — personal sources', () => {
    const ME_FILTER = '{"assignee":{"isMe":{"eq":true}}}';

    it('a member is told to connect Linear, fills Assigned to me, tests it (250+, owned by) and saves it with their workflow', async () => {
        const saved: unknown[] = [];
        server.use(
            http.post(`${BASE}/linear/sources/7/my-query/test`, () =>
                HttpResponse.json({
                    filter: 'x',
                    count: 250,
                    count_capped: true,
                    items: [
                        { id: 'a', identifier: 'ENG-12', title: 'a', owned_by: null },
                        { id: 'b', identifier: 'ENG-13', title: 'b', owned_by: 'Ann' },
                    ],
                }),
            ),
            http.put(`${BASE}/linear/sources/7/my-query`, async ({ request }) => {
                const body = (await request.json()) as { filter: string; workflow_id: string | null };
                saved.push(body);
                return HttpResponse.json({ source_id: 7, ...body, last_sync_at: null, last_sync_ok: null, last_sync_message: null, created_at: '2026-11-30T00:00:00.000Z' });
            }),
        );
        mock({ role: 'member', sources: [{ ...SOURCE, personal: true }] });
        expect(await screen.findByText(/to\s+sync your own filter/)).toBeInTheDocument();
        expect(await screen.findByRole('link', { name: 'IssueFilter' })).toHaveAttribute('href', 'https://linear.app/developers/filtering');
        await userEvent.click(await screen.findByRole('button', { name: 'Assigned to me' }));
        expect(screen.getByRole('textbox', { name: 'My query' })).toHaveValue(ME_FILTER);
        await userEvent.click(screen.getByRole('button', { name: 'Test' }));
        expect(await screen.findByText(/matches: ENG-12, ENG-13 \(owned by Ann\)/)).toBeInTheDocument();
        expect(screen.getByText('250+')).toBeInTheDocument();
        await userEvent.click(screen.getByLabelText('My workflow'));
        const listbox = within(await screen.findByRole('listbox'));
        expect(listbox.getByText('Team workflow (Delivery)')).toBeInTheDocument();
        await userEvent.click(listbox.getByText('Delivery'));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(saved).toEqual([{ filter: ME_FILTER, workflow_id: 'wf-1' }]));
    });

    it('a member with no personal source sees no card', async () => {
        mock({ role: 'member', sources: [SOURCE] });
        await waitFor(() => expect(screen.queryByTestId('project-linear-card')).toBeNull());
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByTestId('project-linear-card')).toBeNull();
    });

    it('an admin marks a new source personal', async () => {
        const calls = mock({ sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: /Add Linear source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        const labels = dialog.getByLabelText('Labels');
        await userEvent.type(labels, 'atlas{Enter}');
        await userEvent.click(dialog.getByLabelText(/Personal: each member adds their own filter/));
        await userEvent.click(dialog.getByRole('button', { name: 'Add source' }));
        await waitFor(() => expect(calls.created).toEqual([expect.objectContaining({ personal: true })]));
    });
});
