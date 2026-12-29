// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { balancedClause } from './query-clause.js';

describe('balancedClause', () => {
    it.each([
        ['x = 1 AND (y = 2 OR z = 3)', 'double'],
        ["[System.Title] CONTAINS ')' AND [Custom.Odd (name)] = 'it''s'", 'double'],
        ['summary ~ "a) OR (b" AND cf[10001] = 5', 'backslash'],
        ['summary ~ "say \\"hi\\" )" AND labels = \'x(\'', 'backslash'],
    ] as const)('accepts %s', (clause, escape) => {
        expect(balancedClause(clause, escape)).toBe(true);
    });

    it.each([
        ['x) OR (project is not EMPTY', 'backslash'],
        ['issue.property["a]"].p = 1) OR project = SECRET OR (summary ~ "x[" OR cf[10000] = 1', 'backslash'],
        ['(a', 'backslash'],
        ['summary ~ "open', 'backslash'],
        // The escaped quote keeps the string open, so the ) is inside it and the clause never closes its quote.
        ['summary ~ "a\\") OR (project is not EMPTY', 'backslash'],
        ['summary ~ foo\\( ) OR (project is not EMPTY', 'backslash'],
        ['[System.Id] > 0) OR ([System.Id] > 0', 'double'],
        ['[System.Title', 'double'],
    ] as const)('refuses %s', (clause, escape) => {
        expect(balancedClause(clause, escape)).toBe(false);
    });
});
