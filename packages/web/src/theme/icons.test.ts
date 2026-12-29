// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ICON_NAMES } from '@sspart/ui/icon';
import { MORE_ICONS } from '@sspart/ui/icons-more';
import { iconFor } from './icons.js';

const API = join(process.cwd(), '..', 'api', 'src');

describe('iconFor', () => {
    it('has an icon for every glyph the API ships as data', () => {
        const names = globSync('**/*.{ts,json}', { cwd: API })
            .filter((f) => !f.includes('.test.'))
            .flatMap((f) => [
                ...readFileSync(join(API, f), 'utf8').matchAll(
                    /(?:icon|glyph)['"]?\s*(?::|=|\?\?)\s*['"]([a-z0-9_]+)['"]/g
                ),
            ])
            .map((m) => m[1]!);
        expect(names.length).toBeGreaterThan(10);
        const MISSING = 'help' as const;
        expect(names.filter((n) => n !== 'help' && iconFor(n, MISSING) === MISSING)).toEqual([]);
    });

    it('answers with icons the library draws, and falls back for unknown names', () => {
        const known = new Set<string>([...ICON_NAMES, ...Object.keys(MORE_ICONS)]);
        for (const n of ['flag', 'fact_check', 'rocket_launch', 'gavel']) expect(known).toContain(iconFor(n));
        expect(iconFor('not_a_real_icon')).toBe('bot');
        expect(iconFor(undefined, 'shield')).toBe('shield');
    });
});
