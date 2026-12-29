// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { evaluateCondition, parseConditionExpression } from './condition.js';

describe('parseConditionExpression', () => {
    it('parses a comparison with a bare value', () => {
        expect(parseConditionExpression('build.status == 200')).toEqual({ var: 'build.status', op: '==', value: '200' });
    });
    it('strips quotes from the value', () => {
        expect(parseConditionExpression('repo_name contains "api"')).toEqual({ var: 'repo_name', op: 'contains', value: 'api' });
        expect(parseConditionExpression("a != 'x y'")).toEqual({ var: 'a', op: '!=', value: 'x y' });
    });
    it('parses every comparison operator without spaces', () => {
        for (const op of ['>=', '<=', '>', '<', '!=', '==']) {
            expect(parseConditionExpression(`n${op}3`)).toEqual({ var: 'n', op, value: '3' });
        }
    });
    it('parses exists with no value', () => {
        expect(parseConditionExpression('tf exists')).toEqual({ var: 'tf', op: 'exists', value: null });
    });
    it('rejects malformed expressions', () => {
        expect(parseConditionExpression('== 3')).toHaveProperty('error');
        expect(parseConditionExpression('a ~= b')).toHaveProperty('error');
        expect(parseConditionExpression('')).toHaveProperty('error');
        expect(parseConditionExpression('a ==')).toHaveProperty('error');
    });
});

describe('evaluateCondition', () => {
    it('compares numbers', () => {
        expect(evaluateCondition({ var: 'w', op: '>', value: '3' }, { w: '5' })).toEqual({ result: true, missing: false });
        expect(evaluateCondition({ var: 'w', op: '<', value: '3' }, { w: '5' }).result).toBe(false);
        expect(evaluateCondition({ var: 'w', op: '>=', value: '5' }, { w: '5' }).result).toBe(true);
        expect(evaluateCondition({ var: 'w', op: '<=', value: '4' }, { w: '5' }).result).toBe(false);
    });
    it('numeric ops on non-numbers are false', () => {
        expect(evaluateCondition({ var: 'w', op: '>', value: '3' }, { w: 'n/a' })).toEqual({ result: false, missing: false });
        expect(evaluateCondition({ var: 'w', op: '>', value: 'x' }, { w: '5' }).result).toBe(false);
        expect(evaluateCondition({ var: 'w', op: '>', value: null }, { w: '5' }).result).toBe(false);
    });
    it('compares strings', () => {
        expect(evaluateCondition({ var: 'a', op: '==', value: 'x' }, { a: 'x' }).result).toBe(true);
        expect(evaluateCondition({ var: 'a', op: '!=', value: 'x' }, { a: 'x' }).result).toBe(false);
        expect(evaluateCondition({ var: 'a', op: 'contains', value: 'pi' }, { a: 'api' }).result).toBe(true);
        expect(evaluateCondition({ var: 'a', op: 'contains', value: null }, { a: 'api' }).result).toBe(false);
        expect(evaluateCondition({ var: 'a', op: '==', value: null }, { a: 'api' }).result).toBe(false);
    });
    it('flags a missing var', () => {
        expect(evaluateCondition({ var: 'q', op: '==', value: '1' }, {})).toEqual({ result: false, missing: true });
    });
    it('exists never reports missing', () => {
        expect(evaluateCondition({ var: 'q', op: 'exists', value: null }, {})).toEqual({ result: false, missing: false });
        expect(evaluateCondition({ var: 'q', op: 'exists', value: null }, { q: '' })).toEqual({ result: true, missing: false });
    });
});
