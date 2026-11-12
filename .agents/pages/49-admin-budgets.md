# Admin → Budgets

**Route:** `/admin/budgets` • **Component:** `packages/web/src/pages/AdminBudgets.tsx` (dialog `BudgetDialog.tsx`, lazy) • **Slug:** `49-admin-budgets`

## Purpose
Org admins set monthly spend caps for the organisation, a project or a named person. Over a cap, new work for it waits (the dispatch gate, `services/budgets.ts`); work already running finishes. Spend is what Analytics counts: finished agent runs (agent tests out) plus finished terminal sessions, over the calendar month in the org's scheduling timezone. The 80% / 100% alert for the org budget links here.

## States
- **Loading** — spinner until `GET /auth/me` and `GET /budgets` resolve
- **Member** — Not found (the hub is org-admin only; the API answers 403)
- **Empty** — `EmptyState` "No budgets yet" / "Spend is not capped. Set an org, project or person budget to stop new work at a monthly limit." with **Add budget**
- **Loaded** — one row per budget: Organisation first, then projects, then people

## UI elements
- `PageHeader` — icon `target`, **Budgets**, "Monthly spend caps. Over a cap, new work waits; running work finishes." Action **Add budget** (contained, primary).
- **Table** (`aria-label="Budgets"`): **For** (`Organisation` · `Project · <name>` · `User · <display name>`) · **Monthly budget** (mono) · **Spent this month** (mono, `$X.XX · N%`; a chip **Over budget** when spent ≥ cap) · a determinate `LinearProgress` capped at 100 (red when over) · **Edit** / **Remove**.
- **Remove** → `PUT /budgets {scope, scope_id, monthly_usd: null}`, toast "Budget removed"; on failure, toast "Could not remove the budget" with the API error.

## Modals / drawers
- **BudgetDialog** (lazy, mounted only while open) — title **Add budget** / **Edit budget**. **For** select (Organisation / Project / User; locked when editing), then a **Project** (`useProjects`) or **User** (`useAdminUsers`) select, and **Monthly budget (USD)** (number). **Save** is disabled until the amount is a positive number and a target is picked → `PUT /budgets`, toast "Budget saved". An API refusal (unknown project/user 404, 400) shows in an `Alert` in the dialog.

## Hooks used
- `useCurrentUser`, `useBudgets` (`['budgets']`), `useSetBudget`, `useProjects`, `useAdminUsers` (`hooks/useBudgets.ts`, `hooks/useTeam.ts`). Mutations invalidate `['budgets']` and `['workflow-queue']` (a change can hold or release queued work).

## API endpoints touched
- `GET /api/budgets`, `PUT /api/budgets`, `GET /api/projects`, `GET /api/admin/users`

## Permissions / guards
- Org admins only (`org_admin` in `services/authz-routes.ts`). A project admin sets their own project's budget on Project → Setup (`ProjectBudgetCard`); the org budget still caps it.

## Edge cases / quirks
- Saving a budget replaces its row, which re-arms both alert thresholds; a save with the same amount changes nothing and writes no audit row. Every real change audits `budget.update {scope, from, to}` (target `budget`, id = project/user id or `org`).
- A month can close above its cap by whatever was running when the cap was crossed.

## Connectivity
- **Pages**: [Admin hub](47-admin-hub.md), [Project Detail → Setup](03-project-detail.md) (`ProjectBudgetCard`), [Queue](13-queue.md) (over-budget wait reason), [Admin → Audit log](41-admin-audit.md), [Analytics](30-analytics.md) (the same spend).
- **Entities**: `budgets` — see `data-model.md`.
