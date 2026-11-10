# Wave 5b — Transcript Search and Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Search what agents and terminal sessions said and did from the existing Search page, and download one run's transcript or all of a Task's transcripts, with the same visibility rules the run and terminal pages already have.

**Architecture:** One new table, `transcript_search`, holds a short plain-text extract of each finished transcript (what was said, tool names, commands, file paths) with a generated `tsvector` and a GIN index. It is written where the transcript is finalised and backfilled in the background at boot. A sibling endpoint `GET /api/search/transcripts` feeds two new result types on the Search page. Export is two GET routes that serve the stored (already masked) transcript and write an audit row.

**Tech Stack:** Postgres 16 full-text search (`websearch_to_tsquery`, `ts_rank`, `ts_headline`), Kysely, Knex migration, Fastify, `jszip` (already an API dependency), React + MUI, Vitest, Playwright. No pgvector, no search engine, no new dependency.

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 5, item 2).

## Shared changes (approving this plan approves these)

- `packages/shared/src/types/index.ts`: add `'transcript.export'` to the `AuditAction` union. Nothing else. The search response rows stay route-local types, as `GET /api/search` already does (`routes/search.ts` `SearchResult`, `web/src/hooks/useSearch.ts` `SearchHitRow`).

## Decisions made here (change any)

1. **Index an extract, not `output_text`.** The raw stream-json can be megabytes and is mostly tool results (file contents) and JSON keys. The extract is: assistant text, the final result, user text (terminal sessions), tool names, Bash commands, file paths from tool inputs, and every non-JSON line (stderr, simulated output). Tool results and thinking blocks are left out. Capped at 200,000 characters, which keeps the `tsvector` far below Postgres's 1 MB limit.
2. **A separate table, not a column on `agent_runs`.** Several queries `selectAll()` from `agent_runs` and `cli_sessions`; a text + tsvector column there would ride along on every one.
3. **Runs follow the run list's rule; terminal sessions stay personal.** A run hit is visible when `coalesce(item.project_id, run.project_id)` is one of the caller's projects, or the run has no project (the rule of `GET /api/run`, `routes/run.ts`). A terminal hit is visible to its owner only, not to an org admin and not to a run token (the rule of `ownCliSession`, `services/authz-routes.ts`).
4. **Results link to the page, not to the matching event.** Neither `/agents/:id/runs/:runId` nor `/terminal/:id/history` takes an event parameter today; the result row shows the matching snippet instead.
5. **Export format.** One run: the stored transcript byte for byte, `run-<runId>.ndjson`. One Task: `<taskId>-transcripts.zip` holding one `.ndjson` per run of the Task and its Sub-tasks plus `manifest.json`. The manifest carries no cost: spend has its own visibility rule (`spendScope`).
6. **The existing "Download log" button becomes the audited export.** Viewing a run is not audited (as today); downloading is.
7. **No terminal-session export.** The spec asks for runs and Tasks only.
8. **Transcript search needs free text.** A filter-only search (no `q`), or one with a Status or Labels filter, returns no run or terminal hits: those filters do not apply to them.
9. **Backfill runs in the background at boot**, 25 rows at a time, not inside the migration: parsing megabytes of JSON per row would hold a schema lock and delay startup on a large install.

## Global Constraints

- Branch: `feat/wave-5-transcript-search`. One commit per task.
- Waves 0–4 have landed. Every line number below was read on `a3c8504` (2026-11-10) and will have moved; find the named symbol with grep before editing. Wave 4 moved per-CLI parsing behind dialect adapters: put new per-dialect code where `parseRunTrace` lives now and cover every dialect it covers (Codex included).
- Only the shared change listed above. No other file under `packages/shared/`.
- Migrations are append-only: use the next free number in `packages/api/src/db/migrations/` (written `NNN` below) and never edit an existing one.
- Every `/api` route gets one rule in `services/authz-routes.ts`; `routes/auth-matrix.test.ts` must pass.
- Stored transcripts are already masked (invariant X10). Index and export only what is stored; never the live in-memory output (`runOutputRegistry`).
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does.
- `.agents/` docs change in the same commit as the behaviour they describe.
- Web stays inside the bundle budgets: `pnpm -F @atlas/web bundle:check` (Search route under 290 KB gz).
- Tests: only the changed files' tests plus the one e2e spec named. API tests need `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave5b_test`. e2e runs one at a time; never kill processes by port or name (4100/4101 are the user's dev servers).
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Review Focus

1. A run whose own `project_id` is null but whose Task is in a project the caller cannot see: not in the results (Task 3, tests b and d: `rMixed`).
2. Search text full of query syntax (`"unclosed`, `a & | !b`, `foo:*`): 200 with rows or `[]`, never 500 (Task 3, test g).
3. A transcript that is one 5 MB line with no spaces: the run still completes and gets an index row (Task 2, test c).
4. A run or terminal session is deleted: its hit is gone on the next search (Task 2, test d).
5. The backfill is interrupted, or two API replicas run it at once: no duplicate rows, no error, and it finishes (Task 2, test e).

---

### Task 1: Extract the searchable text of a transcript

**Files:**
- Modify: `packages/api/src/services/run-trace-parser.ts`, and `packages/api/src/services/cli-dialects.ts` (the dialect table Wave 4a created)
- Test: `packages/api/src/services/run-trace-parser.test.ts`, and the Wave 4a test that lists every adapter function (add `searchText` to its list)

**Interfaces:**
- Produces: `SEARCH_TEXT_CAP = 200_000` and `extractSearchText(raw: string | null | undefined, cli: AgentCli | null | undefined): string`, both exported from `cli-dialects.ts`, beside `parseRunTrace`.
- `IApiDialect` in `cli-dialects.ts` gains `searchText(raw: string): string` (the uncapped pieces for that dialect). The per-dialect bodies, `claudeSearchText` and `copilotSearchText`, live in `run-trace-parser.ts` and reuse its `eachLine`, `blocksOf` and `pathOf`. `extractSearchText` returns `''` for empty input, otherwise picks the adapter by `CLI_DIALECT[cli]` (Claude's when `cli` is null), calls `searchText` and cuts the result at the cap. If the Wave 4a table is not there (the plan changed), write the two branches inside `extractSearchText` instead, dispatching on `CLI_DIALECT`.

Rules the tests do not fully determine:
- Claude dialect, per JSON line: `assistant` events (top level and sub-agent) contribute each `text` block, each `tool_use` name, its `input.command` when it is a string, and `pathOf(input)`. `user` events contribute `message.content` when it is a string, and `text` blocks when it is an array (this is what a person typed in a terminal session); `tool_result` blocks are skipped. A `result` event contributes `result` when it is a string.
- Copilot dialect: `user.message` and `assistant.message` contribute `data.content`; any event with a string `data.toolName` contributes it.
- Any line that does not start with `{` is kept as is.
- Pieces are joined with `\n`; the output is cut at `SEARCH_TEXT_CAP`.

- [ ] **Step 1: Check first.** On the dev database, run `select percentile_cont(array[0.5,0.95,1]) within group (order by octet_length(output_text)) from agent_runs where output_text is not null;` and run `extractSearchText` (once written) over the three largest transcripts. If the extract of a typical run is more than 20% of its raw size, or the largest raw transcript is over 50 MB, stop and report: the cap or the choice of fields needs another look before a table is built on it.
- [ ] **Step 2: Write the failing tests** in a new `describe('extractSearchText')`:

```ts
const line = (o: unknown) => JSON.stringify(o);
it('a) keeps what was said and done, drops tool results and thinking', () => {
    const raw = [
        line({ type: 'assistant', message: { content: [
            { type: 'thinking', thinking: 'SECRETTHOUGHT' },
            { type: 'text', text: 'Renaming the login handler' },
            { type: 'tool_use', name: 'Bash', input: { command: 'pnpm test auth' } },
            { type: 'tool_use', name: 'Edit', input: { file_path: '/w/src/login.ts' } },
        ] } }),
        line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'FILEBODY' }] } }),
        line({ type: 'result', result: 'Done: handler renamed' }),
    ].join('\n');
    const text = extractSearchText(raw, 'claude');
    for (const s of ['Renaming the login handler', 'Bash', 'pnpm test auth', 'Edit', '/w/src/login.ts', 'Done: handler renamed']) expect(text).toContain(s);
    expect(text).not.toContain('SECRETTHOUGHT');
    expect(text).not.toContain('FILEBODY');
});
it('b) terminal JSONL: what the person typed is kept', () => {
    expect(extractSearchText(line({ type: 'user', message: { content: 'why is the build red' } }), 'claude')).toContain('why is the build red');
});
it('c) copilot: user and assistant content and tool names', () => {
    const raw = [
        line({ type: 'user.message', data: { content: 'add a health route' } }),
        line({ type: 'assistant.message', data: { content: 'Added GET /health' } }),
        line({ type: 'tool.execution_start', data: { toolName: 'str_replace_editor' } }),
    ].join('\n');
    const text = extractSearchText(raw, 'copilot');
    for (const s of ['add a health route', 'Added GET /health', 'str_replace_editor']) expect(text).toContain(s);
});
it('d) keeps non-JSON lines', () => {
    expect(extractSearchText('[SIMULATED — set ATLAS_AI_ENABLED=true to use real CLI]\n[stderr] ENOENT', 'claude')).toContain('ENOENT');
});
it('e) caps the length', () => {
    expect(extractSearchText('x '.repeat(300_000), 'claude')).toHaveLength(SEARCH_TEXT_CAP);
});
it('f) nothing in, empty string out', () => {
    expect(extractSearchText(null, 'claude')).toBe('');
    expect(extractSearchText('   ', null)).toBe('');
});
```

- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/run-trace-parser.test.ts -t extractSearchText`. Expected: FAIL, `extractSearchText` is not exported.
- [ ] **Step 4:** Implement it. The Codex adapter Wave 4b added gets its own `searchText`, with one test built from Wave 4b's Codex transcript fixture asserting the assistant text and one tool name are present.
- [ ] **Step 5:** Run the whole test file. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(api): extract searchable text from a transcript`.

---

### Task 2: Store and maintain the index

**Files:**
- Create: `packages/api/src/db/migrations/NNN_transcript_search.ts`, `packages/api/src/services/transcript-search.ts`
- Modify: `packages/api/src/db/types.ts` (new table), `packages/api/src/services/agent-runner.ts` (`completeRun` ~line 480, and the error path that writes `output_text: errOutput` ~line 670), `packages/api/src/services/cli-transcript-ingest.ts` (`ingestTranscript`, after the update ~line 286), `packages/api/src/main.ts` (after `startAgentSchedulerPoller()`)
- Test: `packages/api/src/services/transcript-search.integration.test.ts`, one test added to `cli-transcript-ingest.test.ts`
- Docs: `.agents/data-model.md` (new entity), `.agents/api-surface.md` (migrations index, services index)

**Interfaces:**
- Consumes: `extractSearchText` from `cli-dialects.ts` (Task 1).
- Produces, in `transcript-search.ts`:
  - `indexRunTranscript(runId: string, stored: string | null, cli: AgentCli | null): Promise<void>`
  - `indexSessionTranscript(sessionId: string, stored: string | null, cli: AgentCli | null): Promise<void>`
  - `backfillTranscriptSearch(batch?: number): Promise<number>` — returns rows written; default batch 25.
  - All three upsert (`ON CONFLICT … DO UPDATE SET body = excluded.body, indexed_at = now()` for the two index functions; `DO NOTHING` in the backfill). The two index functions never throw: they catch, log with the run or session id, and return.

Migration (exact):

```sql
CREATE TABLE transcript_search (
    id bigserial PRIMARY KEY,
    run_id text UNIQUE REFERENCES agent_runs(id) ON DELETE CASCADE,
    cli_session_id text UNIQUE REFERENCES cli_sessions(id) ON DELETE CASCADE,
    body text NOT NULL,
    tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', body)) STORED,
    indexed_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT transcript_search_one_source CHECK ((run_id IS NULL) <> (cli_session_id IS NULL))
);
CREATE INDEX idx_transcript_search_tsv ON transcript_search USING gin (tsv);
```

`down`: `DROP TABLE transcript_search`.

Backfill rule: runs with `output_text IS NOT NULL`, `status NOT IN ('queued','in_progress')` and no `transcript_search` row; then sessions with `transcript_jsonl IS NOT NULL` and no row. A source whose extract is empty still gets a row (`body = ''`), so it is not picked again. `main.ts` starts it without awaiting: loop `backfillTranscriptSearch()` until it returns 0, logging the total once (`[transcript-search] backfilled N transcripts`) and logging, not throwing, on error.

- [ ] **Step 1: Write the failing tests** (`transcript-search.integration.test.ts`; seed with `insertProject`, `insertAgent`, `insertItem` from `tests/_items.ts` and direct `testDb` inserts for `agent_runs` / `cli_sessions`):

```ts
const body = (col: 'run_id' | 'cli_session_id', id: string) =>
    testDb.selectFrom('transcript_search').select('body').where(col, '=', id).executeTakeFirst();

it('a) indexRunTranscript writes the extract and re-indexing replaces it', async () => {
    await indexRunTranscript(runId, '[stderr] first', 'claude');
    await indexRunTranscript(runId, '[stderr] second', 'claude');
    expect((await body('run_id', runId))?.body).toBe('[stderr] second');
});
it('b) completeRun and the error path both index what they stored', async () => {
    await completeRun(runId, agentId, 'task', itemId, '[stderr] token=***');
    expect((await body('run_id', runId))?.body).toContain('token=***');
    // errored run: drive the error path the way agent-runner.test.ts does, then:
    expect((await body('run_id', errRunId))?.body).toContain('ENOENT');
});
it('c) a 5 MB single-token transcript does not fail the run', async () => {
    await completeRun(runId, agentId, 'task', itemId, 'x'.repeat(5_000_000));
    const run = await testDb.selectFrom('agent_runs').select('status').where('id', '=', runId).executeTakeFirstOrThrow();
    expect(run.status).toBe('completed');
    expect(await body('run_id', runId)).toBeDefined();
});
it('d) deleting the run or the session deletes its row', async () => {
    await testDb.deleteFrom('agent_runs').where('id', '=', runId).execute();
    await testDb.deleteFrom('cli_sessions').where('id', '=', sessionId).execute();
    expect(await testDb.selectFrom('transcript_search').selectAll().execute()).toEqual([]);
});
it('e) backfill is idempotent and safe to run twice at once', async () => {
    // 3 finished runs + 1 in_progress run + 1 closed session, none indexed
    const [a, b] = await Promise.all([backfillTranscriptSearch(), backfillTranscriptSearch()]);
    expect(await backfillTranscriptSearch()).toBe(0);
    const rows = await testDb.selectFrom('transcript_search').select(['run_id', 'cli_session_id']).execute();
    expect(rows).toHaveLength(4);
    expect(rows.some((r) => r.run_id === inProgressRunId)).toBe(false);
    expect(a + b).toBeGreaterThanOrEqual(4);
});
```

In `cli-transcript-ingest.test.ts`, beside the existing masking test: after ingesting a transcript that contains a project secret value, `transcript_search.body` for that session does not contain the value (invariant X10).

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/transcript-search.integration.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Write the migration and the `db/types.ts` table (`TranscriptSearchTable`; `tsv` is never selected or inserted, type it `ColumnType<string, never, never>`).
- [ ] **Step 4:** Implement the service. In `completeRun` and the error path, call `indexRunTranscript(runId, <the string just written to output_text>, cli)` after the `UPDATE`, awaited. In `ingestTranscript`, call `indexSessionTranscript(row.id, stored, rawCli)` after the update, only when `stored` is not null. Wire the backfill in `main.ts`.
- [ ] **Step 5:** Run the new file and `pnpm -F @atlas/api exec vitest run src/services/cli-transcript-ingest.test.ts`. Expected: PASS.
- [ ] **Step 6:** Update the two docs: the table, what `body` holds, the 200,000 cap, that it is written at completion and backfilled at boot.
- [ ] **Step 7:** Commit: `feat(api): transcript search index, written at completion and backfilled at boot`.

---

### Task 3: `GET /api/search/transcripts`

**Files:**
- Modify: `packages/api/src/services/transcript-search.ts`, `packages/api/src/routes/search.ts`, `packages/api/src/services/authz-routes.ts` (beside `'GET /api/search': 'list'`)
- Test: `packages/api/src/routes/search.test.ts`
- Docs: `.agents/api-surface.md` (the Search section, ~line 164)

**Interfaces:**
- Produces, in `transcript-search.ts`:

```ts
export interface TranscriptHit {
    kind: 'run' | 'terminal';
    id: string;
    /** run: the Task or Sub-task title, else 'Ad-hoc run'. terminal: the session title. */
    title: string;
    snippet: string;
    status: string;
    project_id: string | null;
    agent_id: string | null;
    item_id: string | null;
    updated_at: string;
    rank: number;
}
export function searchTranscripts(opts: {
    q: string;
    kinds: Array<'run' | 'terminal'>;
    /** From `visibleProjectIds`; null = every project. */
    visible: readonly string[] | null;
    /** The signed-in person; null for a run token (no terminal hits). */
    userId: string | null;
    projectIds?: string[];
    agentIds?: string[];
    updatedAfter?: string;
    updatedBefore?: string;
    limit: number;
}): Promise<TranscriptHit[]>;
```

- Route: `GET /api/search/transcripts?q=&kind=run,terminal&project_id=&agent_id=&updated=&limit=`. Rule `'list'`. `q` shorter than 2 characters returns `[]`. `kind` defaults to both. `limit` defaults to 20, maximum 50, applied per kind. `updated` reuses `updatedRangeBounds` already in `routes/search.ts`. `userId` is `req.principal.user.id` when `req.principal.kind === 'user'`, else null.

Query rules:
- Match: `t.tsv @@ websearch_to_tsquery('english', q)`. Order: `ts_rank` descending, then `updated_at` descending.
- Runs: join `agent_runs r`, left join `items i`; filter with `visibleWhere('coalesce(i.project_id, r.project_id)', visible, true)` from `services/authz.ts`; `project_id` in the row is that same expression; `updated_at` is `coalesce(r.completed_at, r.created_at)`. `projectIds` and `agentIds` narrow it.
- Terminal: join `cli_sessions s`, `s.user_id = userId`; skipped when `userId` is null or `agentIds` is non-empty; `updated_at` is `coalesce(s.closed_at, s.created_at)` (use the session's real close column name).
- Snippet: select the limited rows in a subquery first, then compute `ts_headline('english', body, query, 'MaxFragments=1, MaxWords=30, MinWords=10')` in the outer select, so the headline runs on at most `limit` rows. Remove the default `<b>` / `</b>` markers in JS before returning: the page highlights the text itself (`highlightText`).

- [ ] **Step 1: Write the failing tests** in a new `describe('GET /api/search/transcripts')`. Fixtures: projects P1 and P2; users: the org admin, `mem` (member of P1), `view` (viewer of P1), `none` (no project) — create with `createTestUser` and `addMember` from `tests/_auth.ts` and sign each in the way `routes/run.test.ts` does for its visibility tests. Runs, each with an index row containing the word `flamingo`: `rP1` (item in P1), `rP2` (item in P2), `rOrg` (no item, `project_id` null), `rMixed` (`project_id` null, item in P2). Sessions with `flamingo`: `sMem` (owner `mem`, project P1), `sAdmin` (owner admin).

```ts
const ids = async (who: Persona, qs = 'q=flamingo') =>
    (await get(who, `/api/search/transcripts?${qs}`)).json().map((h: { kind: string; id: string }) => `${h.kind}:${h.id}`).sort();

it('a) org admin: every run, only their own terminal session', async () => {
    expect(await ids(admin)).toEqual(['run:rMixed', 'run:rOrg', 'run:rP1', 'run:rP2', 'terminal:sAdmin'].sort());
});
it('b) project member: their project, org-level runs, their own session', async () => {
    expect(await ids(mem)).toEqual(['run:rOrg', 'run:rP1', 'terminal:sMem'].sort());
});
it('c) project viewer reads the same runs as a member, and no one else\'s session', async () => {
    expect(await ids(view)).toEqual(['run:rOrg', 'run:rP1'].sort());
});
it('d) a member of no project sees only org-level runs', async () => {
    expect(await ids(none)).toEqual(['run:rOrg']);
});
it('e) a run token gets no terminal hits', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/search/transcripts?q=flamingo', headers: await runAs(agentId, 'P1') });
    expect(res.json().every((h: { kind: string }) => h.kind === 'run')).toBe(true);
});
it('f) project_id never widens what the caller may see', async () => {
    expect(await ids(mem, 'q=flamingo&project_id=P2')).toEqual([]);
});
it('g) query syntax in the text never errors', async () => {
    for (const q of ['"unclosed', 'a & | !b', 'foo:*', "it's"]) {
        expect((await get(admin, `/api/search/transcripts?q=${encodeURIComponent(q)}`)).statusCode).toBe(200);
    }
});
it('h) a hit carries a snippet around the match and no markup', async () => {
    const hit = (await get(admin, '/api/search/transcripts?q=flamingo&kind=run')).json()[0];
    expect(hit.snippet).toContain('flamingo');
    expect(hit.snippet).not.toMatch(/<b>|<\/b>/);
    expect(hit.snippet.length).toBeLessThan(600);
});
it('i) q shorter than 2 characters returns []', async () => {
    expect((await get(admin, '/api/search/transcripts?q=f')).json()).toEqual([]);
});
it('j) 20 transcripts at the cap answer in under 2 seconds', async () => {
    // 20 rows whose body is 'flamingo ' + 'lorem ipsum '.repeat(16_000)
    const t0 = Date.now();
    expect((await get(admin, '/api/search/transcripts?q=flamingo')).json()).toHaveLength(20);
    expect(Date.now() - t0).toBeLessThan(2000);
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/search.test.ts -t "search/transcripts"`. Expected: FAIL with 404 (or 403 "This route has no access rule").
- [ ] **Step 3:** Implement `searchTranscripts`, the route and the access rule.
- [ ] **Step 4:** Run `pnpm -F @atlas/api exec vitest run src/routes/search.test.ts src/routes/auth-matrix.test.ts`. Expected: PASS. If test j fails, stop and report the timing: the fix is a shorter headline input, which is a design change.
- [ ] **Step 5:** Update `.agents/api-surface.md`: the endpoint, its parameters, the two visibility rules, the 20-per-kind limit.
- [ ] **Step 6:** Commit: `feat(api): search run and terminal transcripts`.

---

### Task 4: Run and terminal results on the Search page

**Files:**
- Modify: `packages/web/src/api/api.ts` (`search`), `packages/web/src/hooks/useSearch.ts`, `packages/web/src/pages/search/searchViewModel.ts`, `packages/web/src/pages/search/SearchResults.tsx`, `packages/web/src/pages/Search.tsx`
- Test: `packages/web/src/pages/search/searchViewModel.test.ts` (create beside the module if absent), `packages/web/src/pages/search/SearchResults.test.tsx`, `packages/web/src/pages/Search.test.tsx`, `e2e/pages/search.spec.ts`
- Docs: `.agents/pages/14-search.md` (types, hooks, endpoints, result row click, permissions), `.agents/routes-map.md` (Search row: second endpoint), `.agents/functional-checklist.md` (the `/search` row)

**Interfaces:**
- Consumes: `GET /api/search/transcripts` and `TranscriptHit` (Task 3).
- Produces:
  - `api.search.transcripts(params: { q: string; kind?: Array<'run' | 'terminal'>; project_id?: string[]; agent_id?: string[]; updated?: string; limit?: number }): Promise<TranscriptHitRow[]>` (`TranscriptHitRow` declared in `useSearch.ts`, same fields as `TranscriptHit`).
  - `TranscriptSearchArgs = { q: string; kind: Array<'run' | 'terminal'>; project_id?: string[]; agent_id?: string[]; updated?: 'today' | 'last_7_days' | 'last_30_days' | 'older' }`, exported from `useSearch.ts`.
  - `useTranscriptSearch(args: TranscriptSearchArgs | null)` in `useSearch.ts`: disabled when `args` is null; `keepPreviousData`, `staleTime: 10_000`; returns `{ data: TranscriptHitRow[], isFetching }`.
  - In `searchViewModel.ts`: `SearchType = IssueType | 'prompt' | 'run' | 'terminal'`; `TYPE_LABEL.run = 'Agent run'`, `TYPE_LABEL.terminal = 'Terminal session'`; `TYPE_ICON.run = 'history'`, `TYPE_ICON.terminal = 'terminal'` (both must already be in `src/theme/icons.ts`; if `icons.test.ts` names one as missing, use the glyph the Terminal sidenav entry uses); `TYPE_COLOR.run = ATLAS_PALETTE.brandBlue`, `TYPE_COLOR.terminal = ATLAS_PALETTE.slate60`; `SearchHit` gains `href?: string`.
  - `filtersToTranscriptArgs(f: FilterState): TranscriptSearchArgs | null` — null when `f.text.trim().length < 2`, or `f.status !== 'any'`, or `f.labels.length > 0`, or `f.types` is non-empty and holds neither `run` nor `terminal`. Otherwise `kind` is the subset of `['run','terminal']` in `f.types` (both when `f.types` is empty), plus project, agent and updated filters.
  - `transcriptRowToHit(row: TranscriptHitRow): SearchHit` — `type: row.kind`, `displayId: row.id.slice(0, 8)`, `description: row.snippet`, `assignee_agent_id: row.agent_id`, `href`: `agentRunPath(row.agent_id, row.id)` from `utils/itemPath.ts` for a run, `/terminal/${row.id}/history` for a terminal session.

UI rules:
- `SearchResults`: `TYPE_ORDER = ['task', 'sub_task', 'prompt', 'run', 'terminal']`; a row with `href` navigates there; for `run` and `terminal` rows the status is plain caption text (their statuses are not item statuses, so no item status chip).
- `Search.tsx`: results are items, then prompts, then transcript hits. Text field label becomes `Search titles, descriptions, IDs and transcripts…`. The subtitle already says "conversation history"; leave it.
- `filtersToServerArgs` must not send `run` or `terminal` in `type` (its `SERVER_ITEM_TYPES` filter already drops unknown types; keep it that way).
- `Search.tsx` filters the merged list by the Type filter before rendering: `f.types.length === 0 || f.types.includes(hit.type)`. Without it, a Type filter that names only non-item types (`prompt`, `run`, `terminal`) sends no `type` to the items endpoint and Task rows come back unasked.

- [ ] **Step 1: Write the failing tests.**

```ts
// searchViewModel.test.ts
it('a) transcript args need free text', () => {
    expect(filtersToTranscriptArgs({ ...EMPTY_FILTERS, text: 'a' })).toBeNull();
    expect(filtersToTranscriptArgs({ ...EMPTY_FILTERS, text: 'flamingo' })).toEqual({ q: 'flamingo', kind: ['run', 'terminal'] });
});
it('b) a Status or Labels filter turns transcript search off', () => {
    expect(filtersToTranscriptArgs({ ...EMPTY_FILTERS, text: 'flamingo', status: 'done' })).toBeNull();
    expect(filtersToTranscriptArgs({ ...EMPTY_FILTERS, text: 'flamingo', labels: ['x'] })).toBeNull();
});
it('c) the Type filter picks the kinds', () => {
    expect(filtersToTranscriptArgs({ ...EMPTY_FILTERS, text: 'flamingo', types: ['task'] })).toBeNull();
    expect(filtersToTranscriptArgs({ ...EMPTY_FILTERS, text: 'flamingo', types: ['terminal', 'task'] })?.kind).toEqual(['terminal']);
});
it('d) item search never receives run or terminal as a type', () => {
    expect(filtersToServerArgs({ ...EMPTY_FILTERS, text: 'flamingo', types: ['run', 'task'] }).type).toEqual(['task']);
});
it('e) a run hit links to its run page, a terminal hit to its history', () => {
    expect(transcriptRowToHit({ ...row, kind: 'run', id: 'r1', agent_id: 'agent-coder' }).href).toBe('/agents/agent-coder/runs/r1');
    expect(transcriptRowToHit({ ...row, kind: 'run', id: 'r1', agent_id: null }).href).toBe('/agents/-/runs/r1');
    expect(transcriptRowToHit({ ...row, kind: 'terminal', id: 's1' }).href).toBe('/terminal/s1/history');
});
// SearchResults.test.tsx
it('f) groups Agent run and Terminal session after prompts and navigates by href', ...);
//    render hits of all five types → group headings in TYPE_ORDER; click the run row → location.pathname === '/agents/agent-coder/runs/r1'
// Search.test.tsx
it('g) typing two characters calls the transcripts endpoint once and shows the snippet', ...);
//    mock api.search.transcripts → one run row with snippet 'saw a flamingo'; expect(screen.getByText(/saw a flamingo/)).toBeVisible()
it('h) with Type = Task only, the transcripts endpoint is not called', ...);
it('i) with Type = Agent run only, no Task or Sub-task row is shown even when the items endpoint returns some', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/pages/search src/pages/Search.test.tsx`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement the api method, the hook, the view-model functions, the results changes and the page wiring.
- [ ] **Step 4:** Run the same command, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint && pnpm -F @atlas/web build && pnpm -F @atlas/web bundle:check`. Expected: PASS, Search route under 290 KB gz. No budget in `scripts/check-bundle-budget.mjs` is raised.
- [ ] **Step 5:** Add one e2e test to `e2e/pages/search.spec.ts`: start a simulated run through the API on the seed project (as `sdlc-full-chain.spec.ts` does), wait for it to complete, search `placeholder response` (text of the simulated output), expect an **Agent run** group with one row, click it, expect the URL to match `/agents/.+/runs/.+`. Run `pnpm exec playwright test e2e/pages/search.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Update the three docs. In `14-search.md` state who sees what (Decision 3) and that transcript hits need free text (Decision 8).
- [ ] **Step 7:** Commit: `feat(web): run and terminal transcripts in Search`.

---

### Task 5: Export a run's transcript and a Task's transcripts

**Files:**
- Modify: `packages/shared/src/types/index.ts` (`AuditAction`), `packages/api/src/routes/run.ts`, the route file that registers `GET /api/tasks/:id`, `packages/api/src/services/transcript-search.ts` (export helpers live with the other transcript reads), `packages/api/src/services/authz-routes.ts`, `packages/web/src/api/api.ts`, `packages/web/src/pages/AgentRunDetail.tsx` (`handleDownloadLog` ~line 311), the Task detail 3-dots menu component (`IssueDeleteAction` and its host), `packages/web/src/pages/AdminAudit.tsx` (the action list ~line 60)
- Test: `packages/api/src/routes/run.test.ts`, `packages/api/src/routes/audit-actions.test.ts`, the tasks route test file, `packages/web/src/pages/AgentRunDetail.test.tsx`
- Docs: `.agents/api-surface.md` (two endpoints), `.agents/data-model.md` (audit actions list), `.agents/pages/16a-agent-run-detail.md` (Download log), `.agents/pages/07-task-detail.md` (3-dots menu), `.agents/pages/41-admin-audit.md` (new action)

**Interfaces:**
- `GET /api/run/:id/transcript` — rule `viewer(agentRunParam)` (the rule of `GET /api/run/:id`). 200 `application/x-ndjson; charset=utf-8`, `Content-Disposition: attachment; filename="run-<id>.ndjson"`, body = `agent_runs.output_text` exactly. 404 `Run not found` for no row; 404 `No transcript stored for this run yet` when the column is null or empty. Audit: `transcript.export`, target `{ type: 'agent_run', id }`, detail `{ bytes }`.
- `GET /api/tasks/:id/transcripts` — rule `viewer(ITEM)` (the rule of `GET /api/tasks/:id`). Runs: `item_id` is the Task or one of its Sub-tasks, `output_text` not null, ordered by `created_at`. 200 `application/zip`, `filename="<taskId>-transcripts.zip"`. Entries: `NNN-<agent_id or 'deleted-agent'>-<runId first 8>.ndjson` (`NNN` = 1-based order, zero-padded to 3) and `manifest.json` = `{ task_id, exported_at, runs: [{ file, run_id, agent_id, item_id, status, started_at, completed_at }] }`. 404 `No transcripts stored for this Task yet` when there are none. 413 `Too large to export in one file: download runs one at a time from their run pages` when `sum(octet_length(output_text))` exceeds 250 MB (checked with one aggregate query before any transcript is read). Audit: `transcript.export`, target `{ type: 'item', id }`, detail `{ runs, bytes }`.
- Produces: `taskTranscriptZip(taskId: string): Promise<{ zip: Buffer; runs: number; bytes: number } | 'empty' | 'too_large'>` in `transcript-search.ts`, built with `jszip` as `services/workflow-bundle.ts` does.
- Web: `api.runs.transcriptUrl(id: string): string` and `api.tasks.transcriptsUrl(id: string): string` return the `/api/...` paths; both buttons `fetch` that URL through the helpers in `api.ts`, turn the response into a Blob and an object URL, and click a temporary `<a download>`; a non-200 toasts the API's `error` message.

- [ ] **Step 1: Write the failing tests.**

```ts
// run.test.ts
it('a) serves the stored transcript byte for byte and audits it', async () => {
    const stored = '{"type":"result","result":"ok"}\n[stderr] token=***';
    // run in P1 with output_text = stored
    const res = await get(view, `/api/run/${runId}/transcript`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="run-${runId}.ndjson"`);
    expect(res.body).toBe(stored);
    const audit = await testDb.selectFrom('audit_log').selectAll().where('action', '=', 'transcript.export').executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ target_type: 'agent_run', target_id: runId, user_id: view.id });
    expect(JSON.stringify(audit.detail)).not.toContain('token=');
});
it('b) someone outside the project gets 404 and no audit row', async () => {
    expect((await get(none, `/api/run/${runId}/transcript`)).statusCode).toBe(404);
    expect(await testDb.selectFrom('audit_log').selectAll().where('action', '=', 'transcript.export').execute()).toEqual([]);
});
it('c) a run with nothing stored is 404, not an empty file', async () => {
    const res = await get(admin, `/api/run/${queuedRunId}/transcript`);
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('No transcript stored for this run yet');
});
it('d) never serves the live in-memory output', async () => {
    runOutputRegistry.set(runId, 'LIVE-ONLY');   // use the registry's real setter
    expect((await get(admin, `/api/run/${runId}/transcript`)).body).not.toContain('LIVE-ONLY');
});
// tasks route test
it('e) zips every run of the Task and its Sub-tasks with a manifest', async () => {
    // Task T (P1) with 2 runs, Sub-task S with 1 run, another Task U with 1 run
    const res = await get(view, `/api/tasks/${T}/transcripts`);
    expect(res.statusCode).toBe(200);
    const zip = await JSZip.loadAsync(res.rawPayload);
    const names = Object.keys(zip.files).sort();
    expect(names).toHaveLength(4);
    expect(names).toContain('manifest.json');
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));   // ! — asserted present on the line above
    expect(manifest.runs.map((r: { run_id: string }) => r.run_id)).toEqual([run1, run2, subRun]);
    expect(JSON.stringify(manifest)).not.toMatch(/cost|usd|tokens/);
    expect(await zip.file(manifest.runs[0].file)!.async('string')).toBe(stored1);    // ! — named by the manifest
});
it('f) 404 outside the project, 404 with the message when the Task has no transcripts', ...);
//    none → 404; a Task with no runs → 404, error 'No transcripts stored for this Task yet'
it('g) one audit row per Task export, with counts only', ...);
//    action 'transcript.export', target_type 'item', target_id T, detail { runs: 3, bytes: <sum> }
```

`audit-actions.test.ts`: one test asserting both exports write exactly one `transcript.export` row each, credited to the caller. `AgentRunDetail.test.tsx`: clicking **Download log** requests `/api/run/<id>/transcript` (mock `fetch`), and still toasts `Nothing to download yet` when `output_text` is empty without requesting anything.

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/run.test.ts -t transcript`. Expected: FAIL with 404 route not found / 403 no access rule.
- [ ] **Step 3:** Add `'transcript.export'` to `AuditAction` (the approved shared change) and to the action list in `AdminAudit.tsx` with the label used by its neighbours' pattern.
- [ ] **Step 4:** Implement the two routes, `taskTranscriptZip`, the two access rules, and write the audit row only after the body is built (a refused or empty export leaves no row).
- [ ] **Step 5:** Web: point **Download log** at the endpoint (keep the label and the empty-output toast; file name comes from the response header). Add **Export transcripts** to the Task 3-dots menu, shown to every role that can open the Task (a viewer sees the menu with this one entry and no Delete); on 404 toast the API message.
- [ ] **Step 6:** Run `pnpm -F @atlas/api exec vitest run src/routes/run.test.ts src/routes/audit-actions.test.ts src/routes/auth-matrix.test.ts` plus the tasks route test file, and `pnpm -F @atlas/web exec vitest run src/pages/AgentRunDetail.test.tsx`. Expected: PASS. Then `pnpm -r typecheck`.
- [ ] **Step 7:** Update the five docs.
- [ ] **Step 8:** Commit: `feat: audited transcript export for a run and for a Task`.

---

## Self-check before the PR

`pnpm -r typecheck && pnpm -r lint && pnpm lint:knip && pnpm -F @atlas/web bundle:check`. In `.agents/functional-checklist.md`, add to invariant X11's page list: Search shows run hits by project visibility and terminal hits to their owner only (`routes/search.test.ts`), and add `GET /api/run/:id/transcript` and `GET /api/tasks/:id/transcripts` to X10's "masked" surfaces. The wave's release-readiness gates run once, with Wave 5's other items.
