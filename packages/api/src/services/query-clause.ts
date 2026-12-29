// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
/**
 * True when a member's query clause, wrapped in parentheses and ANDed onto a
 * source's scope, stays inside it: it never closes a parenthesis it didn't
 * open and ends with none open and no quote open. Parentheses inside quoted
 * strings don't count, nor inside WIQL's [bracketed] field names; JQL's
 * brackets (`cf[10000]`, `issue.property["k"]`) hold real quotes, so there
 * they are ordinary characters. `escape` is how the dialect
 * escapes a quote: WIQL doubles it ('' closes and reopens, which nets out);
 * JQL backslash-escapes it, and a backslash outside quotes is refused, since
 * whether Jira reads `\(` as a parenthesis is not ours to guess.
 */
export function balancedClause(clause: string, escape: 'double' | 'backslash'): boolean {
    let depth = 0;
    let quote: string | null = null;
    let bracket = false;
    let escaped = false;
    for (const ch of clause) {
        if (escaped) escaped = false;
        else if (quote) {
            if (escape === 'backslash' && ch === '\\') escaped = true;
            else if (ch === quote) quote = null;
        } else if (bracket) {
            if (ch === ']') bracket = false;
        } else if (ch === "'" || ch === '"') quote = ch;
        else if (ch === '[' && escape === 'double') bracket = true;
        else if (ch === '\\' && escape === 'backslash') return false;
        else if (ch === '(') depth++;
        else if (ch === ')' && --depth < 0) return false;
    }
    return depth === 0 && quote === null && !bracket;
}
