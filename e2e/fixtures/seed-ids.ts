// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Ids of the history rows `run-seed.ts` writes, for specs to open directly.
// A separate file because importing run-seed.ts would run the seed.

/** A finished PO Writer run (Run now, no project) with a transcript and a cost. */
export const SEEDED_RUN_ID = 'e2e-seed-run-po-writer';
/** A closed Terminal session on the E2E Terminal project, with its transcript. */
export const SEEDED_CLOSED_SESSION_ID = 'e2e-seed-session-closed';
/** A paused Terminal session on a real worktree, so Stop opens its review modal. */
export const SEEDED_PAUSED_SESSION_ID = 'e2e-seed-session-paused';
/**
 * The run and closed session are dated this far back: outside every Analytics
 * window (the longest is 12 trailing months), so analytics-base-seed.spec.ts
 * still reads every card empty.
 */
export const SEEDED_HISTORY_AGE_DAYS = 730;
