// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMediaQuery } from '@sspart/ui/hooks';

/** Below the theme's `md` breakpoint. */
export function useIsMobile(): boolean {
    return useMediaQuery('(max-width: 899.95px)');
}
