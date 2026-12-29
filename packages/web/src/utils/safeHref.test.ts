// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { isSafeHref, safeHref } from './safeHref.js';

describe('safeHref', () => {
    it('keeps http(s), mailto and same-origin paths', () => {
        for (const h of ['https://github.com/o/r/pull/1', 'HTTP://x.test', 'mailto:a@b.test', '/tasks/T-1']) expect(safeHref(h)).toBe(h);
    });

    it('drops script, data and protocol-relative links', () => {
        for (const h of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.test', '/\\evil.test']) {
            expect(isSafeHref(h)).toBe(false);
        }
        expect(safeHref(null)).toBeUndefined();
    });
});
