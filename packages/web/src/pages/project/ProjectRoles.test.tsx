// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ITask, ProjectRole } from '@atlas/shared';
import { makeProject, makeProjectRepo, makeTask, makeUser } from '../../test-utils/factories.js';
import { makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { ProjectReposCard } from './ProjectReposCard.js';
import { ProjectRowMenu } from '../projects/ProjectRowMenu.js';
import { WorkflowQueueCard } from '../queue/WorkflowQueueCard.js';
import { UnassignedTasks } from '../queue/UnassignedTasks.js';

// Project settings are admins'; members work Tasks; viewers
// read. Controls a role lacks are hidden.

const BASE = 'http://localhost:3000/api';
const SLOW = { timeout: 10_000 };

function as(role: ProjectRole) {
    server.use(
        http.get(`${BASE}/auth/me`, () =>
            HttpResponse.json(makeUser({ id: 'u-me', org_role: 'member' }))
        ),
        http.get(`${BASE}/projects/p1/members`, () =>
            HttpResponse.json([
                {
                    project_id: 'p1',
                    user_id: 'u-me',
                    role,
                    display_name: 'Me',
                    email: 'me@x.io',
                    accent_color: '#000',
                    status: 'active',
                },
            ])
        ),
        http.get(`${BASE}/projects/p1/repos`, () =>
            HttpResponse.json([makeProjectRepo({ name: 'api' })])
        )
    );
}

describe('project controls by role', () => {
    it('repos: a viewer gets no actions, a member only Open folder, neither Add repo', async () => {
        as('viewer');
        const { unmount } = renderWithProviders(
            <ProjectReposCard project={makeProject({ id: 'p1' })} displayId="P" />
        );
        expect(await screen.findByText('api')).toBeInTheDocument();
        await waitFor(
            () => expect(screen.queryByRole('button', { name: 'Actions for api' })).toBeNull(),
            SLOW
        );
        expect(screen.queryByRole('button', { name: 'Add repo' })).toBeNull();
        unmount();

        as('member');
        renderWithProviders(<ProjectReposCard project={makeProject({ id: 'p1' })} displayId="P" />);
        await userEvent.click(await screen.findByRole('button', { name: 'Actions for api' }, SLOW));
        expect(await screen.findByRole('menuitem', { name: /Open folder/ })).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: /Remove/ })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: /Edit/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add repo' })).toBeNull();
    });

    it('projects list: only a project admin gets the delete menu', async () => {
        as('member');
        renderWithProviders(<ProjectRowMenu projectId="p1" onDelete={vi.fn()} />);
        await waitFor(
            () => expect(screen.queryByRole('button', { name: 'Project actions' })).toBeNull(),
            SLOW
        );
    });

    it('queue: a member starts only their own Task, a viewer neither starts, pauses nor queues', async () => {
        as('member');
        const mine = makeTask({
            id: 'T-mine',
            project_id: 'p1',
            status: 'ready',
            owner_user_id: 'u-me',
        });
        const theirs = makeTask({
            id: 'T-theirs',
            project_id: 'p1',
            status: 'ready',
            owner_user_id: 'u-other',
        });
        const may = (t: ITask) => t.owner_user_id === 'u-me';
        const { unmount } = renderWithProviders(
            <WorkflowQueueCard
                entry={{
                    workflow: makeWorkflow({ id: 'wf', project_id: 'p1', max_parallel_runs: 2 }),
                    running: [],
                    waiting: [],
                    queued: [mine, theirs],
                }}
                projectName="P"
                agentsById={new Map()}
                onStart={vi.fn()}
                mayStart={may}
                starting={false}
                waitReasons={{}}
            />
        );
        expect(screen.getAllByRole('button', { name: 'Start now' })).toHaveLength(1);
        expect(screen.queryByRole('checkbox', { name: /active/ })).toBeNull();
        unmount();

        renderWithProviders(
            <UnassignedTasks
                tasks={[theirs]}
                workflows={[makeWorkflow({ id: 'wf', project_id: 'p1', input_kind: 'item' })]}
                projectName={() => 'P'}
                onPick={vi.fn()}
                mayPick={() => false}
            />
        );
        expect(screen.getByText(/T-theirs/)).toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: 'Workflow for T-theirs' })).toBeNull();
    });
});
