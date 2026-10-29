# 0033. Bundle Budgets for the Enterprise Shell

**Date:** 2026-10-29
**Status:** Accepted — amends the route and MUI budgets set in 0031

## Context

Atlas Enterprise (ADR 0032) put a signed-in shell in front of every page: `AuthGate`, the sidenav `UserMenu` (MUI `Menu`), `LicenseBanner` (MUI `Alert`) and the session-aware queries behind them. They load on every route, so they raised every route's first visit.

On the merge of PR #107, `pnpm -F @atlas/web bundle:check` failed on two budgets:
- `src/pages/FleetPerformance.tsx` first visit: 369.2 KB gz against 365 KB. The page's own code is about 9 KB; the rest is startup (245 KB) plus recharts (114 KB).
- The `mui-core` chunk: 90.2 KB gz against 90 KB.

The other chart routes still fit their budgets (`Analytics.tsx` 365, `AnalyticsProject.tsx` and `AnalyticsTask.tsx` 375), and so does the 230 KB startup budget.

We lazy-loaded `ShortcutsDialog`, which only opens on `?`. That saved 0.6 KB, because other startup code also uses MUI's `Dialog`. Splitting the shell further would mean lazy auth chrome, which has to render on first paint anyway, so it would only move bytes rather than remove them.

## Decision

1. Raise the FleetPerformance route budget from 365 to **375 KB gz**, the same as the other recharts routes (measured 368.6 KB).
2. Raise the `mui-core` chunk budget from 90 to **92 KB gz** (measured 90.2 KB).
3. Keep every other budget, including the 290 KB default route budget and the 230 KB startup budget.

## Consequences

- `pnpm gate` passes again with no change to what users download, apart from the 0.6 KB saved by the lazy `ShortcutsDialog`.
- FleetPerformance has about 6 KB of headroom and mui-core about 1.8 KB. The next shell addition should be weighed against them, not just absorbed.
- The startup budget remains the real guard on what every page pays.
