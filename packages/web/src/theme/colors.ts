// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { palette, type Palette } from '@sspart/core/tokens';

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function asVars<T extends object>(group: T, prefix: string): T {
    return Object.fromEntries(
        Object.entries(group).map(([k, v]) => {
            const name = `${prefix}-${kebab(k)}`;
            return [k, typeof v === 'object' ? asVars(v as object, name) : `var(${name})`];
        })
    ) as T;
}

const { mode: _mode, chart, ...groups } = palette('light');

/**
 * The @sspart palette as CSS variables, so a value reads right in both themes without a hook.
 * Same shape as `useTokens()`; use that where a real colour is needed (canvas, alpha maths).
 */
export const COLOR: Omit<Palette, 'mode'> = {
    ...asVars(groups, '--ss'),
    chart: chart.map((_, i) => `var(--ss-chart-${i + 1})`),
};
