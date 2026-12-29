// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IProjectMember } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { TaskOwnerRow } from './TaskOwnerRow.js';

const BASE = 'http://localhost:3000/api';

const admin = makeUser({ id: 'u-admin', display_name: 'Ada Admin', org_role: 'admin' });
const ann = makeUser({ id: 'u-ann', display_name: 'Ann Member', org_role: 'member' });
const val = makeUser({ id: 'u-val', display_name: 'Val Viewer', org_role: 'member' });
const out = makeUser({ id: 'u-out', display_name: 'Otto Outsider', org_role: 'member' });

const member = (u: typeof ann, role: IProjectMember['role']): IProjectMember => ({
    project_id: 'p1',
    team_id: null,
    user_id: u.id,
    role,
    display_name: u.display_name,
    email: u.email,
    accent_color: u.accent_color,
    status: 'active',
});

function setup() {
    server.use(
        http.get(`${BASE}/users`, () => HttpResponse.json([admin, ann, val, out])),
        http.get(`${BASE}/projects/p1/members`, () =>
            HttpResponse.json([member(ann, 'member'), member(val, 'viewer')])
        )
    );
}

describe('TaskOwnerRow', () => {
    it('offers the people who can work the project and reassigns to the one picked', async () => {
        setup();
        const onChange = vi.fn().mockResolvedValue(undefined);
        renderWithProviders(
            <TaskOwnerRow projectId="p1" ownerUserId="u-admin" onChange={onChange} />
        );
        await userEvent.click(await screen.findByRole('button', { name: /Task owner.*Ada Admin/ }));
        expect(await screen.findByRole('menuitemradio', { name: /Ann Member/ })).toBeInTheDocument();
        expect(screen.getByRole('menuitemradio', { name: /Ada Admin/ })).toBeInTheDocument();
        expect(screen.queryByRole('menuitemradio', { name: /Val Viewer/ })).toBeNull();
        expect(screen.queryByRole('menuitemradio', { name: /Otto Outsider/ })).toBeNull();
        await userEvent.click(screen.getByRole('menuitemradio', { name: /Ann Member/ }));
        await waitFor(() => expect(onChange).toHaveBeenCalledWith('u-ann'));
    });

    it('is a plain row without onChange', async () => {
        setup();
        renderWithProviders(<TaskOwnerRow projectId="p1" ownerUserId="u-ann" />);
        expect(await screen.findByText('Ann Member')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
    });
});
