// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IAsanaConnection, IAsanaSource } from '@atlas/shared';
import { makeProject, makeProjectRepo, makeUser } from '../../test-utils/factories.js';
import { makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { ProjectAsanaCard } from './ProjectAsanaCard.js';

const BASE = 'http://localhost:3000/api';
const PROJECT = makeProject({ id: 'p1', name: 'Acme' });
const ME = makeUser({ id: 'u-me' });

const CONNECTED: IAsanaConnection = { configured: true, workspace_name: 'Acme Inc', key_owner_name: 'Bot Owner' };
const NOT_CONNECTED: IAsanaConnection = { configured: false, workspace_name: null, key_owner_name: null };

const SOURCE: IAsanaSource = {
    id: 7,
    project_id: 'p1',
    asana_project_gid: 'proj-1',
    asana_project_name: 'Roadmap',
    section_gid: 'sec-1',
    section_name: 'Ready',
    tags: ['atlas'],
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
    tokens: unknown[];
    cleared: number;
    created: unknown[];
    patched: unknown[];
    deleted: string[];
    synced: number;
    sectionsOf: string[];
}

function mock({
    role = 'org-admin',
    conn = CONNECTED,
    sources = [SOURCE],
}: { role?: Role; conn?: IAsanaConnection; sources?: IAsanaSource[] | 'error' } = {}) {
    const calls: Calls = { tokens: [], cleared: 0, created: [], patched: [], deleted: [], synced: 0, sectionsOf: [] };
    let connection = conn;
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json({ ...ME, org_role: role === 'org-admin' ? 'admin' : 'member' })),
        http.get(`${BASE}/projects/p1/members`, () =>
            HttpResponse.json([{ user_id: 'u-me', role: role === 'member' ? 'member' : 'admin' }]),
        ),
        http.get(`${BASE}/asana/connection`, () => HttpResponse.json(connection)),
        http.get(`${BASE}/me/connections`, () => HttpResponse.json([])),
        http.get(`${BASE}/asana/sources/:id/my-query`, () => HttpResponse.json({ error: 'No query yet' }, { status: 404 })),
        http.get(`${BASE}/asana/sources/:id/sections`, () => HttpResponse.json([{ gid: 'sec-1', name: 'Ready' }, { gid: 'sec-2', name: 'Doing' }])),
        http.put(`${BASE}/asana/connection`, async ({ request }) => {
            calls.tokens.push(await request.json());
            connection = CONNECTED;
            return HttpResponse.json(connection);
        }),
        http.delete(`${BASE}/asana/connection`, () => {
            calls.cleared++;
            connection = NOT_CONNECTED;
            return new HttpResponse(null, { status: 204 });
        }),
        http.get(`${BASE}/projects/p1/asana-sources`, () =>
            sources === 'error' ? HttpResponse.json({ error: 'Boom' }, { status: 500 }) : HttpResponse.json(sources),
        ),
        http.get(`${BASE}/projects/p1/asana-projects`, () =>
            HttpResponse.json([
                { gid: 'proj-1', name: 'Roadmap' },
                { gid: 'proj-2', name: 'Support' },
            ]),
        ),
        http.get(`${BASE}/projects/p1/asana-projects/:gid/sections`, ({ params }) => {
            calls.sectionsOf.push(String(params['gid']));
            return HttpResponse.json([{ gid: `${String(params['gid'])}-ready`, name: 'Ready' }]);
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
        http.post(`${BASE}/projects/p1/asana-sources`, async ({ request }) => {
            calls.created.push(await request.json());
            return HttpResponse.json(SOURCE, { status: 201 });
        }),
        http.patch(`${BASE}/projects/p1/asana-sources/:id`, async ({ request }) => {
            calls.patched.push(await request.json());
            return HttpResponse.json(SOURCE);
        }),
        http.delete(`${BASE}/projects/p1/asana-sources/:id`, ({ params }) => {
            calls.deleted.push(String(params['id']));
            return new HttpResponse(null, { status: 204 });
        }),
        http.post(`${BASE}/projects/p1/asana-sync`, () => {
            calls.synced++;
            return HttpResponse.json({ imported: 2, queued: 1, needs_workflow: 1, updated: 3, comments_posted: 4 });
        }),
    );
    renderWithProviders(
        <>
            <SspartToaster />
            <ProjectAsanaCard project={PROJECT} />
        </>,
    );
    return calls;
}

describe('ProjectAsanaCard', () => {
    it('an org admin sees Connect when Asana is not connected', async () => {
        mock({ conn: NOT_CONNECTED, sources: [] });
        expect(await screen.findByText('Not connected')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
        expect(screen.queryByText('An org admin has to connect Asana first.')).toBeNull();
        expect(screen.queryByRole('button', { name: /Add Asana source/ })).toBeNull();
        expect(await screen.findByText('No Asana sources yet.')).toBeInTheDocument();
    });

    it('a project admin who is not an org admin is told to ask an org admin, with no Connect or Add', async () => {
        mock({ role: 'project-admin', conn: NOT_CONNECTED, sources: [] });
        expect(await screen.findByText('An org admin has to connect Asana first.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add Asana source/ })).toBeNull();
    });

    it('Connect PUTs the trimmed token from a password field (no workspace when empty) and toasts', async () => {
        const calls = mock({ conn: NOT_CONNECTED, sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Connect Asana' }));
        const token = dialog.getByLabelText('Personal access token');
        expect(token).toHaveAttribute('type', 'password');
        const connect = dialog.getByRole('button', { name: 'Connect' });
        expect(connect).toBeDisabled();
        await userEvent.type(token, ' tok_123 ');
        await userEvent.click(connect);
        await waitFor(() => expect(calls.tokens).toEqual([{ token: 'tok_123' }]));
        expect(await screen.findByText('Asana connected')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(await screen.findByText('Connected to Acme Inc as Bot Owner')).toBeInTheDocument();
    });

    it('Connect sends a workspace ID when one is given; a refused token shows the error in the dialog', async () => {
        const calls = mock({ conn: NOT_CONNECTED, sources: [] });
        server.use(http.put(`${BASE}/asana/connection`, async ({ request }) => {
            calls.tokens.push(await request.json());
            return HttpResponse.json({ error: 'Asana refused this token' }, { status: 400 });
        }));
        await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
        const dialog = within(await screen.findByRole('dialog'));
        await userEvent.type(dialog.getByLabelText('Personal access token'), 'bad');
        await userEvent.type(dialog.getByLabelText('Workspace ID (optional)'), ' 1200 ');
        await userEvent.click(dialog.getByRole('button', { name: 'Connect' }));
        expect(await dialog.findByText('Asana refused this token')).toBeInTheDocument();
        expect(calls.tokens).toEqual([{ token: 'bad', workspace_gid: '1200' }]);
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('the connected line names workspace and owner; Replace token and Disconnect are for org admins', async () => {
        const calls = mock();
        expect(await screen.findByText('Connected to Acme Inc as Bot Owner')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Replace token' })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText(/Every project's Asana sources stop syncing/)).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Disconnect' }));
        await waitFor(() => expect(calls.cleared).toBe(1));
        expect(await screen.findByText('Not connected')).toBeInTheDocument();
    });

    it('a failed Disconnect toasts its error', async () => {
        mock({ conn: { configured: true, workspace_name: null, key_owner_name: null } });
        expect(await screen.findByText('Connected')).toBeInTheDocument();
        server.use(http.delete(`${BASE}/asana/connection`, () => HttpResponse.json({ error: 'Nope' }, { status: 500 })));
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));
        expect(await screen.findByText('Nope')).toBeInTheDocument();
    });

    it('a project admin sees the connection but no Replace token or Disconnect (hidden, not greyed)', async () => {
        mock({ role: 'project-admin' });
        expect(await screen.findByText('Connected to Acme Inc as Bot Owner')).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: /Add Asana source/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Replace token' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    });

    it('lists a source with its project › section, tags, repos, workflow and owner', async () => {
        mock({ sources: [SOURCE, { ...SOURCE, id: 8, section_gid: null, section_name: null, workflow_id: null, owner_name: null, tags: [] }] });
        const row = within(await screen.findByTestId('asana-source-7'));
        expect(row.getByText('Roadmap › Ready')).toBeInTheDocument();
        expect(row.getByText('atlas')).toBeInTheDocument();
        expect(row.getByText('api')).toBeInTheDocument();
        expect(row.getByText('Delivery · Syncs as Alice')).toBeInTheDocument();
        const other = within(screen.getByTestId('asana-source-8'));
        expect(other.getByText('Roadmap')).toBeInTheDocument();
        expect(other.getByText('No workflow: Tasks stay Draft · Syncs as nobody')).toBeInTheDocument();
    });

    it('a member sees only personal sources, with no Add, Sync now or row menu', async () => {
        mock({ role: 'member', sources: [{ ...SOURCE, personal: true }, { ...SOURCE, id: 8, asana_project_name: 'Team only', section_name: null }] });
        expect(await screen.findByTestId('asana-source-7')).toBeInTheDocument();
        expect(screen.getByText('Delivery · Personal: each member adds their own query')).toBeInTheDocument();
        expect(screen.queryByText('Team only')).toBeNull();
        await waitFor(() => expect(screen.queryByRole('button', { name: /Add Asana source/ })).toBeNull());
        expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Actions for Asana source 7' })).toBeNull();
    });

    it('a failed last sync shows its message; Sync now toasts the summary; a failed sync toasts its error', async () => {
        const calls = mock({ sources: [{ ...SOURCE, last_sync_ok: false, last_sync_message: 'Asana refused the token' }] });
        expect(await screen.findByText('Asana refused the token')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: /Sync now/ }));
        expect(await screen.findByText('Imported 2 (1 queued, 1 need a workflow), refreshed 3, 4 comment(s) out.')).toBeInTheDocument();
        expect(calls.synced).toBe(1);
        server.use(http.post(`${BASE}/projects/p1/asana-sync`, () => HttpResponse.json({ error: 'Rate limited' }, { status: 429 })));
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

    it('Add source posts the Asana project, section, tags, every repo pre-filled and the workflow; tags are optional', async () => {
        const calls = mock({ sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: /Add Asana source/ }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Add Asana source' }));
        const add = dialog.getByRole('button', { name: 'Add source' });
        await waitFor(() => expect(dialog.getByLabelText('Asana project')).toHaveTextContent('Roadmap'));
        expect(dialog.getByLabelText('Repos')).toHaveTextContent(/api.*web/);
        expect(add).toBeEnabled();

        await userEvent.click(dialog.getByLabelText('Asana project'));
        await userEvent.click(await screen.findByRole('option', { name: 'Support' }));
        await waitFor(() => expect(calls.sectionsOf).toContain('proj-2'));
        await userEvent.click(dialog.getByLabelText('Section'));
        await userEvent.click(await screen.findByRole('option', { name: 'Ready' }));
        await userEvent.type(dialog.getByLabelText('Tags'), 'atlas{Enter}');
        await userEvent.click(dialog.getByLabelText('Workflow'));
        const listbox = within(await screen.findByRole('listbox'));
        expect(listbox.queryByText('Build sub-task')).toBeNull();
        expect(listbox.queryByText('Other project')).toBeNull();
        await userEvent.click(listbox.getByText('Delivery'));

        await userEvent.click(add);
        await waitFor(() =>
            expect(calls.created).toEqual([
                { asana_project_gid: 'proj-2', section_gid: 'proj-2-ready', tags: ['atlas'], workflow_id: 'wf-1', repo_ids: ['r-api', 'r-web'], personal: false },
            ]),
        );
        expect(await screen.findByText('Source added')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('an empty Repos field blocks Add; an over-long tag is named; a refused add shows in the dialog', async () => {
        mock({ sources: [] });
        server.use(http.post(`${BASE}/projects/p1/asana-sources`, () => HttpResponse.json({ error: 'Roadmap has no section x' }, { status: 400 })));
        await userEvent.click(await screen.findByRole('button', { name: /Add Asana source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        await waitFor(() => expect(dialog.getByLabelText('Asana project')).toHaveTextContent('Roadmap'));
        await userEvent.click(dialog.getByRole('button', { name: 'Add source' }));
        expect(await dialog.findByText('Roadmap has no section x')).toBeInTheDocument();

        await waitFor(() => expect(dialog.getByLabelText('Repos')).toHaveTextContent(/api.*web/));
        await userEvent.click(dialog.getByLabelText('Repos'));
        const listbox = within(await screen.findByRole('listbox'));
        await userEvent.click(listbox.getByRole('option', { name: 'api' }));
        await userEvent.click(listbox.getByRole('option', { name: 'web' }));
        await userEvent.keyboard('{Escape}');
        expect(await dialog.findByText('Pick at least one repo: an imported Task needs a repo to work on.')).toBeInTheDocument();
        expect(dialog.getByRole('button', { name: 'Add source' })).toBeDisabled();

        const long = 'x'.repeat(51);
        await userEvent.type(dialog.getByLabelText('Tags'), `${long}{Enter}`);
        expect(dialog.getByText(`A tag can be at most 50 characters: ${long}`)).toBeInTheDocument();
    });

    it('projects that fail to load say so under the field and block Add', async () => {
        mock({ sources: [] });
        server.use(http.get(`${BASE}/projects/p1/asana-projects`, () => HttpResponse.json({ error: 'Asana is not connected' }, { status: 409 })));
        await userEvent.click(await screen.findByRole('button', { name: /Add Asana source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        expect(await dialog.findByText('Asana is not connected')).toBeInTheDocument();
        expect(dialog.getByRole('button', { name: 'Add source' })).toBeDisabled();
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('Edit PATCHes tags, workflow and repos (never the project or section)', async () => {
        const calls = mock();
        fireEvent.click(await screen.findByRole('button', { name: 'Actions for Asana source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Edit Asana source' }));
        expect(dialog.queryByLabelText('Asana project')).toBeNull();
        expect(dialog.queryByLabelText('Section')).toBeNull();
        await userEvent.click(dialog.getByLabelText('Workflow'));
        await userEvent.click(await screen.findByRole('option', { name: 'No workflow (leave Tasks as Draft)' }));
        await userEvent.type(dialog.getByLabelText('Tags'), 'eng{Enter}');
        await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(calls.patched).toEqual([{ tags: ['atlas', 'eng'], workflow_id: null, repo_ids: ['r-api'], personal: false }]));
        expect(await screen.findByText('Source saved')).toBeInTheDocument();
    });

    it('Delete asks, deletes and toasts; a failed delete toasts its error', async () => {
        const calls = mock();
        fireEvent.click(await screen.findByRole('button', { name: 'Actions for Asana source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        let dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText('Atlas stops importing tasks that match it. Tasks it already created stay.')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(calls.deleted).toEqual(['7']));
        expect(await screen.findByText('Source deleted')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        server.use(http.delete(`${BASE}/projects/p1/asana-sources/:id`, () => HttpResponse.json({ error: 'Locked' }, { status: 409 })));
        fireEvent.click(screen.getByRole('button', { name: 'Actions for Asana source 7' }));
        await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        dialog = within(await screen.findByRole('dialog'));
        await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
        expect(await screen.findByText('Locked')).toBeInTheDocument();
    });
});

describe('ProjectAsanaCard — personal sources', () => {
    it('a member is told to connect Asana, builds a filter with plain controls (no JSON), tests it (owned by) and saves it with their workflow', async () => {
        const saved: unknown[] = [];
        const tested: unknown[] = [];
        server.use(
            http.post(`${BASE}/asana/sources/7/my-query/test`, async ({ request }) => {
                tested.push(await request.json());
                return HttpResponse.json({
                    count: 2,
                    tasks: [
                        { gid: '1', name: 'Fix login', owned_by: null },
                        { gid: '2', name: 'Ship docs', owned_by: 'Ann' },
                    ],
                });
            }),
            http.put(`${BASE}/asana/sources/7/my-query`, async ({ request }) => {
                const body = (await request.json()) as { filter: string; workflow_id: string | null };
                saved.push(body);
                return HttpResponse.json({ source_id: 7, ...body, last_sync_at: null, last_sync_ok: null, last_sync_message: null, created_at: '2026-11-30T00:00:00.000Z' });
            }),
        );
        mock({ role: 'member', sources: [{ ...SOURCE, personal: true }] });
        expect(await screen.findByText(/to\s+sync\s+your own query/)).toBeInTheDocument();
        const form = within(await screen.findByTestId('asana-my-query-7'));
        // No query box to type JSON into; "Assigned to me" starts on.
        expect(form.queryByRole('textbox', { name: 'My query' })).toBeNull();
        expect(form.getByRole('checkbox', { name: 'Assigned to me' })).toBeChecked();
        await userEvent.click(form.getByRole('combobox', { name: 'Tags' }));
        await userEvent.paste('urgent');
        await userEvent.keyboard('{Enter}');
        await userEvent.click(form.getByLabelText('Section'));
        await userEvent.click(within(await screen.findByRole('listbox')).getByText('Doing'));
        await userEvent.click(form.getByRole('button', { name: 'Test' }));
        expect(await form.findByText(/matches: Fix login, Ship docs \(owned by Ann\)/)).toBeInTheDocument();
        expect(tested).toEqual([{ filter: '{"assignee":"me","tags":["urgent"],"section":"sec-2"}' }]);
        await userEvent.click(form.getByLabelText('My workflow'));
        const listbox = within(await screen.findByRole('listbox'));
        expect(listbox.getByText('Team workflow (Delivery)')).toBeInTheDocument();
        await userEvent.click(listbox.getByText('Delivery'));
        await userEvent.click(form.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(saved).toEqual([{ filter: '{"assignee":"me","tags":["urgent"],"section":"sec-2"}', workflow_id: 'wf-1' }]));
    });

    it('with no condition the form says to pick one', async () => {
        mock({ role: 'member', sources: [{ ...SOURCE, personal: true }] });
        const form = within(await screen.findByTestId('asana-my-query-7'));
        await userEvent.click(form.getByRole('checkbox', { name: 'Assigned to me' }));
        expect(form.getByText('Pick at least one: assigned to me, a tag or a section.')).toBeInTheDocument();
    });

    it('a member with no personal source sees no card', async () => {
        mock({ role: 'member', sources: [SOURCE] });
        await waitFor(() => expect(screen.queryByTestId('project-asana-card')).toBeNull());
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByTestId('project-asana-card')).toBeNull();
    });

    it('an admin marks a new source personal', async () => {
        const calls = mock({ sources: [] });
        await userEvent.click(await screen.findByRole('button', { name: /Add Asana source/ }));
        const dialog = within(await screen.findByRole('dialog'));
        await waitFor(() => expect(dialog.getByLabelText('Asana project')).toHaveTextContent('Roadmap'));
        await userEvent.click(dialog.getByLabelText(/Personal: each member adds their own query/));
        await userEvent.click(dialog.getByRole('button', { name: 'Add source' }));
        await waitFor(() => expect(calls.created).toEqual([expect.objectContaining({ personal: true })]));
    });
});
