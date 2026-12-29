// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { LABEL_COLORS, type LabelColorKey, type LabelColorPair } from '../theme/tokens.js';
import { useSspartMode } from '@sspart/ui/theme';

// The current mode's {bg, fg, border} for a category key, from `LABEL_COLORS`.
export function useLabelColor(key: LabelColorKey): LabelColorPair {
    const { mode } = useSspartMode();
    return LABEL_COLORS[key][mode];
}
