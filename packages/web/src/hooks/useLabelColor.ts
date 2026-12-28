import { LABEL_COLORS, type LabelColorKey, type LabelColorPair } from '../theme/tokens.js';
import { useSspartMode } from '@sspart/ui/theme';

// The current mode's {bg, fg, border} for a category key, from `LABEL_COLORS`.
export function useLabelColor(key: LabelColorKey): LabelColorPair {
    const { mode } = useSspartMode();
    return LABEL_COLORS[key][mode];
}
