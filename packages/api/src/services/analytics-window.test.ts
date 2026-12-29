// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { normalizeTz, resolveWindow } from './analytics-window.js';

describe('zones browsers report by a name Postgres does not know', () => {
    it('resolves a window in every zone the runtime can report', async () => {
        for (const zone of [...Intl.supportedValuesOf('timeZone'), 'UTC']) {
            await expect(resolveWindow(zone, 'month'), zone).resolves.toMatchObject({ start: expect.any(String) });
        }
    });

    it('maps an old name to the current one and leaves the rest alone', () => {
        expect(normalizeTz('Asia/Calcutta')).toBe('Asia/Kolkata');
        expect(normalizeTz('Europe/London')).toBe('Europe/London');
        expect(normalizeTz('Not/AZone')).toBe('UTC');
    });
});
