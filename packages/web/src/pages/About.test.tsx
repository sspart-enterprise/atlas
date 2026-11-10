import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { About } from './About.js';

describe('About', () => {
    it('shows the server build and links its release notes', async () => {
        server.use(...defaultHandlers);
        renderWithProviders(<About />);
        expect(screen.getByRole('heading', { name: 'About Atlas' })).toBeInTheDocument();
        expect(await screen.findByText('1.0.0')).toBeInTheDocument();
        expect(screen.getByText('abc1234')).toBeInTheDocument();
        expect(screen.getByText('010_personal_jira')).toBeInTheDocument();
        expect(screen.getByText('protocol 2')).toBeInTheDocument();
        expect(screen.getByText('v22.0.0')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Release notes' })).toHaveAttribute(
            'href',
            'https://github.com/sspartorg/atlas/releases/tag/v1.0.0'
        );
        expect(screen.getByRole('link', { name: 'GitHub Issues' })).toHaveAttribute(
            'href',
            'https://github.com/sspartorg/atlas/issues'
        );
    });

    it('shows a dash for a build without a commit or date', async () => {
        server.use(
            http.get('http://localhost:3000/api/about', () =>
                HttpResponse.json({
                    version: '1.0.0',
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
        expect(await screen.findByText('1.0.0')).toBeInTheDocument();
        expect(screen.getAllByText('—')).toHaveLength(2);
    });
});
