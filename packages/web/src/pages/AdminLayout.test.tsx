// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { AdminLayout } from './AdminLayout.js';
import { PageHeader } from '../components/PageHeader.js';

function hub(path: string) {
    return renderWithProviders(
        <Routes>
            <Route path="/admin" element={<AdminLayout />}>
                <Route path="org" element={<div>org page</div>} />
                <Route path="sso" element={<PageHeader title="SSO" />} />
                <Route path="teams" element={<div>teams page</div>} />
            </Route>
        </Routes>,
        { initialEntries: [path] }
    );
}

describe('AdminLayout', () => {
    it('lists every admin section beside the page and marks the current one', () => {
        hub('/admin/org');
        expect(screen.getByText('org page')).toBeInTheDocument();
        const sections: Array<[string, string]> = [
            ['Org settings', '/admin/org'],
            ['Users', '/admin/users'],
            ['Teams', '/admin/teams'],
            ['SSO', '/admin/sso'],
            ['Email', '/admin/email'],
            ['OAuth apps', '/admin/oauth-apps'],
            ['Config repo', '/admin/config-repo'],
            ['AI Assistant', '/admin/assistant'],
            ['Runners', '/admin/runners'],
            ['Budgets', '/admin/budgets'],
            ['Service credentials', '/admin/credentials'],
            ['Shared secrets', '/admin/secrets'],
            ['Model registry', '/admin/models'],
            ['Audit log', '/admin/audit'],
        ];
        expect(screen.getAllByRole('tab').map((t) => t.getAttribute('href'))).toEqual(sections.map(([, p]) => p));
        for (const [label, path] of sections) {
            expect(screen.getByRole('tab', { name: label })).toHaveAttribute('href', path);
        }
        expect(screen.getByRole('tab', { name: 'Org settings' })).toHaveAttribute('aria-selected', 'true');
    });

    it('heads the hub like Preferences, with the section title one level down', () => {
        hub('/admin/sso');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Admin');
        expect(screen.getByRole('heading', { level: 2, name: 'SSO' })).toBeInTheDocument();
    });

    it('opens a section from the list', () => {
        hub('/admin/org');
        fireEvent.click(screen.getByRole('tab', { name: 'Teams' }));
        expect(screen.getByText('teams page')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Teams' })).toHaveAttribute('aria-selected', 'true');
    });
});
