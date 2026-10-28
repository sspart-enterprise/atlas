import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { HelpAboutTab } from './HelpAboutTab.js';

describe('HelpAboutTab', () => {
    it('renders app name, version, and repo link', () => {
        renderWithProviders(<HelpAboutTab />);
        expect(screen.getByText(/About Atlas/i)).toBeInTheDocument();
        expect(screen.getAllByText(/v1\.0/).length).toBeGreaterThan(0);
        expect(screen.getByRole('link', { name: /github\.com\/sspartorg\/atlas/i })).toBeInTheDocument();
    });

    // Spec §9: Settings → Environment is gone, so the feedback URL is no longer
    // an editable .env value; Report a bug always opens the tracker.
    it('Report a bug opens GitHub Issues in a new tab, with no editable URL', () => {
        renderWithProviders(<HelpAboutTab />);
        const btn = screen.getByRole('link', { name: /Open GitHub Issues/i });
        expect(btn).toHaveAttribute('href', 'https://github.com/sspartorg/atlas/issues');
        expect(btn).toHaveAttribute('target', '_blank');
        expect(screen.queryByText(/Current feedback URL/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Restore recommended URL/i })).not.toBeInTheDocument();
    });
});
