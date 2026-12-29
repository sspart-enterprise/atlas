// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { formatRunnerLabels, parseRunnerLabels } from './runnerLabels.js';

describe('runner labels', () => {
    it('parses, lowercases and dedupes', () => {
        expect(parseRunnerLabels(' Linux, gpu  gpu,,')).toEqual(['linux', 'gpu']);
        expect(parseRunnerLabels('')).toEqual([]);
    });
    it('formats', () => expect(formatRunnerLabels(['linux', 'gpu'])).toBe('linux, gpu'));
});
