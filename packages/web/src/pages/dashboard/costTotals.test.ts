// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { costTotals } from './costTotals.js';

describe('costTotals', () => {
    it('is null with no summaries', () => {
        expect(costTotals(undefined, undefined)).toBeNull();
    });

    it('sums agent runs and terminal sessions', () => {
        expect(
            costTotals(
                {
                    total_cost_usd: 3,
                    run_count: 7,
                    input_tokens: 100,
                    output_tokens: 50,
                    cache_read_tokens: 10,
                    cache_creation_tokens: 99,
                },
                {
                    total_cost_usd: 1.5,
                    session_count: 2,
                    input_tokens: 1,
                    output_tokens: 2,
                    cache_read_tokens: 3,
                    cache_creation_tokens: 99,
                }
            )
        ).toEqual({ usd: 4.5, runs: 7, tokens: 166 });
    });

    it('fills a missing summary or field with zero', () => {
        expect(
            costTotals(undefined, {
                total_cost_usd: 2,
                session_count: 1,
                input_tokens: 5,
                output_tokens: 6,
                cache_read_tokens: 7,
                cache_creation_tokens: 0,
            })
        ).toEqual({ usd: 2, runs: 0, tokens: 18 });
        expect(
            costTotals(
                {
                    total_cost_usd: 1,
                    run_count: 3,
                    input_tokens: 4,
                    output_tokens: 0,
                    cache_read_tokens: 0,
                    cache_creation_tokens: 0,
                },
                undefined
            )
        ).toEqual({ usd: 1, runs: 3, tokens: 4 });
    });
});
