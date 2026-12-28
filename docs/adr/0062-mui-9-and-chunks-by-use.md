# 0062. MUI 9, and Startup Chunks by Use

**Date:** 2026-12-28
**Status:** Accepted. Amends the bundle budgets of [ADR 0030](0030-budget-what-a-visit-downloads.md) and [ADR 0033](0033-enterprise-shell-bundle-budgets.md).

## Context

Atlas is moving onto `@sspart/ui`, which needs MUI 9 and `@xyflow/react` 13. MUI 9 made the grouped MUI chunks larger, and four pages went over budget.

The groups put every MUI component and icon that any page used into chunks loaded at startup. The startup budget counted chunks by name, so it missed the ones with other names: main measured 222 KB but loaded 241 KB.

## Decision

- MUI 9 and `@xyflow/react` 13, with no redesign.
- `mui-core` holds only what every page draws. Other MUI components and all icons go with the pages that use them.
- The startup budget counts the files `index.html` loads. The limit stays at 230 KB.
- The `mui-form`, `mui-feedback` and `mui-icons` budgets are gone with their chunks.

## Consequences

- Startup is 197 KB gz, from 241 KB. Every page's first visit is smaller.
- There are more, smaller files. A page's first visit makes more requests, which HTTP/2 sends together.
- A new icon no longer adds to startup, so the constraint in ADR 0047 decision 23 no longer applies.
