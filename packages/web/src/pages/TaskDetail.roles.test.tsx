// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IProjectMember, ProjectRole } from '@atlas/shared';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import {
    makeComment,
    makeProject,
    makeSubTask,
    makeTask,
    makeUser,
} from '../test-utils/factories.js';
import { TaskDetail } from './TaskDetail.js';
import { SubTaskDetail } from './SubTaskDetail.js';

// Viewers read everything and see no write control; project
// admins (and org admins) reassign the Task owner.

const BASE = 'http://localhost:3000/api';
const SLOW = { timeout: 10_000 };

const me = makeUser({ id: 'u-me', display_name: 'Mia Me', org_role: 'member' });
const boss = makeUser({ id: 'u-boss', display_name: 'Bo Boss', org_role: 'member' });
const project = makeProject({ id: 'p1', name: 'Proj' });

const memberRow = (u: typeof me, role: ProjectRole): IProjectMember => ({
    project_id: 'p1',
    team_id: null,
    user_id: u.id,
    role,
    display_name: u.display_name,
    email: u.email,
    accent_color: u.accent_color,
    status: 'active',
});

function stub(role: ProjectRole, orgRole: 'admin' | 'member' = 'member') {
    const comment = makeComment({
        id: 7,
        issue_id: 'T1',
        body: 'a note',
        author_user_id: 'u-boss',
    });
    // First match wins inside one server.use: the overrides go before the defaults.
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json({ ...me, org_role: orgRole })),
        http.get(`${BASE}/users`, () => HttpResponse.json([me, boss])),
        http.get(`${BASE}/projects/p1/members`, () =>
            HttpResponse.json([memberRow(me, role), memberRow(boss, 'admin')])
        ),
        http.get(`${BASE}/tasks/T1/full`, () =>
            HttpResponse.json({
                task: makeTask({
                    id: 'T1',
                    project_id: 'p1',
                    description: 'Body',
                    owner_user_id: 'u-boss',
                    labels: ['ui'],
                }),
                project,
                sub_tasks: [],
                related_links: [],
                external_links: [],
                activity: [{ kind: 'comment', at: comment.created_at, data: comment }],
                agents: [],
            })
        ),
        http.get(`${BASE}/sub-tasks/S1/full`, () =>
            HttpResponse.json({
                sub_task: makeSubTask({ id: 'S1', task_id: 'T1', description: 'Sub body' }),
                task: makeTask({ id: 'T1', project_id: 'p1' }),
                project,
                related_links: [],
                external_links: [],
                activity: [],
                agents: [],
            })
        ),
        http.get(`${BASE}/run`, () => HttpResponse.json([])),
        http.get(`${BASE}/labels`, () => HttpResponse.json({ labels: [] })),
        http.get(`${BASE}/issues/:type/:id/links`, () => HttpResponse.json([])),
        http.get(`${BASE}/issues/:type/:id/external-links`, () => HttpResponse.json([])),
        http.get(`${BASE}/issues/:type/:id/activity`, () => HttpResponse.json([])),
        ...defaultHandlers
    );
}

function render(path: string) {
    return renderWithProviders(
        <Routes>
            <Route path="/tasks/:id" element={<TaskDetail />} />
            <Route path="/sub-tasks/:id" element={<SubTaskDetail />} />
        </Routes>,
        { initialEntries: [path] }
    );
}

describe('Task detail by project role', () => {
    it('a viewer reads the Task with no write control', async () => {
        stub('viewer');
        render('/tasks/T1');
        expect(await screen.findByText('Body')).toBeInTheDocument();
        expect(await screen.findByText('a note')).toBeInTheDocument();
        await waitFor(
            () => expect(screen.queryByPlaceholderText('Comment on this item…')).toBeNull(),
            SLOW
        );
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit title' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit comment' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Link an item/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add PR link/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Status/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Task owner/ })).toBeNull();
        expect(screen.getByText('Task owner')).toBeInTheDocument();
        expect(screen.getByText('ui')).toBeInTheDocument();
    });

    it('a member writes but neither reassigns the owner nor edits others’ comments', async () => {
        stub('member');
        render('/tasks/T1');
        expect(await screen.findByText('a note')).toBeInTheDocument();
        // The role arrives after the first paint (me, then the members list).
        await waitFor(
            () => expect(screen.queryByRole('button', { name: 'Edit comment' })).toBeNull(),
            SLOW
        );
        expect(screen.getByPlaceholderText('Comment on this item…')).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'Edit' }).length).toBeGreaterThan(0);
        expect(screen.getByRole('button', { name: /^Status/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Task owner/ })).toBeNull();
    });

    it('a project admin reassigns the Task owner from the people picker', async () => {
        let sent: unknown = null;
        stub('admin');
        server.use(
            http.patch(`${BASE}/tasks/T1`, async ({ request }) => {
                sent = await request.json();
                return HttpResponse.json(
                    makeTask({ id: 'T1', project_id: 'p1', owner_user_id: 'u-me' })
                );
            })
        );
        render('/tasks/T1');
        await userEvent.click(await screen.findByRole('button', { name: /^Task owner.*Bo Boss/ }));
        await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Mia Me' }));
        await waitFor(() => expect(sent).toEqual({ owner_user_id: 'u-me' }));
        expect(screen.getByRole('button', { name: 'Edit comment' })).toBeInTheDocument();
    });

    it('a viewer reads a sub-task with no write control', async () => {
        stub('viewer');
        render('/sub-tasks/S1');
        expect(await screen.findByText('Sub body')).toBeInTheDocument();
        await waitFor(
            () => expect(screen.queryByPlaceholderText('Comment on this item…')).toBeNull(),
            SLOW
        );
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add related item' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Status/ })).toBeNull();
    });
});
