// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SspartThemeProvider } from '@sspart/ui/theme';
import { Signature } from './Attribution.js';

describe('Signature', () => {
    it.each([
        ['light', '/sspart.svg'],
        ['dark', '/sspart-dark.svg'],
    ] as const)('links to SSPART with the logo made for %s, made with love in India', (mode, src) => {
        render(
            <SspartThemeProvider mode={mode} persist={false}>
                <Signature />
            </SspartThemeProvider>
        );
        expect(screen.getByRole('link', { name: 'from SSPART' })).toHaveAttribute('href', 'https://sspart-enterprise.com');
        expect(screen.getByRole('img', { name: 'SSPART' })).toHaveAttribute('src', src);
        expect(screen.getByRole('img', { name: 'love' })).toBeInTheDocument();
        expect(screen.getByRole('img', { name: 'India' })).toBeInTheDocument();
    });
});
