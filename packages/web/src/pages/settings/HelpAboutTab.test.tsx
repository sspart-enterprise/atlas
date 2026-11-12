import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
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

    // W11 Task 13: Help restores a hidden Get started checklist and goes home.
    it('Show the Get started checklist clears the key and navigates to /', async () => {
        server.use(...defaultHandlers);
        window.localStorage.setItem('atlas.getStarted.dismissed.u1', '1');
        renderWithProviders(
            <Routes>
                <Route path="/settings" element={<HelpAboutTab />} />
                <Route path="/" element={<div>home page</div>} />
            </Routes>,
            { initialEntries: ['/settings'] }
        );
        fireEvent.click(await screen.findByRole('button', { name: 'Show the Get started checklist' }));
        expect(await screen.findByText('home page')).toBeInTheDocument();
        expect(window.localStorage.getItem('atlas.getStarted.dismissed.u1')).toBeNull();
    });
});
