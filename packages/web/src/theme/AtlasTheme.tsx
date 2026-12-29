// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import type { ThemeOptions } from '@mui/material/styles';
import type { SspartColors } from '@sspart/core/tokens';
import { SspartThemeProvider } from '@sspart/ui/theme';
import { COLOR } from './colors.js';

const ATLAS_COLORS: SspartColors = { brand: '#4f46e5', dark: { brand: '#818cf8' } };

// @sspart/ui draws no focus outline. Atlas is keyboard-driven and must show focus (WCAG 2.4.7), so it adds one.
const FOCUS_RING = { outline: `2px solid ${COLOR.border.focus}`, outlineOffset: 2 };
// Inset where the parent clips anything outside.
const INSET_RING = { '&.Mui-focusVisible': { outlineOffset: -2 } };

const ATLAS_OVERRIDES: ThemeOptions = {
    components: {
        // Atlas is a dense work tool: running text is body2 (14px).
        MuiTypography: { defaultProps: { variant: 'body2' } },
        MuiCssBaseline: {
            styleOverrides: {
                body: {
                    fontSize: '0.875rem',
                    // Code ligatures redraw "!=" and close up "//"; literal text must read as typed.
                    fontVariantLigatures: 'no-contextual',
                },
                '*': { scrollbarWidth: 'thin', scrollbarColor: `${COLOR.border.control} transparent` },
                '::selection': { background: COLOR.brand.muted },
                ':focus-visible': FOCUS_RING,
                // Fields show focus on their border; tabindex=-1 targets take focus from code.
                ':is(input, textarea, select, [contenteditable], [tabindex="-1"]):focus-visible': { outline: 'none' },
                'code, pre': { fontFamily: 'var(--ss-font-mono)' },
                // iOS zooms the page into any field under 16px.
                '@media (max-width: 600px)': {
                    'input, select, textarea, .MuiInputBase-input': { fontSize: '16px !important' },
                },
            },
        },
        MuiButtonBase: { styleOverrides: { root: { '&.Mui-focusVisible': FOCUS_RING } } },
        MuiMenuItem: { styleOverrides: { root: INSET_RING } },
        MuiTextField: { defaultProps: { size: 'small', fullWidth: true, autoComplete: 'off' } },
        MuiFormControl: { defaultProps: { size: 'small', fullWidth: true } },
        MuiSelect: { defaultProps: { size: 'small' } },
        MuiAutocomplete: { defaultProps: { size: 'small' } },
        // axe aria-progressbar-name; callers name the specific wait.
        MuiCircularProgress: { defaultProps: { 'aria-label': 'Loading' } },
        // MUI drops the top padding after a title, which clips a field's floating label.
        MuiDialogContent: { styleOverrides: { root: { '.MuiDialogTitle-root + &': { paddingTop: 12 } } } },
    },
};

export function AtlasTheme({ children }: { children: ReactNode }) {
    return (
        <SspartThemeProvider colors={ATLAS_COLORS} overrides={ATLAS_OVERRIDES}>
            {children}
        </SspartThemeProvider>
    );
}
