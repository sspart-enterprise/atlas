// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SspartThemeProvider } from '@sspart/ui/theme';
import { Attribution } from './Attribution.js';

describe('Attribution', () => {
    it.each([
        ['light', false, '/sspart.svg'],
        ['dark', false, '/sspart-dark.svg'],
        ['light', true, '/sspart-icon.svg'],
        ['dark', true, '/sspart-icon-dark.svg'],
    ] as const)('links to SSPART with the artwork made for %s (compact: %s)', (mode, compact, src) => {
        render(
            <SspartThemeProvider mode={mode} persist={false}>
                <Attribution compact={compact} />
            </SspartThemeProvider>
        );
        const link = screen.getByRole('link', { name: 'Built by SSPART' });
        expect(link).toHaveAttribute('href', 'https://sspart-enterprise.com');
        expect(link.querySelector('img')).toHaveAttribute('src', src);
    });
});
