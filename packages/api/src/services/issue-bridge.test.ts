// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { sameFailure } from './issue-bridge.js';

// Linear review I1: notify once per failing streak even when push notes were appended to the stored message.
describe('sameFailure', () => {
    const prev = (last_sync_ok: boolean | null, last_sync_message: string | null) => ({ last_sync_ok, last_sync_message });

    it('is the same failure when the stored text equals it or starts with it plus a space (a push note)', () => {
        expect(sameFailure(prev(false, 'rate limit'), 'rate limit')).toBe(true);
        expect(sameFailure(prev(false, 'rate limit Could not comment on X: boom'), 'rate limit')).toBe(true);
    });

    it('is a new failure after a success, with no message, or with different text', () => {
        expect(sameFailure(prev(true, 'rate limit'), 'rate limit')).toBe(false);
        expect(sameFailure(prev(null, null), 'rate limit')).toBe(false);
        expect(sameFailure(prev(false, null), 'rate limit')).toBe(false);
        expect(sameFailure(prev(false, 'bad key'), 'rate limit')).toBe(false);
        // Documented edge: a prefix without the separating space is a different failure.
        expect(sameFailure(prev(false, 'rate limits'), 'rate limit')).toBe(false);
    });
});
