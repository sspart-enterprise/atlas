// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
/**
 * Normalise a timestamp column to an ISO string.
 *
 * The Kysely column types declare `string`, but node-postgres parses
 * `timestamptz` into a `Date` before Kysely ever sees it — so these values
 * arrive as Dates at runtime and string operations on them throw. Callers
 * that sort, compare or return timestamps normalise them here.
 */
export function iso(value: unknown): string | null {
    if (value === null || value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    return String(value);
}

/** `iso` for a column that is never null (NOT NULL, or filtered `IS NOT NULL`). */
export function isoAt(value: unknown): string {
    return value instanceof Date ? value.toISOString() : String(value);
}
