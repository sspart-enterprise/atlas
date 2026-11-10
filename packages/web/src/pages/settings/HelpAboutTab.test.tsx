import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { server } from '../../test-setup.js';
import { defaultHandlers } from '../../test-utils/mock-handlers.js';
import { HelpAboutTab } from './HelpAboutTab.js';

describe('HelpAboutTab', () => {
    it('shows the server version from /api/about and links Release info to the About page', async () => {
        server.use(...defaultHandlers);
        renderWithProviders(<HelpAboutTab />);
        expect(screen.getByText(/About Atlas/i)).toBeInTheDocument();
        expect(await screen.findByText('1.0.0')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Release info' })).toHaveAttribute('href', '/about');
        expect(screen.getByRole('link', { name: /github\.com\/sspartorg\/atlas/i })).toBeInTheDocument();
    });

    // Settings → Environment is gone, so the feedback URL is no longer
    // an editable .env value; Report a bug always opens the tracker.
    it('Report a bug opens GitHub Issues in a new tab, with no editable URL', () => {
        server.use(...defaultHandlers);
        renderWithProviders(<HelpAboutTab />);
        const btn = screen.getByRole('link', { name: /Open GitHub Issues/i });
        expect(btn).toHaveAttribute('href', 'https://github.com/sspartorg/atlas/issues');
        expect(btn).toHaveAttribute('target', '_blank');
        expect(screen.queryByText(/Current feedback URL/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Restore recommended URL/i })).not.toBeInTheDocument();
    });
});
