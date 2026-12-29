// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { iso, isoAt } from './iso.js';

describe('iso / isoAt', () => {
    it('iso keeps null and undefined as null, and normalises a Date or a string', () => {
        expect(iso(null)).toBeNull();
        expect(iso(undefined)).toBeNull();
        expect(iso(new Date('2026-11-12T10:00:00Z'))).toBe('2026-11-12T10:00:00.000Z');
        expect(iso('2026-11-12 10:00:00+00')).toBe('2026-11-12 10:00:00+00');
    });

    it('isoAt normalises a never-null timestamp, Date or string', () => {
        expect(isoAt(new Date('2026-11-12T10:00:00Z'))).toBe('2026-11-12T10:00:00.000Z');
        expect(isoAt('2026-11-12 10:00:00+00')).toBe('2026-11-12 10:00:00+00');
    });
});
