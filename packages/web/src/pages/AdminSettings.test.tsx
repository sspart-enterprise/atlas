// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminSettings } from './AdminSettings.js';

// The org-level tabs have their own tests; this one checks the Admin wrapper.
vi.mock('./settings/SharedSecretsTab.js', () => ({ SharedSecretsTab: () => 'body:secrets' }));
vi.mock('./settings/ModelRegistryTab.js', () => ({ ModelRegistryTab: () => 'body:models' }));

const BASE = 'http://localhost:3000/api';

function asRole(role: 'admin' | 'member') {
    server.use(http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role: role }))));
}

describe('AdminSettings (org-level Settings tabs live under Admin)', () => {
    it.each([
        ['secrets', 'Shared secrets'],
        ['models', 'Model registry'],
    ] as const)('renders %s for an org admin', async (section, title) => {
        asRole('admin');
        renderWithProviders(<AdminSettings section={section} />);
        expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
        expect(screen.getByText(`body:${section}`)).toBeInTheDocument();
    });

    it('is Not found for a member, never a greyed-out page', async () => {
        asRole('member');
        renderWithProviders(<AdminSettings section="secrets" />);
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByText('body:secrets')).not.toBeInTheDocument();
    });
});
