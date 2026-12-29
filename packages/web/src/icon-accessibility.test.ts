// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// G-015: an icon is hidden from screen readers, so a control whose only content is an icon needs its own name.
// `SspartIconButton` requires one (`label`); hand-made controls (`role="button"`, `keyActivate`, `IconButton`) don't.
const SRC = join(process.cwd(), 'src');

/** Index of the `>` closing the JSX opening tag at `start`: skips the ones inside `{…}` and quotes. */
function openingTagEnd(src: string, start: number): number {
    let depth = 0;
    let quote: string | null = null;
    for (let i = start; i < src.length; i++) {
        const c = src[i]!;
        if (quote) {
            if (c === quote) quote = null;
        } else if (c === '"' || c === "'" || c === '`') quote = c;
        else if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === '>' && depth === 0) return i;
    }
    return -1;
}

function namelessIconControls(src: string): number[] {
    const lines: number[] = [];
    for (const m of src.matchAll(/<(Box|IconButton|ButtonBase)\b/g)) {
        const end = openingTagEnd(src, m.index);
        const attrs = src.slice(m.index, end);
        if (m[1] === 'Box' && !/role="button"|keyActivate|component="button"/.test(attrs)) continue;
        if (/aria-label|aria-labelledby|title=/.test(attrs)) continue;
        if (/^\s*<SspartIcon\b[^>]*\/>\s*<\//.test(src.slice(end + 1))) {
            lines.push(src.slice(0, m.index).split('\n').length);
        }
    }
    return lines;
}

describe('icon-only controls (G-015)', () => {
    it('finds a nameless one, and accepts a named one', () => {
        const icon = '<SspartIcon name="x" size={14} />';
        expect(namelessIconControls(`<Box role="button" onClick={() => go()}>${icon}</Box>`)).toEqual([1]);
        expect(namelessIconControls(`<Box role="button" aria-label="Remove">${icon}</Box>`)).toEqual([]);
    });

    it('none is left without an accessible name', () => {
        const files = globSync('**/*.tsx', { cwd: SRC }).filter((f) => !f.includes('.test.'));
        expect(files.length).toBeGreaterThan(100);
        const offenders = files.flatMap((f) =>
            namelessIconControls(readFileSync(join(SRC, f), 'utf8')).map((line) => `src/${f}:${line}`)
        );
        expect(offenders).toEqual([]);
    });
});

describe('fonts', () => {
    it('loads no font from a third-party origin', () => {
        const html = readFileSync(join(SRC, '..', 'index.html'), 'utf8');
        const css = readFileSync(join(SRC, 'theme', 'fonts.css'), 'utf8');
        expect(html + css).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    });
});
