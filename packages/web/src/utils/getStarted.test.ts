// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getStartedHidden, setGetStartedHidden } from './getStarted.js';

afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
});

describe('getStarted storage (W11 Task 13)', () => {
    it('remembers hiding per person under atlas.getStarted.dismissed.<userId>', () => {
        expect(getStartedHidden('u1')).toBe(false);
        setGetStartedHidden('u1', true);
        expect(window.localStorage.getItem('atlas.getStarted.dismissed.u1')).toBe('1');
        expect(getStartedHidden('u1')).toBe(true);
        expect(getStartedHidden('u2')).toBe(false);
        setGetStartedHidden('u1', false);
        expect(window.localStorage.getItem('atlas.getStarted.dismissed.u1')).toBeNull();
        expect(getStartedHidden('u1')).toBe(false);
    });

    it('a storage that throws reads as shown and swallows writes', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        expect(getStartedHidden('u1')).toBe(false);
        expect(() => setGetStartedHidden('u1', true)).not.toThrow();
        expect(() => setGetStartedHidden('u1', false)).not.toThrow();
    });
});
