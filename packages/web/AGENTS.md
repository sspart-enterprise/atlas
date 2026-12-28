# @atlas/web — AI Rules

## Responsibility

React 19 + Vite SPA on port 4000 (dev) / 5000 (prod). Owns:
- All UI components, built from `@sspart/ui`
- 40 page routes + a catch-all (React Router v7) — `App.tsx` is the inventory, mirrored in `.agents/routes-map.md`
- Data fetching (TanStack Query + typed fetch client)
- SSE subscription (EventSource)
- Atlas's own colours (brand, status, labels) on top of the `@sspart/ui` theme

---

## File Structure Rules

```
src/
├── main.tsx            → Entry. AtlasTheme (SspartThemeProvider) + App.
├── App.tsx             → BrowserRouter + Routes. No logic here.
├── theme/
│   ├── AtlasTheme.tsx  → SspartThemeProvider with Atlas's brand colour
│   ├── colors.ts       → COLOR: the theme's colours as CSS variables
│   ├── tokens.ts       → Status, label and chart colours; motion; phone shell sizes
│   └── icons.ts        → iconFor(name): stored icon names → SspartIcon
├── components/         → Shared components used across pages (shell/AppShell, PageHeader, StatusChip, etc.)
├── pages/              → One file (or folder) per route. Page-level only.
├── hooks/              → Custom hooks. All data fetching lives here.
│   ├── useAgents.ts   → wraps TanStack Query for GET /api/agents
│   └── useSSE.ts       → EventSource wrapper for /api/events
└── api/
    └── api.ts          → Typed fetch wrapper. ALL API calls go through here.
```

## UI Rules

### ✅ Always use sx prop with theme tokens
```tsx
// Good
<Box sx={{ p: 4, background: 'background.paper', borderRadius: 2 }} />
<Box sx={{ color: 'primary.main', borderColor: 'divider' }} />

// Colours and motion:
import { MOTION } from '@/theme/tokens';
import { COLOR } from '@/theme/colors';
<Box sx={{ background: COLOR.bg.surface, transition: `all ${MOTION.hover}ms ease` }} />
```

### ❌ Never hardcode values
```tsx
// Wrong — these will break if theme changes
<Box sx={{ background: '#1A2A3A', color: '#007AC9', padding: '16px' }} />
<div style={{ display: 'flex', gap: '8px' }} />
```

### Component rules
- Components come from `@sspart/ui/<entry>`: `SspartText`, `SspartStack`, `SspartCard`, `SspartButton`, `SspartTextField`, `SspartDialog`, `SspartSimpleTable`… A list that needs phone cards uses `SspartTable` through `components/LazyTable.tsx`, at most 100 rows a page (the data grid draws no more). From MUI, only `Box` and types; ESLint enforces it (ADR 0063).
- Something generic that is missing goes into sspart-lib, not into `components/`.
- No raw `<div>`, `<span>`, `<p>` — use `<Box component="div">` only when the library has no equivalent
- Icons are `<SspartIcon name="…" />` from `@sspart/ui/icon`; buttons are `SspartButton` and `SspartIconButton`. An icon name that comes from data (agent glyph, rule icon) goes through `iconFor(name)` in `src/theme/icons.ts`; add new stored names there.
- The only allowed library stylesheet is `@xyflow/react/dist/base.css`, imported once in `pages/workflows/WorkflowCanvas.tsx` (lazy workflow routes only). Theme the canvas with `sx` + tokens on its wrapper; never import `@xyflow/react/dist/style.css`.

## Data Fetching Pattern

```tsx
// hooks/useAgents.ts
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/api.js';
import type { IAgent } from '@atlas/shared';

export function useAgents() {
  return useQuery<IAgent[]>({
    queryKey: ['agents'],
    queryFn: () => api.agents.list(),
  });
}

// In component:
function AgentsList() {
  const { data: agents, isLoading } = useAgents();
  // ...
}
```

- All API calls go through `api/api.ts` — never `fetch('/api/...')` directly in components
- Loading states use `<SspartSkeleton>` (`@sspart/ui/loading`)
- Error states use `<SspartAlert tone="error">`; a failed query uses `<RetryAlert>` (`components/ApiErrorAlert.tsx`)

## Status Display Rules

```tsx
import { getValidNextStatuses, getStatusLabel } from '@atlas/shared';

// Show ONLY valid next statuses — HIDE invalid ones (don't disable/grey them out)
const validNext = getValidNextStatuses(issueType, currentStatus);
<SspartMenu items={validNext.map((status) => ({ label: getStatusLabel(status), onClick: () => transition(status) }))} … />
```

## Page Header Action Area

Top-right of every page follows this 4-tier hierarchy:

- **Primary** — filled `<SspartButton>` for "+ create new X" (Projects, Issues, Epics, Agents, Credentials).
- **Operational** — `<SspartButton variant="secondary">` for utilities (Pause, Mark All Read, Notification Settings).
- **Mode** — `<ViewModeToggle>` / `<ViewToggle>` or `Filters/Query` toggle.
- **Overflow** — `<SspartRowMenu>` (rightmost).

Conformance notes:
- Pages with no create-at-this-level may show only the kebab (e.g., Project detail).
- Pages that are pure dashboards/monitors may show only operational buttons (e.g., Queue, Notifications).
- Issue-detail pages have no header actions — editing happens inline on the title.

## Page Subtitle Pattern

Under the H1, choose one of 3 buckets:

- **Hero** — only Dashboard. Large mixed-color phrase, ~48px.
- **Counter strip** — only Queue. Mono dots of live stats (`running 0× · queued 2× · …`).
- **Metadata** — everywhere else. Small slate60 text, may include inline mono spans for IDs/counts.

Do not invent a new subtitle shape (no status pills, no bold-keyword paragraphs as a separate variant).

## Typography Rules

- Page title: `PageHeader`, or `PAGE_TITLE_SX` on an `h1`
- Everything else: `<SspartText variant="h4" | "body1" | "body2" | "caption">`; `as` sets the element, `tone` the colour
- IDs and paths: `sx={{ fontFamily: '"JetBrains Mono", monospace' }}`
- Sentence case everywhere; no uppercase labels

## Accessibility Rules

- One `h1` per page: `PageHeader`, `PAGE_TITLE_SX` with `variant="h1"`, or `SspartEmptyState titleAs="h1"` when the empty state is the whole page. A page with no visible title gets a `VISUALLY_HIDDEN` `h1`.
- `SspartIconButton` takes a `label`. `SspartTooltip` replaces its child's accessible name; pass `describe` when the child already has one.
- Every input has a label: `label=`, or `aria-label` when the visible label is a separate text (`FormRow` does not associate one).
- An element with an `onClick` that is not a button or link spreads `keyActivate(fn)` (`utils/keyActivate.ts`) for a role, a tab stop and Enter/Space. A clickable table row keeps its row role and puts a real link in a cell.
- Streamed output is `role="log"` with an `aria-label`. Never remove the focus ring: no `outline: 'none'` on `:focus-visible` (`AtlasTheme` keeps one, which `@sspart/ui` does not draw: WCAG 2.4.7).

## Component Naming

- Page components: `Dashboard.tsx`, `AgentsLibrary.tsx` (PascalCase)
- Shared components: `AgentCard.tsx`, `StatusChip.tsx`, `IssueRow.tsx`
- Hooks: `useAgents.ts`, `useSSE.ts`, `useEpics.ts`
- All use named exports (no default exports)

## What NOT to Do

- No direct DB access (web never imports from @atlas/api)
- No fetch('/api/...') outside api/api.ts
- No hardcoded colors, spacing, or motion values
- No Tailwind, no CSS modules, no styled-components
- No `console.log` (use browser dev tools; remove before committing)
- No `any` type without a comment explaining why

## Page titles

- List and settings pages render their top with `<PageHeader>` (`components/PageHeader.tsx`): icon + title (`h1`), one subtitle, actions on the right. On phones the actions stay on the title's row (the title wraps between words beside them) and the subtitle runs full width below; actions only drop to their own line when they can't fit next to the title's longest word — keep phone actions compact (icon buttons, short labels) so they don't. Detail pages that lay out their own header still use `PAGE_TITLE_SX` on an `h1` — one title size everywhere; never hand-roll `fontSize` on a page title.
- Breadcrumbs (`components/Breadcrumb.tsx`, `Parent › Page`) only on pages with a parent: sub-pages (MCP Tools, Credentials, New task) and detail pages. Top-level pages have none — the sidebar already says where you are. No "Back" buttons alongside or instead of a breadcrumb.
- A page's title starts with `<PageTitleIcon name="…" />` (`components/PageTitleIcon.tsx`), using the same icon as the page's sidebar entry (`components/shell/AppShell.tsx`). Pages without a nav entry pick the closest glyph (Credentials `key`, Fleet performance `speed`). Detail pages titled with an entity's name (an agent, a workflow) keep that entity's own glyph instead.

## Page weight (ADR 0031)

- `useAgents()` returns agents **without** `prompt_md`; use `useAgentsWithPrompts()` only where the prompt is read (Agents page, Search). Type list props as `AgentSummary` (`api/types.ts`) so either fits.
- Tabs other than the default, and dialogs, load lazily (`lazyNamed` / `React.lazy` + `Suspense`); render dialogs only while open.
- A list that can grow with the workspace renders a page at a time on phones (`components/ShowMore.tsx`) or uses `PageFooter`.
- Don't fetch for a closed dialog: pass `enabled` (e.g. `useIssues({ ..., enabled: open })`).
- `pnpm -F @atlas/web bundle:check` prices every route's first visit; keep a route under 290 KB gz unless it is listed with a reason in `scripts/check-bundle-budget.mjs`.
- A form that validates with a shared zod schema (`schemas` chunk, ~31 KB gz) lives in a dialog loaded lazily, so a page that only opens it does not pay for zod on its first visit (Reminders, Workflows).
- A small module that a named vendor chunk (`codeSplitting.groups` / `vendorChunk` in `vite.config.ts`) and another chunk both use folds into the vendor chunk unless it is named too: the workflow canvas once downloaded a whole chart library for `use-sync-external-store`. Name such modules (`react-vendor`) and check the canvas routes in `bundle:check`.

