// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { PageTitleIcon } from './PageTitleIcon.js';
import { iconsNamed } from '../test-utils/icons.js';
import { SspartText } from '@sspart/ui/layout';

describe('PageTitleIcon', () => {
    it('adds a hidden glyph that stays out of the heading name', () => {
        renderWithProviders(
            <SspartText variant='h3' as='h1'>
                <PageTitleIcon name="flag" />
                Tasks
            </SspartText>
        );
        expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
        const [glyph] = iconsNamed('flag');
        expect(glyph).toHaveAttribute('aria-hidden', 'true');
    });
});
