// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A Condition step's expression: `<var> <op> <literal>`, or `<var> exists`.
// Pure and total: a bad expression is a value (`{ error }`), never a throw.

export const CONDITION_OPS = ['==', '!=', 'contains', '>', '<', '>=', '<=', 'exists'] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

export interface ICondition {
    var: string;
    op: ConditionOp;
    value: string | null;
}

const VAR = '[A-Za-z_][A-Za-z0-9_.]{0,127}';
const SYMBOL_RE = new RegExp(`^\\s*(${VAR})\\s*(==|!=|>=|<=|>|<)\\s*(\\S.*?)\\s*$`);
const CONTAINS_RE = new RegExp(`^\\s*(${VAR})\\s+contains\\s+(\\S.*?)\\s*$`);
const EXISTS_RE = new RegExp(`^\\s*(${VAR})\\s+exists\\s*$`);

const unquote = (v: string): string => {
    const q = v[0];
    return v.length >= 2 && (q === '"' || q === "'") && v.endsWith(q) ? v.slice(1, -1) : v;
};

export function parseConditionExpression(src: string): ICondition | { error: string } {
    const exists = EXISTS_RE.exec(src);
    if (exists) return { var: exists[1] as string, op: 'exists', value: null };
    const m = SYMBOL_RE.exec(src) ?? CONTAINS_RE.exec(src);
    if (m) {
        const op = m.length === 4 ? (m[2] as ConditionOp) : 'contains';
        return { var: m[1] as string, op, value: unquote(m[m.length - 1] as string) };
    }
    return { error: 'Write the condition as "variable operator value" (operators: == != contains > < >= <=) or "variable exists"' };
}

export function evaluateCondition(c: ICondition, vars: Record<string, string>): { result: boolean; missing: boolean } {
    const has = Object.prototype.hasOwnProperty.call(vars, c.var);
    if (c.op === 'exists') return { result: has, missing: false };
    if (!has) return { result: false, missing: true };
    const actual = vars[c.var] as string;
    const expected = c.value;
    if (expected === null) return { result: false, missing: false };
    switch (c.op) {
        case '==':
            return { result: actual === expected, missing: false };
        case '!=':
            return { result: actual !== expected, missing: false };
        case 'contains':
            return { result: actual.includes(expected), missing: false };
        default: {
            const [a, b] = [actual.trim(), expected.trim()];
            const [x, y] = [Number(a), Number(b)];
            if (a === '' || b === '' || !Number.isFinite(x) || !Number.isFinite(y)) return { result: false, missing: false };
            const result = c.op === '>' ? x > y : c.op === '<' ? x < y : c.op === '>=' ? x >= y : x <= y;
            return { result, missing: false };
        }
    }
}
