// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { LABEL_COLORS } from '../theme/tokens.js';
import { makeWrapper } from '../test-utils/renderWithProviders.js';
import { useLabelColor } from './useLabelColor.js';

describe('useLabelColor', () => {
    it("returns the correct color pair for 'emerald' in light mode (default)", () => {
        // AtlasTheme defaults to light when no theme is saved.
        const { result } = renderHook(() => useLabelColor('emerald'), {
            wrapper: makeWrapper(),
        });
        expect(result.current).toEqual(LABEL_COLORS.emerald.light);
    });

    it("returns the dark color pair for 'emerald' when mode is dark", () => {
        document.cookie = 'ss_theme=dark; path=/';
        const { result } = renderHook(() => useLabelColor('emerald'), {
            wrapper: makeWrapper(),
        });
        expect(result.current).toEqual(LABEL_COLORS.emerald.dark);
        document.cookie = 'ss_theme=; path=/; max-age=0';
    });
});
