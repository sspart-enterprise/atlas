// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { About } from './About.js';

describe('About', () => {
    it('shows the server build and links its release notes', async () => {
        server.use(...defaultHandlers);
        renderWithProviders(<About />);
        expect(screen.getByRole('heading', { name: 'Help & About' })).toBeInTheDocument();
        expect(await screen.findByText('3.0.0')).toBeInTheDocument();
        expect(screen.getByText('abc1234')).toBeInTheDocument();
        expect(screen.getByText('010_personal_jira')).toBeInTheDocument();
        expect(screen.getByText('protocol 2')).toBeInTheDocument();
        expect(screen.queryByText('Node')).toBeNull();
        expect(screen.getByRole('link', { name: 'Release notes' })).toHaveAttribute(
            'href',
            'https://github.com/sspart-enterprise/atlas/releases/tag/v3.0.0'
        );
        const issues = screen.getByRole('link', { name: /Open GitHub Issues/i });
        expect(issues).toHaveAttribute('href', 'https://github.com/sspart-enterprise/atlas/issues');
        expect(issues).toHaveAttribute('target', '_blank');
        expect(screen.getByRole('link', { name: /github\.com\/sspart-enterprise\/atlas/i })).toBeInTheDocument();
        expect(screen.getByText('Credits')).toBeInTheDocument();
        expect(await screen.findByRole('link', { name: 'from SSPART' })).toHaveAttribute('href', 'https://sspart-enterprise.com');
        expect(screen.queryByText('Stack')).toBeNull();
        // The four things AGPL section 0 asks of "Appropriate Legal Notices"; NOTICE term 1 hangs on them.
        expect(screen.getByText(/© 2026 Sspart Enterprise Private Limited.*share and change it, also commercially.*no warranty/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'GNU AGPL, version 3' })).toHaveAttribute('href', 'https://www.gnu.org/licenses/agpl-3.0.html');
        expect(screen.getByRole('link', { name: 'additional terms' })).toHaveAttribute('href', 'https://github.com/sspart-enterprise/atlas/blob/main/NOTICE');
    });

    // W11 Task 13: Help restores a hidden Get started checklist and goes home.
    it('Show the Get started checklist clears the key and navigates to /', async () => {
        server.use(...defaultHandlers);
        window.localStorage.setItem('atlas.getStarted.dismissed.u1', '1');
        renderWithProviders(
            <Routes>
                <Route path="/about" element={<About />} />
                <Route path="/" element={<div>home page</div>} />
            </Routes>,
            { initialEntries: ['/about'] }
        );
        fireEvent.click(await screen.findByRole('button', { name: 'Show the Get started checklist' }));
        expect(await screen.findByText('home page')).toBeInTheDocument();
        expect(window.localStorage.getItem('atlas.getStarted.dismissed.u1')).toBeNull();
    });

    it('hides Commit and Built for a build without them', async () => {
        server.use(
            http.get('http://localhost:3000/api/about', () =>
                HttpResponse.json({
                    version: '3.0.0',
                    commit: null,
                    build_date: null,
                    schema_version: '010_personal_jira',
                    node_version: 'v22.0.0',
                    runner_version: 2,
                })
            ),
            ...defaultHandlers
        );
        renderWithProviders(<About />);
        expect(await screen.findByText('3.0.0')).toBeInTheDocument();
        expect(screen.queryByText('Commit')).toBeNull();
        expect(screen.queryByText('Built')).toBeNull();
    });
});
