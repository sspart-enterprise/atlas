# 0063. The Web App Is Built on @sspart/ui

**Date:** 2026-12-28
**Status:** Accepted. Amends the icon and chart parts of [ADR 0030](0030-budget-what-a-visit-downloads.md) and [ADR 0031](0031-every-page-light.md).

## Context

Atlas had its own UI layer: a MUI theme, buttons, dialogs, menus, tables, empty states, toasts, an app shell, an icon font and a chart library. SSPART's other apps share `@sspart/ui`. Keeping both meant building and fixing everything twice, and contributors to the open-source Atlas would have had two systems to learn.

## Decision

- Components, theme, icons and charts come from `@sspart/ui`. Atlas's own layer, the Material Symbols font, `@mui/icons-material` and recharts are gone.
- From MUI, web source imports only `Box` and types. An ESLint rule enforces it.
- Something generic that is missing is added to sspart-lib. Atlas features with no generic form (terminal, diff viewer, run events, kanban, workflow canvas) stay here, built from library parts.
- Atlas keeps its name, logo and blue brand colour, and its status, label and agent colours.
- Atlas keeps a visible focus ring, which the library leaves out, for WCAG 2.4.7.
- The workflow canvas stays on `@xyflow/react`. The library's `SspartFlow` has no pass and fail outputs, live run status, routed lanes or drag-in.
- Parts a first visit doesn't show load when they are first shown: the label editor, the re-clone and start-session dialogs, and a project's Tasks tab.
- Task and sub-task lists are `SspartTable`: the MUI data grid on desktop, cards from the same columns on phones. It loads on its own chunk (`LazyTable`). The free data grid draws at most 100 rows, so these lists always page.

## Consequences

- On a phone, the "More" sheet is a menu drawer, and Notifications has a bottom tab. The account menu is in the top bar at every size.
- Hovering one chart on Analytics no longer marks the same day on the others.
- Startup is 213 KB gz (budget 230). No budget was raised. The budget counts what a page needs to appear, not the data grid (126 KB gz), which desktops fetch once, the first time they show a Task list. Phones never fetch it.
- "All" is gone from the Task list's rows-per-page; 100 is the most.
- A library fix needs a library release before Atlas can use it.
