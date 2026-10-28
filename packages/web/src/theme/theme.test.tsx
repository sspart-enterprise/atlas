import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import CircularProgress from '@mui/material/CircularProgress';
import { createAtlasTheme } from './theme.js';

describe('createAtlasTheme', () => {
    it.each(['light', 'dark'] as const)('gives every CircularProgress an accessible name (%s)', (mode) => {
        render(
            <ThemeProvider theme={createAtlasTheme(mode)}>
                <CircularProgress />
                <CircularProgress aria-label="Saving" />
            </ThemeProvider>,
        );
        expect(screen.getByRole('progressbar', { name: 'Loading' })).toBeInTheDocument();
        expect(screen.getByRole('progressbar', { name: 'Saving' })).toBeInTheDocument();
    });
});
