# Analytics — Project

**Route:** `/analytics/project/:projectId`  •  **Component:** `packages/web/src/pages/AnalyticsProject.tsx`

## Purpose
All-time cost for one project, broken down by item kind (`task` / `sub_task`) and rolled up per Task.

## States
- No id in the URL: "No project id in the URL." (`:76`).
- Loading: three `<Skeleton>` blocks (`:86`).
- Error: `Failed to load project analytics: <message>` — the real error text, not a generic line (`:96`).
- No Tasks with cost: "No tasks with cost data yet." — also when Tasks exist but none has spent anything (it used to draw a ladder of $0.00 bars).
- Populated: totals header → by-kind pie → top-Tasks bars → optional paged Task table.

## UI elements

**Header** — `Breadcrumb` `Analytics › <project>` and the project name as the page `h1` (`PAGE_TITLE_SX`, `analytics` glyph), then all-time totals (cost, tokens, `N tasks`, run and terminal-session counts). Drawn in `_chrome.tsx` `Hero`, a plain white card with a `slate10` border like every other card (it was an always-dark gradient, then a tinted band); its four `MetricMarquee`s share one indigo left rule (`brandBlue`). `AnalyticsTask` uses the same Hero.

**By kind** — pie over `data.byKind`, filtered to `total_cost_usd > 0` so zero-cost kinds don't render a 0° slice (`:106`).

**Top tasks by total cost** — horizontal bars in the one indigo accent (`brandBlue`, no gradient) (each with `N runs · N sub-tasks`) over `data.topTasks` (top 25 Tasks from the summary endpoint), scaled to the max in the set; row → `/analytics/task/:taskId`.
- Caption: `Showing top N of {task_count} tasks — sorted by descendant-rolled cost.` (`:363`)
- **View all {task_count} tasks** (`:513`) → flips `showAll`, which is what `enabled` on the paged query keys off. Nothing is fetched until the Owner asks.

**Paged Task table** (only when `showAll`; row → `/analytics/task/:taskId`)
- **Rows-per-page** select (25 / 50 / 100, labelled by its "Rows per page" caption) — changing it resets `page` to 1, so the Owner can't land on an out-of-range page.
- On a phone the table shows Title, Runs and Total cost; Descendants and Last run return from `sm` up (`PHONE_HIDDEN`), so cost is never behind a sideways scroll.
- **Pagination** (`:663`) — `count` = `ceil(total / limit)`, floored at 1.
- Sub-caption names the page and the total (`:525`).

## Modals / drawers
None.

## Hooks used
- `useQuery(['analytics-project', projectId])` → `api.analytics.project(id)`; `staleTime: 30_000`, `enabled` only with an id.
- `useQuery(['analytics-project-tasks', projectId, page, limit])` → `api.analytics.projectTasks(...)`; `enabled` only once `showAll` is true, `placeholderData: keepPreviousData` so paging doesn't flash a skeleton.

## API endpoints touched
- `GET /api/analytics/project/:projectId` — totals, `byKind`, top 25 Tasks (`topTasks`), `task_count`
- `GET /api/analytics/project/:projectId/tasks?page&limit` — the full paged Task list

## Permissions / guards
- Auth: post-onboarding only. Read-only.

## Edge cases / quirks
- **All-time here, current-month on `/analytics`.** These two pages are *supposed* to disagree, and they reconcile: during the sweep this page's `$8.12` = completed runs `$7.5030` + closed terminal sessions `$0.6428`, while the Dashboard's September figure was `$2.28`. Read [`30-analytics.md`](30-analytics.md) before treating a difference as a bug. Since 2026-10-30 both count every finished run and session (errored and cancelled too).
- Task bars are **descendant-rolled** — a Task's number includes its sub-tasks' cost, so bars will not sum to the project total.
- `paged.data?.total ?? data.task_count` is the fallback used in both the caption and the page count, so the first render (before the paged query resolves) still shows a sane total.

## Related pages
- [`30-analytics.md`](30-analytics.md) — workspace roll-up
- [`32-analytics-task.md`](32-analytics-task.md) — next drill-down
- [`03-project-detail.md`](03-project-detail.md)

## Coming soon on this page
- None.

## Whose work (ADR 0058)

- The item counts and the Tasks table (`/project/:id/tasks`) list only Tasks in the viewer's work scope, not other members' Tasks at $0: a member sees their own Tasks and runs plus every project they (or anyone below them in the reporting line) are project admin of; project and org admins see the whole project / everything. The page has no control for it; the API scopes the rows.
