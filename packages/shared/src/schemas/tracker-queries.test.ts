// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AsanaUserFilterSchema,
    SetAsanaUserQuerySchema,
    SetLinearUserQuerySchema,
    TestAsanaUserQuerySchema,
    TestLinearUserQuerySchema,
} from './index.js';

// A member's own query on a personal Linear or Asana source (`my-query`).

describe('Linear my-query filter', () => {
    it('takes a JSON object, trimmed', () => {
        expect(SetLinearUserQuerySchema.parse({ filter: ' {"assignee":{"isMe":{"eq":true}}} ' })).toEqual({ filter: '{"assignee":{"isMe":{"eq":true}}}' });
        expect(TestLinearUserQuerySchema.parse({})).toEqual({});
    });

    it.each([['[1]'], ['null'], ['"text"'], ['{not json']])('refuses %s: the filter must be a JSON object', (filter) => {
        const r = SetLinearUserQuerySchema.safeParse({ filter });
        expect(r.success).toBe(false);
        expect(r.error?.issues[0]?.message).toBe('The filter must be a JSON object, e.g. {"assignee":{"isMe":{"eq":true}}}');
    });
});

describe('Asana my-query filter', () => {
    afterEach(() => vi.restoreAllMocks());

    it('normalizes a filter to all three keys, as JSON text', () => {
        expect(SetAsanaUserQuerySchema.parse({ filter: '{"assignee":"me"}', workflow_id: null })).toEqual({
            filter: '{"assignee":"me","tags":[],"section":null}',
            workflow_id: null,
        });
        expect(TestAsanaUserQuerySchema.parse({ filter: '{"tags":["infra"]}' })).toEqual({ filter: '{"assignee":null,"tags":["infra"],"section":null}' });
    });

    it('refuses text that is not JSON', () => {
        const r = SetAsanaUserQuerySchema.safeParse({ filter: 'assignee=me' });
        expect(r.error?.issues[0]?.message).toBe('The filter must be JSON, e.g. {"assignee":"me"}');
    });

    it('refuses a filter with no condition, with the reason', () => {
        const r = SetAsanaUserQuerySchema.safeParse({ filter: '{}' });
        expect(r.error?.issues[0]?.message).toBe('Pick at least one condition: assigned to me, a tag or a section');
    });

    it('says "Invalid filter" when the filter schema gives no reason', () => {
        vi.spyOn(AsanaUserFilterSchema, 'safeParse').mockReturnValue({ success: false, error: { issues: [] } } as never);
        const r = SetAsanaUserQuerySchema.safeParse({ filter: '{"assignee":"me"}' });
        expect(r.error?.issues[0]?.message).toBe('Invalid filter');
    });
});
