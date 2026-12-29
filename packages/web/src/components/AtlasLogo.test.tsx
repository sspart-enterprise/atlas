// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AtlasLogo } from './AtlasLogo.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { SspartThemeProvider } from '@sspart/ui/theme';

describe('AtlasLogo', () => {
    it('renders an image with default alt text', () => {
        renderWithProviders(<AtlasLogo />);
        const img = screen.getByRole('img');
        expect(img).toBeInTheDocument();
        expect(img).toHaveAttribute('alt', 'Atlas');
    });

    it('renders with custom alt text', () => {
        renderWithProviders(<AtlasLogo alt="Custom Alt" />);
        expect(screen.getByRole('img')).toHaveAttribute('alt', 'Custom Alt');
    });

    it('renders with custom size', () => {
        renderWithProviders(<AtlasLogo size={48} />);
        const img = screen.getByRole('img');
        expect(img).toBeInTheDocument();
    });

    it('shows the colour mark on light and on dark', () => {
        for (const mode of ['light', 'dark'] as const) {
            const { unmount } = render(
                <SspartThemeProvider mode={mode} persist={false}>
                    <AtlasLogo />
                </SspartThemeProvider>
            );
            expect(screen.getByRole('img')).toHaveAttribute('src', '/atlas.svg');
            unmount();
        }
    });
});
