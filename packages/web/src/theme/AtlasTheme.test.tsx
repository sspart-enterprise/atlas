import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import CircularProgress from '@mui/material/CircularProgress';
import { AtlasTheme } from './AtlasTheme.js';

describe('AtlasTheme', () => {
    it('gives every CircularProgress an accessible name', () => {
        render(
            <AtlasTheme>
                <CircularProgress />
                <CircularProgress aria-label="Saving" />
            </AtlasTheme>
        );
        expect(screen.getByRole('progressbar', { name: 'Loading' })).toBeInTheDocument();
        expect(screen.getByRole('progressbar', { name: 'Saving' })).toBeInTheDocument();
    });

    it('paints the page in the saved mode', () => {
        document.cookie = 'ss_theme=dark; path=/';
        render(<AtlasTheme>page</AtlasTheme>);
        expect(document.documentElement.dataset['theme']).toBe('dark');
        document.cookie = 'ss_theme=; path=/; max-age=0';
    });
});
