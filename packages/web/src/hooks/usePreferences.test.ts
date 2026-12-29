// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { makePreferences } from '../test-utils/factories.js';
import { isExternalChannelConnected } from './usePreferences.js';

describe('isExternalChannelConnected — the active provider only', () => {
    it.each([
        ['telegram', { notify_token_set: true, notify_chat_id: '42' }, true],
        ['telegram', { notify_token_set: true }, false],
        ['telegram', { notify_webhook_set: true }, false],
        ['teams', { notify_webhook_set: true }, true],
        ['teams', { notify_token_set: true, notify_chat_id: '42' }, false],
        ['email', { notify_last_test_ok: null }, false],
        ['email', { notify_last_test_ok: 0 }, false],
        ['email', { notify_last_test_ok: 1 }, true],
    ] as const)('%s + %o → %s', (provider, extra, want) => {
        expect(
            isExternalChannelConnected(makePreferences({ notify_provider: provider, ...extra }))
        ).toBe(want);
    });
    it('nothing loaded yet → false', () =>
        expect(isExternalChannelConnected(undefined)).toBe(false));
});
