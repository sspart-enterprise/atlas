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

    it('uses dark-mode image src by default (light mode default)', () => {
        renderWithProviders(<AtlasLogo />);
        const img = screen.getByRole('img') as HTMLImageElement;
        // Default mode is light, so uses atlas_dark.png
        expect(img.src).toContain('atlas_dark.png');
    });

    it('uses the light mark on a dark theme', () => {
        render(
            <SspartThemeProvider mode="dark" persist={false}>
                <AtlasLogo />
            </SspartThemeProvider>
        );
        expect(screen.getByRole('img')).toHaveAttribute('src', '/atlas.png');
    });
});
