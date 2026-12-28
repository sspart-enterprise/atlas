import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import Typography from '@mui/material/Typography';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { PageTitleIcon } from './PageTitleIcon.js';
import { iconsNamed } from '../test-utils/icons.js';

describe('PageTitleIcon', () => {
    it('adds a hidden glyph that stays out of the heading name', () => {
        renderWithProviders(
            <Typography variant='h3' component='h1'>
                <PageTitleIcon name="flag" />
                Tasks
            </Typography>
        );
        expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
        const [glyph] = iconsNamed('flag');
        expect(glyph).toHaveAttribute('aria-hidden', 'true');
    });
});
