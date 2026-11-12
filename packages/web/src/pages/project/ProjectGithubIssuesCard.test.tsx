import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IGithubIssueSource } from '@atlas/shared';
import { makeProject, makeProjectRepo } from '../../test-utils/factories.js';
import { makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { Toast } from '../../components/Toast.js';
import { ProjectGithubIssuesCard } from './ProjectGithubIssuesCard.js';

let canAdmin = true;
vi.mock('../../hooks/useTeam.js', () => ({
    useProjectRole: () => ({ canAdmin }),
}));

const BASE = 'http://localhost:3000/api';
const PROJECT = makeProject({ id: 'p1', name: 'Acme' });
const SOURCE: IGithubIssueSource = {
    id: 1,
    project_id: 'p1',
    repo_id: 'r-api',
    labels: ['atlas', 'bug'],
    workflow_id: 'wf-1',
    owner_user_id: 'u-1',
    owner_name: 'Pat',
    last_sync_at: null,
    last_sync_ok: null,
    last_sync_message: null,
};
let posted: unknown[] = [];

function mock(rows: IGithubIssueSource[], repos = true) {
    server.use(
        http.get(`${BASE}/projects/p1/github-issue-sources`, () => HttpResponse.json(rows)),
        http.get(`${BASE}/projects/p1/repos`, () =>
            HttpResponse.json([
                makeProjectRepo({ id: 'r-api', project_id: 'p1', name: 'api', credential_id: repos ? 'c1' : null }),
                makeProjectRepo({ id: 'r-bare', project_id: 'p1', name: 'bare', credential_id: null }),
            ])
        ),
        http.get(`${BASE}/workflows`, () =>
            HttpResponse.json([makeWorkflow({ id: 'wf-1', name: 'Delivery', project_id: 'p1' })])
        ),
        http.post(`${BASE}/projects/p1/github-issue-sources`, async ({ request }) => {
            posted.push(await request.json());
            return HttpResponse.json(SOURCE, { status: 201 });
        }),
        http.post(`${BASE}/projects/p1/github-issues-sync`, () =>
            HttpResponse.json({ imported: 2, queued: 1, needs_workflow: 1, updated: 3, comments_posted: 4 })
        )
    );
}

function renderCard() {
    renderWithProviders(
        <>
            <Toast />
            <ProjectGithubIssuesCard project={PROJECT} />
        </>
    );
}

beforeEach(() => {
    posted = [];
    canAdmin = true;
});

describe('ProjectGithubIssuesCard', () => {
    it('a) shows the empty copy, and hides Add source and Sync now from a project member', async () => {
        canAdmin = false;
        mock([]);
        renderCard();
        expect(await screen.findByText('No GitHub Issues sources yet.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Add source/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Sync now/ })).not.toBeInTheDocument();
    });

    it('b) lists a source with its labels, workflow and "Syncs as Pat"', async () => {
        mock([SOURCE]);
        renderCard();
        expect(await screen.findByText('api')).toBeInTheDocument();
        expect(screen.getByText('atlas')).toBeInTheDocument();
        expect(screen.getByText('bug')).toBeInTheDocument();
        expect(screen.getByText(/Delivery · Syncs as Pat/)).toBeInTheDocument();
    });

    it('c) Add source posts repo, labels and workflow; Add is disabled with no label', async () => {
        mock([]);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: 'Add source' }));
        await screen.findByLabelText(/Labels/);
        expect(screen.getAllByRole('button', { name: 'Add source' }).at(-1)).toBeDisabled();
        await userEvent.type(screen.getByLabelText(/Labels/), 'atlas{Enter}bug{Enter}');
        await userEvent.click(screen.getByLabelText(/Workflow/));
        await userEvent.click(await screen.findByRole('option', { name: 'Delivery' }));
        const btn = screen.getAllByRole('button', { name: 'Add source' }).at(-1)!;
        await waitFor(() => expect(btn).toBeEnabled());
        await userEvent.click(btn);
        await waitFor(() =>
            expect(posted).toEqual([{ repo_id: 'r-api', labels: ['atlas', 'bug'], workflow_id: 'wf-1' }])
        );
        expect(await screen.findByText('Source added')).toBeInTheDocument();
    });

    it('c2) a label over 50 characters disables Add and says which', async () => {
        mock([]);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: 'Add source' }));
        const long = 'x'.repeat(51);
        await userEvent.type(await screen.findByLabelText(/Labels/), `atlas{Enter}${long}{Enter}`);
        expect(await screen.findByText(`A label can be at most 50 characters: ${long}`)).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'Add source' }).at(-1)).toBeDisabled();
    });

    it('d) with no credentialed repo the dialog shows the Repos-tab sentence and no form', async () => {
        mock([], false);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: 'Add source' }));
        expect(
            await screen.findByText('Attach a GitHub credential to a repo on the Repos tab first.')
        ).toBeInTheDocument();
        expect(screen.queryByLabelText(/Labels/)).not.toBeInTheDocument();
    });

    it('e) a failed last sync shows its message', async () => {
        mock([{ ...SOURCE, last_sync_ok: false, last_sync_message: 'Bad credentials' }]);
        renderCard();
        expect(await screen.findByText('Bad credentials')).toBeInTheDocument();
    });

    it('f) Sync now toasts the summary sentence', async () => {
        mock([SOURCE]);
        renderCard();
        await userEvent.click(await screen.findByRole('button', { name: /Sync now/ }));
        expect(
            await screen.findByText('Imported 2 (1 queued, 1 need a workflow), refreshed 3, 4 comment(s) out.')
        ).toBeInTheDocument();
    });

    it('g) tracker="gitlab" lists GitLab sources with the GitLab copy', async () => {
        let gitlabPosted: unknown = null;
        server.use(
            http.get(`${BASE}/projects/p1/gitlab-issue-sources`, () => HttpResponse.json([])),
            http.get(`${BASE}/projects/p1/repos`, () =>
                HttpResponse.json([
                    makeProjectRepo({ id: 'r-gh', project_id: 'p1', name: 'ghrepo', credential_id: 'c1' }),
                    makeProjectRepo({ id: 'r-gl', project_id: 'p1', name: 'glrepo', credential_id: 'c2', provider: 'gitlab' }),
                ])
            ),
            http.get(`${BASE}/workflows`, () => HttpResponse.json([])),
            http.post(`${BASE}/projects/p1/gitlab-issue-sources`, async ({ request }) => {
                gitlabPosted = await request.json();
                return HttpResponse.json({ ...SOURCE, repo_id: 'r-gl' }, { status: 201 });
            })
        );
        renderWithProviders(<ProjectGithubIssuesCard project={PROJECT} tracker="gitlab" />);
        expect(await screen.findByText('GitLab Issues')).toBeInTheDocument();
        expect(await screen.findByText('No GitLab Issues sources yet.')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Add source' }));
        expect(await screen.findByText('Add GitLab Issues source')).toBeInTheDocument();
        expect(
            screen.getByText(
                'An issue must carry all of these. Only Reporters and above can label issues, so the label is the approval.'
            )
        ).toBeInTheDocument();
        // Only the GitLab repo can be a GitLab source.
        expect(screen.getByLabelText(/Repo/)).toHaveTextContent('glrepo');
        await userEvent.type(screen.getByLabelText(/Labels/), 'atlas{Enter}');
        await userEvent.click(screen.getAllByRole('button', { name: 'Add source' }).at(-1)!);
        await waitFor(() => expect(gitlabPosted).toEqual({ repo_id: 'r-gl', labels: ['atlas'], workflow_id: null }));
    });

    it('g2) tracker="gitlab" with no credentialed GitLab repo shows the GitLab Repos-tab sentence', async () => {
        mock([]);
        server.use(http.get(`${BASE}/projects/p1/gitlab-issue-sources`, () => HttpResponse.json([])));
        renderWithProviders(<ProjectGithubIssuesCard project={PROJECT} tracker="gitlab" />);
        await userEvent.click(await screen.findByRole('button', { name: 'Add source' }));
        expect(await screen.findByText('Attach a GitLab credential to a repo on the Repos tab first.')).toBeInTheDocument();
    });
});
