# Wave 5b — Evals in the Product Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show Atlas's golden-set scorecards, with the versions each one measured, on the Fleet performance page, instead of only in files under `evals/results/`.

**Architecture:** `pnpm eval:score` already computes the scorecard and writes a Markdown and a JSON file. It now also saves the same numbers as one row in a new `eval_scorecards` table, stamped with the Atlas version, the catalog version of each agent, and the models, efforts and prompt versions the runs actually used. Two read-only, org-admin endpoints list and open scorecards; a lazy section at the bottom of Fleet performance renders them as a dated table. Running the golden set stays a CLI job.

**Tech Stack:** Knex migration, Kysely, Fastify, tsx script, React + MUI, Vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 5, item 3). Background: `evals/README.md`, `docs/adr/0023-agent-tests-are-a-product-surface.md`.

## Shared changes (approving this plan approves these)

None. The response types are declared in `packages/web/src/api/types.ts` and in the API service, the way `FleetPerformance` already is.

## Decisions made here (change any)

1. **Stored, not computed on demand.** A scorecard is a snapshot of a deliberate, paid run: it must keep reading the same after the runs are deleted, the agents are upgraded or the fixtures change. On-demand scoring would also need `evals/golden/` on the server and could not say which version a number was measured on.
2. **Triggering stays CLI-only.** `eval:run --execute` needs the sandbox repos and a project wired to them, costs $5–12 and 30–60 minutes per fixture ($129 for the full set on v4), and must not be interrupted by an API restart. A button would put that one click away from every org admin on installs that have no sandbox. Customers who want paid evals on their own fixtures already have the Workflow evals tab (`WorkflowEvalsTab.tsx`), with its own cost warning.
3. **Org admins only** may read scorecards, the same rule as `GET /api/agents/performance` (they aggregate every project's runs and show cost).
4. **The section renders nothing when no scorecard exists**, like `RunTracePanel` for a run with no trace. Most customer installs will never run the golden set; an empty box would read as "evals ran and found nothing".
5. **No `pass@1` on the page.** ADR 0023 and the Fleet performance page rule out a bare first-attempt rate ("no pass rate appears anywhere"); it stays in the Markdown scorecard for people who read it with the README's caveats. The page shows steps, loops, escalations, gate catches and cost.
6. **The trend is a dated table, not a chart.** Scorecards differ in scope (a 3-fixture slice, a full 12): a line through unlike points would mislead. Each row states how many runs it covers.
7. **History can be imported.** `eval:score -- --import <file.json>` loads an existing `evals/results/*.json` so the table starts with the v1 and v4 runs that cost about $250 to produce. Imported rows carry no version stamp and say so.
8. **Honesty line, shown above the table, exact copy:** "Atlas's own golden set: 12 fixture Tasks run through the delivery workflow on sandbox repos. The numbers are comparable across Atlas versions and models. They are not a public benchmark."

## Global Constraints

- Branch: `feat/wave-5-evals-in-product`. One commit per task.
- Waves 0–4 have landed. Line numbers below were read on `a3c8504` (2026-11-10); find the named symbol with grep before editing.
- Do not edit `packages/shared/` (protected). Nothing here needs it.
- Migrations are append-only: use the next free number (written `NNN`).
- Every `/api` route gets one rule in `services/authz-routes.ts`; `routes/auth-matrix.test.ts` must pass.
- Fleet performance has about 6 KB of bundle headroom (ADR 0033: 375 KB gz). The new section is a lazy chunk and must not add a static import to `FleetPerformance.tsx` beyond `lazyNamed`. `pnpm -F @atlas/web bundle:check` must pass with no budget raised.
- Scoring maths does not change: `scoreAgents`, `checkExpectation` and the Markdown renderer keep their output.
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does.
- `.agents/` docs change in the same commit as the behaviour they describe.
- Tests: only the changed files' tests plus the one e2e spec named. API tests need `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave5b_test`. e2e runs one at a time; never kill processes by port or name.
- Do not run `pnpm eval:run -- --execute` as part of this work: it spends real money.
- Never stage `evals/results/*.json`, `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Review Focus

1. An imported pre-fixture scorecard (no `fixtures_checked`, no `gate_skipped` in its totals): the row shows `—` for Fixtures, never "0 of 0 met" (Task 1 test c, Task 3 test c).
2. A scorecard whose runs opened no PR: Cost per PR is `—`, not `Infinity` or `NaN` (Task 1 test b, Task 3 test c).
3. The same JSON imported twice, or `eval:score` re-run within the same second with the same label: one row (Task 1 test d).
4. `eval:score` against a database without the new table: the two files are still written, the error names the missing migration, exit code 1 (Task 2 test c).
5. An agent that was scored and has since been deleted or left the catalog: its row still renders with its id and `—` for the catalog version (Task 1 test a, Task 3 test b).

---

### Task 1: Store scorecards

**Files:**
- Create: `packages/api/src/db/migrations/NNN_eval_scorecards.ts`, `packages/api/src/services/eval-scorecards.ts`
- Modify: `packages/api/src/db/types.ts`
- Test: `packages/api/src/services/eval-scorecards.integration.test.ts`
- Docs: `.agents/data-model.md` (new entity), `.agents/api-surface.md` (migrations index, services index)

**Interfaces:**
- Consumes: `AgentScore` from `services/agent-scorecard.ts`; `readCatalogLock()` from `marketplace/catalog-lock.ts`; `ATLAS_VERSION` from `config.ts`.
- Produces, in `eval-scorecards.ts`:

```ts
export interface EvalTotals {
    runs: number;
    dispatches: number;
    cost_usd: number;
    wall_clock_s: number;
    gate_results: number;
    gate_failures: number;
    /** null where the scorecard predates the field (an import). */
    gate_skipped: number | null;
    fixtures_checked: number | null;
    fixtures_failed: number | null;
    /** Runs that opened at least one PR; computed here from `runs[].pr_urls`. */
    runs_with_pr: number;
}
export interface EvalRunRow {
    id: string;
    item_id: string | null;
    status: string;
    fixture: { fixture_id: string; passed: boolean; failures: string[] } | null;
    dispatches: number;
    cost_usd: number;
    wall_clock_s: number;
    loop_count: number;
    pr_urls: string[];
    gates: Array<{ script_id: string; verdict: string }>;
}
export interface EvalAgentVersions {
    /** From catalog.lock.json at scoring time; null for an agent not in the catalog, and on imports. */
    catalog_version: number | null;
    catalog_hash: string | null;
    /** What the scored runs themselves recorded. */
    prompt_versions: number[];
    models: string[];
    efforts: string[];
}
export interface EvalScorecardSummary {
    id: string;
    label: string;
    generated_at: string;
    /** null on an import: the file does not say. */
    atlas_version: string | null;
    source: 'score' | 'import';
    totals: EvalTotals;
}
export interface EvalScorecard extends EvalScorecardSummary {
    agents: AgentScore[];
    runs: EvalRunRow[];
    versions: Record<string, EvalAgentVersions>;
}
export interface SaveScorecardInput {
    label: string;
    generated_at: string;
    source: 'score' | 'import';
    scope: unknown;
    totals: Record<string, number>;
    agents: AgentScore[];
    runs: Array<Record<string, unknown>>;
    /** agent_id → prompt versions seen in the scored steps; omitted on import. */
    prompt_versions?: Record<string, number[]>;
}
export function saveScorecard(input: SaveScorecardInput): Promise<string>;      // returns the row id; the existing id when (generated_at, label) already exists
export function listScorecards(limit?: number): Promise<EvalScorecardSummary[]>; // newest first, default 50
export function getScorecard(id: string): Promise<EvalScorecard | null>;
```

Migration (exact):

```sql
CREATE TABLE eval_scorecards (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    label text NOT NULL DEFAULT '',
    generated_at timestamptz NOT NULL,
    atlas_version text,
    source text NOT NULL CHECK (source IN ('score', 'import')),
    scope jsonb NOT NULL,
    totals jsonb NOT NULL,
    agents jsonb NOT NULL,
    runs jsonb NOT NULL,
    versions jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT eval_scorecards_once UNIQUE (generated_at, label)
);
```

`down`: `DROP TABLE eval_scorecards`.

`saveScorecard` rules: `atlas_version` is `ATLAS_VERSION` for `source: 'score'`, null for `'import'`. `versions[agent_id]` is built for every agent in `input.agents`: catalog fields from `readCatalogLock()[agent_id]` on `'score'` (null when absent, and always null on `'import'`), `models` and `efforts` from the keys of that agent's `models` / `efforts`, `prompt_versions` from `input.prompt_versions?.[agent_id] ?? []` sorted ascending. `totals` is normalised to `EvalTotals`: a missing `gate_skipped`, `fixtures_checked` or `fixtures_failed` becomes null; `runs_with_pr` counts runs whose `pr_urls` is a non-empty array. `runs` keeps only the `EvalRunRow` fields (`park_reason`, `workflow_id`, timestamps and `project_id` are dropped: the page does not show them).

- [ ] **Step 1: Write the failing tests:**

```ts
const agent = (id: string): AgentScore => ({ agent_id: id, steps: 4, dispatches: 6, pass_at_1: 2, loops: 2, escalations: 1, gate_catch: 1,
    cost_usd: 3.2, input_tokens: 10, output_tokens: 5, cache_read_tokens: 90, cache_creation_tokens: 0, wall_clock_s: 120,
    models: { 'claude-opus-4-7': 6 }, efforts: { high: 6 } });
const base: SaveScorecardInput = { label: 'v5', generated_at: '2026-11-10T10:00:00.000Z', source: 'score', scope: {},
    totals: { runs: 2, dispatches: 12, cost_usd: 6.4, wall_clock_s: 240, gate_results: 4, gate_failures: 1, gate_skipped: 1, fixtures_checked: 2, fixtures_failed: 1 },
    agents: [agent('agent-coder'), agent('agent-gone')],
    runs: [{ id: 'r1', item_id: 'ATL-1', status: 'completed', fixture: { fixture_id: 'docs-only', passed: true, failures: [] }, dispatches: 6, cost_usd: 3.2, wall_clock_s: 120, loop_count: 0, pr_urls: ['https://x/pr/1'], gates: [], park_reason: 'secret-ish prose' },
           { id: 'r2', item_id: 'ATL-2', status: 'waiting_for_owner', fixture: null, dispatches: 6, cost_usd: 3.2, wall_clock_s: 120, loop_count: 1, pr_urls: [], gates: [] }],
    prompt_versions: { 'agent-coder': [4, 3] } };

it('a) stamps Atlas, catalog and measured versions per agent', async () => {
    const card = await getScorecard(await saveScorecard(base));
    expect(card?.atlas_version).toBe(ATLAS_VERSION);
    expect(card?.versions['agent-coder']).toEqual({ catalog_version: readCatalogLock()['agent-coder']?.version ?? null,
        catalog_hash: readCatalogLock()['agent-coder']?.hash ?? null, prompt_versions: [3, 4], models: ['claude-opus-4-7'], efforts: ['high'] });
    expect(card?.versions['agent-gone']).toMatchObject({ catalog_version: null, catalog_hash: null, prompt_versions: [] });
});
it('b) counts runs with a PR and drops fields the page does not show', async () => {
    const card = await getScorecard(await saveScorecard(base));
    expect(card?.totals.runs_with_pr).toBe(1);
    expect(JSON.stringify(card?.runs)).not.toContain('secret-ish prose');
    const none = await getScorecard(await saveScorecard({ ...base, label: 'no-pr', runs: [base.runs[1] as Record<string, unknown>] }));
    expect(none?.totals.runs_with_pr).toBe(0);
});
it('c) an import has no version stamp and nulls for totals its file lacks', async () => {
    const old = { runs: 3, dispatches: 38, cost_usd: 17.26, wall_clock_s: 4524, gate_results: 0, gate_failures: 0 };
    const { prompt_versions: _unused, ...noVersions } = base;
    const card = await getScorecard(await saveScorecard({ ...noVersions, label: 'baseline-pre-v1', source: 'import', totals: old }));
    expect(card).toMatchObject({ atlas_version: null, source: 'import' });
    expect(card?.totals).toMatchObject({ gate_skipped: null, fixtures_checked: null, fixtures_failed: null });
    expect(card?.versions['agent-coder']).toMatchObject({ catalog_version: null, models: ['claude-opus-4-7'] });
});
it('d) the same (generated_at, label) saves once', async () => {
    const id = await saveScorecard(base);
    expect(await saveScorecard(base)).toBe(id);
    expect(await listScorecards()).toHaveLength(1);
});
it('e) lists newest first, without the agents and runs blobs', async () => {
    await saveScorecard(base);
    await saveScorecard({ ...base, label: 'later', generated_at: '2026-11-11T10:00:00.000Z' });
    const list = await listScorecards();
    expect(list.map((s) => s.label)).toEqual(['later', 'v5']);
    expect(list[0]).not.toHaveProperty('agents');
    expect(list[0]).not.toHaveProperty('runs');
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/eval-scorecards.integration.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Write the migration, the `db/types.ts` table and the service.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Update the two docs.
- [ ] **Step 6:** Commit: `feat(api): eval_scorecards table and service`.

---

### Task 2: `eval:score` saves to the database, and can import a results file

**Files:**
- Modify: `packages/api/src/scripts/eval-score.ts`, `packages/api/src/routes/workflows.ts` (the comment above the workflow-evals routes, ~line 299), `evals/README.md` ("Output" section and the commands block)
- Test: `packages/api/src/scripts/eval-score.test.ts` (extend if it exists, create otherwise)

**Interfaces:**
- Consumes: `saveScorecard`, `SaveScorecardInput` (Task 1); `RoutedStep.prompt_version` from `agent-scorecard.ts`.
- Produces, exported from `eval-score.ts` so they can be tested without running `main`:
  - `promptVersionsByAgent(routed: RoutedStep[]): Record<string, number[]>` — distinct non-null `prompt_version` per `agent_id`.
  - `importInput(file: { generated_at: string; scope?: unknown; totals: Record<string, number>; agents: AgentScore[]; runs: Array<Record<string, unknown>> }, label: string): SaveScorecardInput` — `source: 'import'`, no `prompt_versions`.
  - `labelFromFile(path: string): string` — the file name without `.json` and without a leading ISO-like stamp and dash (`2026-09-24T12-13-49-520Z-v4-full-12.json` → `v4-full-12`; a name that is only a stamp → `''`).
- New flags: `--no-save` (files only, as before) and `--import <file.json>` (save that file as a scorecard and exit; scores nothing, writes no files). Update the `--help` line: `usage: eval-score [--since ISO] [--project ID] [--run ID]... [--out DIR] [--label NAME] [--no-save] | --import FILE.json`.
- `main()` must only run when the file is the entry point (`import.meta.url` equals the invoked script's URL), so importing it from a test does not score.

Behaviour:
- Normal run: write the two files first (unchanged), then `saveScorecard({ source: 'score', label: args.label, generated_at: <the same timestamp written into the JSON>, scope: args, totals, agents, runs: runReport, prompt_versions: promptVersionsByAgent(routed) })`, then print `  saved: Agents → Fleet performance → Golden set`.
- If the save throws: print `Could not save the scorecard to the database (is the eval_scorecards migration applied?): <message>` to stderr, keep the files, exit 1.
- Import: print `Imported <label> (<n> runs) from <file>`; a second import of the same file prints the same line and adds no row.

- [ ] **Step 1: Write the failing tests:**

```ts
it('a) promptVersionsByAgent keeps distinct versions per agent', () => {
    const step = (agent_id: string, prompt_version: number | null) => ({ agent_id, prompt_version }) as RoutedStep;
    expect(promptVersionsByAgent([step('a', 3), step('a', 3), step('a', 4), step('b', null)])).toEqual({ a: [3, 4], b: [] });
});
it('b) labelFromFile strips the timestamp', () => {
    expect(labelFromFile('/x/2026-09-24T12-13-49-520Z-v4-full-12.json')).toBe('v4-full-12');
    expect(labelFromFile('/x/2026-10-02T18-52-09-542Z.json')).toBe('');
});
it('c) importInput carries the file as an import with no prompt versions', () => {
    const input = importInput({ generated_at: '2026-09-24T12:13:49.520Z', totals: { runs: 12 }, agents: [], runs: [] }, 'v4-full-12');
    expect(input).toMatchObject({ source: 'import', label: 'v4-full-12', generated_at: '2026-09-24T12:13:49.520Z' });
    expect(input).not.toHaveProperty('prompt_versions');
});
it('d) importing the module does not start scoring', async () => {
    const exit = vi.spyOn(process, 'exit');
    await import('./eval-score.js');
    expect(exit).not.toHaveBeenCalled();
});
```

Review Focus 4 (save fails, files stay, exit 1) is checked by hand in Step 4: the script's `main` talks to a real database and the file system, and a unit test of it would mock both.

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/scripts/eval-score.test.ts`. Expected: FAIL, the three functions are not exported.
- [ ] **Step 3:** Implement the functions, the two flags, the entry-point guard and the save.
- [ ] **Step 4:** Run the tests (PASS). Then by hand, on the dev database with the migration applied: `pnpm eval:score -- --import evals/results/2026-09-24T12-13-49-520Z-v4-full-12.json` twice; expect the `Imported v4-full-12 (12 runs)` line both times and exactly one row (`select count(*) from eval_scorecards`). Then roll the migration back one step, run `pnpm eval:score -- --since 2026-01-01 --label check`, and expect the two files, the "Could not save" line and exit code 1; migrate forward again. If no JSON exists under `evals/results/` on the machine (they are gitignored), skip the import check and say so in the commit body.
- [ ] **Step 5:** Fix the comment in `routes/workflows.ts`: the Markdown scorecard is tracked and the JSON is gitignored, and scorecards are now also saved to `eval_scorecards` and shown on Fleet performance. In `evals/README.md`: add `--no-save` and `--import` to the commands block, and to "Output" add that each scoring run is also saved to the database and shown under Agents → Fleet performance → Golden set (org admins), with the versions it measured.
- [ ] **Step 6:** Commit: `feat(evals): eval:score saves scorecards to the database and imports old results`.

---

### Task 3: Endpoints and the Golden set section

**Files:**
- Create: `packages/api/src/routes/evals.ts`, `packages/web/src/pages/fleet/GoldenSetSection.tsx`, `packages/web/src/pages/fleet/GoldenSetSection.test.tsx`, `packages/web/src/hooks/useEvalScorecards.ts`
- Modify: `packages/api/src/server.ts` (register the plugin), `packages/api/src/services/authz-routes.ts` (beside `'GET /api/agents/performance': 'org_admin'`), `packages/web/src/api/api.ts`, `packages/web/src/api/types.ts`, `packages/web/src/pages/FleetPerformance.tsx`
- Test: `packages/api/src/routes/evals.test.ts`, `e2e/pages/fleet-performance.spec.ts` (the existing spec for this page; if it has another name, the one that visits `/agents/performance`)
- Docs: `.agents/pages/36-fleet-performance.md`, `.agents/api-surface.md`, `.agents/routes-map.md` (Fleet performance row), `docs/adr/0023-agent-tests-are-a-product-surface.md` (one dated amendment: the golden-set scorecard is now stored and shown in the product; running it stays a CLI job, and why)

**Interfaces:**
- Consumes: `listScorecards`, `getScorecard` and the types of Task 1.
- API: `GET /api/evals/scorecards` → `EvalScorecardSummary[]`; `GET /api/evals/scorecards/:id` → `EvalScorecard`, 404 `{ error: 'Scorecard not found' }`. Both `'org_admin'`.
- Web types in `api/types.ts`: `EvalTotals`, `EvalRunRow`, `EvalAgentVersions`, `EvalScorecardSummary`, `EvalScorecard`, `EvalAgentScore` (the `AgentScore` fields the section reads: `agent_id, steps, dispatches, loops, escalations, gate_catch, cost_usd, input_tokens, cache_read_tokens`), field for field as in Task 1.
- `api.evals.scorecards(): Promise<EvalScorecardSummary[]>`, `api.evals.scorecard(id: string): Promise<EvalScorecard>`.
- `useEvalScorecards()` → key `['eval-scorecards']`, `retry: false`; `useEvalScorecard(id: string | null)` → key `['eval-scorecard', id]`, enabled when `id` is set, `staleTime: Infinity` (a stored scorecard never changes).
- `GoldenSetSection` (named export, no props), mounted in `FleetPerformance.tsx` after the comparison table and also in the page's empty and "no agent rows" states, through `lazyNamed(() => import('./fleet/GoldenSetSection.js'), 'GoldenSetSection')` inside `<Suspense fallback={null}>`.

What the section renders:
- Nothing while loading, on error (a 403 for a non-admin included), or when the list is empty.
- `Typography variant="h4"`: **Golden set**. Below it, caption text, exact: "Atlas's own golden set: 12 fixture Tasks run through the delivery workflow on sandbox repos. The numbers are comparable across Atlas versions and models. They are not a public benchmark."
- Table `aria-label="Golden-set scorecards"`, newest first. Columns and cells:
  - **Date** — `formatDate(generated_at)`.
  - **Label** — `label`, or `—` when empty; an import adds the caption `imported`.
  - **Atlas** — `atlas_version`, or `—`.
  - **Fixtures** — `{fixtures_checked - fixtures_failed} of {fixtures_checked} met`; `—` when `fixtures_checked` is null or 0.
  - **Runs** — `runs`.
  - **Dispatches** — `dispatches`.
  - **Cost** — `formatCostUsd(cost_usd)`.
  - **Cost per PR** — `formatCostUsd(cost_usd / runs_with_pr)`; `—` when `runs_with_pr` is 0. Header tooltip: "Total cost of the scorecard divided by the runs that opened a pull request."
  - **Gates** — `{gate_failures} red of {gate_results}`, plus ` · {gate_skipped} skipped` when it is a number above 0; `—` when `gate_results` is 0. Header tooltip: "A skipped gate could not run. It is not a pass."
- A row is a button (`aria-expanded`); clicking it opens that scorecard below the row (one open at a time) with two tables:
  - `aria-label="Fixtures"`: **Fixture** (`fixture.fixture_id`, or the `item_id`, or the run id's first 8) · **Result** (`Met`, or `Not met: ` + `failures.join('; ')`, or `—` when `fixture` is null; never the error colour for a run with no fixture) · **Status** · **Dispatches** · **Cost** · **Time** (`formatSpan(wall_clock_s)`) · **Gates** (`script_id:verdict`, comma-separated, or `—`).
  - `aria-label="Agents measured"`, sorted by `agent_id`, no sort control: **Agent** · **Steps** · **Loops** · **Escalations** · **Gate catches** · **Cost / step** (`—` when `steps` is 0) · **Cache read** (`cache_read_tokens / (input_tokens + cache_read_tokens)` as a whole percent, `—` when the sum is 0) · **Measured on** (`models.join(', ')` · `efforts.join(', ')` · `prompt v` + `prompt_versions.join(', v')` when there are any) · **Catalog** (`v{catalog_version}`, or `—`).
- No first-attempt or pass-rate column anywhere (Decision 5). Leave a WHY comment at the column list pointing to ADR 0023.

- [ ] **Step 1: Write the failing API tests** (`evals.test.ts`, with `buildTestApp`, `ensureTestSession`):

```ts
it('a) an org admin lists and opens scorecards', async () => {
    const id = await saveScorecard(base);   // same fixture as Task 1
    const list = await app.inject({ method: 'GET', url: '/api/evals/scorecards', ...asAdmin });
    expect(list.json()).toMatchObject([{ id, label: 'v5', totals: { runs_with_pr: 1 } }]);
    const one = await app.inject({ method: 'GET', url: `/api/evals/scorecards/${id}`, ...asAdmin });
    expect(one.json().agents).toHaveLength(2);
});
it('b) a member is refused on both', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/evals/scorecards', ...asMember })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/evals/scorecards/${id}`, ...asMember })).statusCode).toBe(403);
});
it('c) an unknown id is 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/evals/scorecards/00000000-0000-0000-0000-000000000000', ...asAdmin });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Scorecard not found' });
});
it('d) a malformed id is 404, not a 500 from the uuid cast', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/evals/scorecards/nope', ...asAdmin })).statusCode).toBe(404);
});
```

- [ ] **Step 2: Write the failing web tests** (`GoldenSetSection.test.tsx`, mocking `api.evals`):

```ts
it('a) renders nothing when there are no scorecards, and nothing on a 403', ...);
//    scorecards → [] : container is empty; scorecards rejects with a 403 error: container is empty, no Alert
it('b) shows the honesty line and one row per scorecard, newest first', ...);
//    expect(screen.getByText(/They are not a public benchmark\./)).toBeVisible();
//    rows: 'v5' row has '1 of 2 met', '1 red of 4 · 1 skipped', Atlas version; a deleted agent's Catalog cell is '—' once expanded
it('c) an import with missing totals and no PR shows dashes, never zero or NaN', ...);
//    row 'baseline-pre-v1' (fixtures_checked null, runs_with_pr 0, gate_results 0): Fixtures '—', Cost per PR '—', Gates '—', label caption 'imported'
//    expect(container.textContent).not.toMatch(/NaN|Infinity|0 of 0/)
it('d) opening a row fetches that scorecard once and shows fixtures and agents', ...);
//    click the 'v5' row → api.evals.scorecard called with its id; tables 'Fixtures' and 'Agents measured' appear;
//    'Not met: requires_pr: expected a pull request, none was opened' is shown for a failed fixture
it('e) there is no pass-rate column', ...);
//    expect(screen.queryByText(/pass@1|first attempt|pass rate/i)).toBeNull()
```

- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/routes/evals.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/fleet/GoldenSetSection.test.tsx`. Expected: FAIL (404 / module not found).
- [ ] **Step 4:** Implement the routes (validate `:id` as a uuid with zod before querying), the access rules, the api methods, the types, the hooks, the section and the lazy mount.
- [ ] **Step 5:** Run both test commands plus `pnpm -F @atlas/api exec vitest run src/routes/auth-matrix.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/FleetPerformance.test.tsx`. Expected: PASS. Then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint && pnpm -F @atlas/web build && pnpm -F @atlas/web bundle:check`. Expected: `src/pages/FleetPerformance.tsx` still under 375 KB gz. If it is over, the section pulled something into the page's static graph: fix the import, do not raise the budget.
- [ ] **Step 6:** Add one e2e test to the Fleet performance spec: insert one scorecard row with the e2e `sql` helper (`e2e/helpers/db.ts`), open `/agents/performance` as the admin, expect the **Golden set** heading, the "not a public benchmark" sentence and the row; click the row and expect the **Agents measured** table; delete the row in `afterAll`. Run that spec alone on chromium: `pnpm exec playwright test e2e/pages/fleet-performance.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 7:** Update the four docs. In `36-fleet-performance.md` add the section (states, columns, the honesty line, the no-pass-rate rule, org admins only, "run from a terminal: see `evals/README.md`") and the two endpoints.
- [ ] **Step 8:** Commit: `feat: golden-set scorecards on Fleet performance`.

---

## Self-check before the PR

`pnpm -r typecheck && pnpm -r lint && pnpm lint:knip && pnpm -F @atlas/web bundle:check`. Add a row for the Golden set section to the `/agents/performance` line of `.agents/functional-checklist.md` (admin sees it when a scorecard exists; a member gets the page's existing error and no second one). The wave's release-readiness gates run once, with Wave 5's other items.
