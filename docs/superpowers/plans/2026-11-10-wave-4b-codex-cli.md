# Wave 4b — OpenAI Codex CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent, a workflow step and a terminal can run on OpenAI's Codex CLI (`cli = 'codex'`), and a Codex Task ends in a PR like any other.

**Architecture:** Codex is a third dialect and a fourth CLI, added by filling the adapters Wave 4a built: `CLI_DIALECTS.codex` (argv), `API_DIALECTS.codex` (cost, trace, final text), the three runner tables, and the web tables. `tsc` names every place that is missing. One migration widens the four `cli` CHECK constraints and seeds two models.

**Tech Stack:** TypeScript strict, Fastify + Kysely + Knex + Postgres, React + MUI, Vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 4, item 1, second half). Depends on `2026-11-10-wave-4a-dialect-adapter.md` being merged. Gemini CLI is out of scope; it follows this plan's shape task for task.

## Global Constraints

- Branch: `feat/wave-4b-codex-cli`, cut from `main` after Wave 4a is merged. One commit per task.
- If `packages/shared/src/cli/dialects.ts` or `packages/api/src/services/cli-dialects.ts` does not exist, Wave 4a has not landed: stop and report.
- `packages/shared/` is protected. This plan's shared edits are exactly the list under "Shared changes".
- Migrations are append-only. Use the next free number in `packages/api/src/db/migrations/` at the time you write it (the last one at `a3c8504` was `010`; Waves 1–3 add more). Never edit `001_baseline.sql`.
- ADR: the next free number in `docs/adr/` (the last one at `a3c8504` was `0033`).
- No unit test and no e2e spawns the real `codex`. Tests use the fake Codex CLI from Task 6, or a mocked `child_process`.
- Everything in "Unverified" below is checked against the installed CLI in Task 1 **before** any code that depends on it is written. If the CLI differs, stop and report; do not adapt silently.
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does. Web: MUI `sx`, tokens from `theme/tokens.ts`, no hex literals.
- `.agents/` docs change in the same commit as the behaviour they describe.
- Tests: run only the changed files' tests plus the one e2e named in Task 6. No full suites.
- API unit tests need their own DB: set `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave4b_test`.
- e2e and runner-e2e run one at a time on this machine. Never kill processes by port or name; ports 4100/4101 belong to the user's own dev servers.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Shared changes (approving this plan approves these)

1. `packages/shared/src/types/index.ts`: `AgentCli` gains `'codex'`; `CliDialect` gains `'codex'`. The comment above `AgentEffort` ("shared by both CLIs") is corrected to name the three ways effort is passed.
2. `packages/shared/src/cli/index.ts`: `AGENT_CLIS = ['claude', 'copilot', 'ollama', 'codex']`; `CLI_DIALECT.codex = 'codex'`; `CLI_LABEL.codex = 'OpenAI Codex'`; `CLI_SHORT_LABEL.codex = 'Codex'`; `DEFAULT_MODEL_BY_CLI.codex = 'gpt-5.3-codex'`.
3. `packages/shared/src/cli/dialects.ts`: `CLI_DIALECTS.codex` (Task 3).
4. `packages/shared/src/runner-protocol/index.ts`: `IRunnerCapabilities` gains `codex: boolean`; `RUNNER_PROTOCOL_VERSION` goes up by one (it was `2` at `a3c8504`). An old runner would otherwise receive `cli: 'codex'` jobs it cannot run.
5. Nothing else. `AgentCliSchema` (`z.enum(AGENT_CLIS)`) and every `Record<AgentCli, …>` follow from 1 and 2.

## Decisions made here (change any)

1. **Agent runs give Codex no OS sandbox** (`--sandbox danger-full-access`, approvals `never`). This is parity: Claude runs get unrestricted `Bash` and Copilot gets `--allow-all-tools` today, on the user's own runner. `workspace-write` would be safer but blocks network by default and cannot write a worktree's git directory, which lives outside the checkout, so agents could not commit. Revisit if a customer wants it.
2. **Item-attached runs ignore the user's Codex config** (`--ignore-user-config`), the equivalent of Claude's `--strict-mcp-config`: the run sees the Atlas MCP server and nothing the user registered. Runs with no item keep the user's config, as on the other CLIs. Consequence: a user whose model provider is set only in `~/.codex/config.toml` cannot run item-attached Codex steps (Task 1 checks that a normal login still works with the flag).
3. **Web search is off for every Codex agent run** (`-c web_search=disabled`), matching `--disallowedTools Task,WebFetch,WebSearch` on Claude.
4. **Codex has no named tool allow-list.** Guard rails are decisions 1–3. Atlas does not pretend otherwise: nothing in the UI lists allowed tools per agent today, so there is nothing to hide.
5. **The agent's instructions reach Codex as a short prompt on stdin that points at the already-staged command file** (`.claude/commands/atlas-<slug>.md`). Codex has no non-interactive slash command. Nothing new is staged, and the runner protocol's `bundle` is unchanged.
6. **Cost in dollars is `null` for Codex; tokens are recorded.** The CLI reports tokens only, and many users pay through a ChatGPT plan, so a per-token price would be invented. This is a documented `null` under invariant X7. Consequence: **Wave 1 budgets cannot cap Codex spend**; a Codex run counts as $0 toward a budget. The UI shows tokens and "—" for cost (the existing null rendering).
7. **`input_tokens` is stored without the cached part** (`input_tokens − cached_input_tokens`), with the cached part in `cache_read_tokens`, so the columns mean what they mean for Claude.
8. **Effort:** `none` passes no flag; `low | medium | high | xhigh | max` pass through as `model_reasoning_effort`. A model that rejects a level fails the run with the CLI's own message.
9. **Terminals:** Codex cannot be given a session id up front. A new session starts plain; **Resume** runs `codex resume --last`, which Codex scopes to the session's folder. Two standalone Codex sessions in the same folder therefore resume whichever was used last; project sessions each have their own checkout and are unaffected. The page doc says so.
10. **Terminal transcripts for Codex are read on a runner only.** With `ATLAS_EXECUTION=local` (tests, single-machine dev) a Codex session stores no transcript and says why. Runner mode is the product.
11. **`atlas-runner configure` does not register Atlas in `~/.codex/config.toml`.** Runs and Atlas terminals pass the server by flag, and a Codex session outside Atlas gets 401 from the proxy anyway. This also avoids writing TOML.
12. **Memory regeneration and the agent-test judge still run Claude Code** for a Codex agent, as they do for a Copilot agent today. A runner with only Codex installed cannot do either.
13. **Seeded models:** `gpt-5.3-codex` (default) and `gpt-5.4`. Both names already exist in this repo's Copilot seeds; admins edit the list in Admin → Model registry.
14. **Labels:** "OpenAI Codex" / "Codex". Icon: MUI `CodeRounded`. Chart accent: `ATLAS_PALETTE.slate60`.

## What Codex cannot do in Atlas, and how the product shows it

| Feature | Codex | What the user sees |
|---|---|---|
| Slash-command staging (`/atlas-<slug>`) | No. Runs get a pointer prompt instead (Decision 5). In a terminal, the staged `/atlas-*` commands are not available. | Agent runs work. `.agents/pages/23-terminal.md` and the README state that `/atlas-*` commands are Claude and Copilot only. |
| Named allowed / disallowed tools | No (Decision 4). | Nothing; ADR and README state the guard rails. |
| Cost in dollars | No (Decision 6). | Tokens shown, cost "—"; README and X7 say Codex spend is not capped by budgets. |
| Sub-agent turns in the run trace | Not reported. | `subagent_turns: null` → "—" in the trace panel, never 0. |
| Time to first token | Not reported (the stream has no timestamps). | `ttft_ms: null` → "—". |
| Per-sub-agent usage in terminal analytics | No. | The session row shows no sub-agent breakdown. |
| Choosing the session id | No (Decision 9). | Resume picks the folder's last session. |
| Terminal transcript in local mode | No (Decision 10). | Transcript panel shows its existing "no transcript" state. |
| One-shot prompts | Not wired (Decision 12). | Unchanged behaviour: they need Claude Code. |

## Codex CLI facts this plan relies on

**Confirmed** in OpenAI's docs on 2026-11-10 (`developers.openai.com/codex/noninteractive`, `/codex/cli/reference`, `/codex/mcp`, `/codex/config-reference`, which redirect to `learn.chatgpt.com/docs/...`):
- `codex exec` runs without a UI; `codex exec -` reads the prompt from stdin.
- `--json` makes stdout JSONL. Event types: `thread.started` (`thread_id`), `turn.started`, `turn.completed`, `turn.failed`, `item.*`, `error`. Documented examples: `{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"in_progress"}}` and `{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"…"}}`. Item kinds: agent messages, reasoning, command executions, file changes, MCP tool calls, web searches, plan updates.
- `turn.completed.usage` has `input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens` (example: 24763 / 24448 / 122 / 0, so `input_tokens` includes the cached part). No dollar cost anywhere.
- Flags: `--model/-m`, `--config/-c key=value` (value parsed as TOML, else taken as a literal string), `--sandbox read-only|workspace-write|danger-full-access`, `--skip-git-repo-check`, `--ephemeral` (no rollout file), `--ignore-user-config` (skips `$CODEX_HOME/config.toml`), `--cd/-C`, `--add-dir`. `--full-auto` is gone.
- Config keys: `approval_policy` (`on-request`, `never`), `web_search` (`disabled`, `cached`, `indexed`, `live`), `model_reasoning_effort` (levels such as `low`, `medium`, `high`, `xhigh`, `max`; "available levels depend on the model"), `mcp_servers.<id>.url`, `mcp_servers.<id>.bearer_token_env_var`, `mcp_servers.<id>.enabled`.
- `codex resume --last` is scoped to the current directory unless `--all`; `codex exec resume <SESSION_ID>` exists. No flag assigns a session id to a new session.

**Unverified** (Task 1 checks each; from memory or third-party pages only):
- U1. `codex --version` prints a version on stdout and exits 0.
- U2. `mcp_servers.atlas.url` and `mcp_servers.atlas.bearer_token_env_var` can be set per run with `-c`, and still apply together with `--ignore-user-config`.
- U3. With `--ignore-user-config`, a normal `codex login` still authenticates.
- U4. Field names inside items: `command_execution.exit_code` and `.status` values; `file_change.changes[].path`; `mcp_tool_call.server`, `.tool`, `.status`; `reasoning`; the plan item's type name.
- U5. `codex exec` prints exactly one `turn.completed` per invocation.
- U6. Interactive `codex` accepts `--model` and `-c` before the TUI starts, and `codex resume --last --model … -c …` accepts them too.
- U7. Rollout files are `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<timestamp>-<uuid>.jsonl` (`CODEX_HOME` defaults to `~/.codex`), plain JSONL, first line `{"type":"session_meta","payload":{"cwd":…}}`. One third-party page says newer builds compress them (`.jsonl.zst`).
- U8. A rollout has `{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens","cached_input_tokens","output_tokens"}}}}` lines.
- U9. The model names in Decision 13 are served to a Codex login.
- U10. On Windows the npm install is `codex.cmd` and takes `-c key=value` arguments through `cmd.exe` unchanged (no value in this plan contains a space or a quote, on purpose).

Parked runs need nothing from Codex: the engine resumes a parked run by starting the step again as a fresh agent run with the Owner's reply in the Discussion (`workflow-engine.ts`, "Re-run the step that asked"; `prompt-builder.ts` rule 3). No CLI session is resumed for agent runs, on any dialect, which is why they run `--ephemeral`.

## Review Focus

1. Codex is installed but not logged in: the step errors with the CLI's stderr in the run output and the Task parks like any errored step; it must not hang (Task 6 fake `auth` mode, test c).
2. A Codex run killed mid-turn (no `turn.completed`): cost columns are `null`, the trace still counts the items that completed, the outcome is "asked_question" by the existing null path (Task 4 tests d and h).
3. An `atlas-outcome` block whose text contains quotes, backslashes and newlines inside the JSON stream: parsed the same as from Claude (Task 4 test f).
4. A queued Task whose workflow has one Codex agent and the owner's runner has no `codex`: the Queue says `missing CLI codex`; dispatch does not send it (Task 5 test b).
5. An agent with effort `none` or `max`: no flag, or `model_reasoning_effort=max`; never `--effort` (Task 3 tests b and c).

---

### Task 1: Check the CLI against this plan (no code)

Needs a machine with `codex` installed and logged in. If there is none, stop and report: Tasks 3, 4 and 6 must not be written from the "Unverified" list alone.

**Files:**
- Create: `packages/api/src/services/__fixtures__/codex-exec.jsonl`, `packages/api/src/services/__fixtures__/codex-rollout.jsonl`

- [ ] **Step 1:** `codex --version`, `codex --help`, `codex exec --help`, `codex resume --help`. Check every flag in "Confirmed" and U1, U6 (flags listed), U10 if on Windows.
- [ ] **Step 2:** In a throwaway git repo, run by hand (not from a test):

```bash
printf 'Create hello.txt containing hi, run `ls`, then reply with the single word done.' | \
  codex exec --json --skip-git-repo-check --sandbox danger-full-access --ignore-user-config \
    --model gpt-5.3-codex -c model_reasoning_effort=low -c approval_policy=never -c web_search=disabled \
    -c mcp_servers.atlas.url=http://127.0.0.1:9/mcp -c mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN - > codex-exec.jsonl
```

  Expected: exit 0; the file has `thread.started`, items of type `command_execution`, `file_change`, `agent_message`, and one `turn.completed` with `usage`. The unreachable MCP URL must not fail the run (if it does, note it: the runner proxy is always up in real runs). Checks U2, U3, U4 (three of the item shapes), U5, U9.
- [ ] **Step 3:** The command above has no `--ephemeral`, so it wrote a rollout: find it under `${CODEX_HOME:-~/.codex}/sessions/` and check U7 and U8. Then run the command once more with `--ephemeral` added and confirm no new rollout file appears.
- [ ] **Step 4:** In that repo run `codex --model gpt-5.3-codex -c web_search=disabled`, type one message, exit; then `codex resume --last --model gpt-5.3-codex`. Check U6 and that it reopens that session.
- [ ] **Step 5:** Save the two files as the fixtures above, with any account email, path under your home directory and thread id replaced by `user@example.com`, `/work/repo` and `00000000-0000-0000-0000-000000000000`. They must contain no token or key (`grep -i "sk-\|bearer\|token\"" ` on both returns only `token_count` / `*_tokens` lines).
- [ ] **Step 6:** Write the result of U1–U10 (confirmed / differs + what you saw) into the ADR draft (Task 8 finishes it). **If any of U2, U4, U5, U7, U8 differs, stop and report with the fixture lines**; the tables in Tasks 3 and 4 are written against them. U9 differing only changes the two model names in Shared change 2 and Task 2: report it and wait for the names.
- [ ] **Step 7:** Commit: `test(api): captured Codex CLI output for the parser fixtures`.

---

### Task 2: Registry, migration and models

After this task `cli = 'codex'` is a legal value everywhere, and `tsc` fails in every adapter that lacks it. That failure is the to-do list for Tasks 3–7. So that this task can be committed green, each missing table gets a **temporary** entry (Step 4) that its own task replaces; Task 7 Step 5 proves none is left.

**Files:**
- Create: `packages/api/src/db/migrations/<next>_codex_cli.ts`
- Modify: `packages/shared/src/types/index.ts`, `packages/shared/src/cli/index.ts`, `packages/shared/src/runner-protocol/index.ts` (Shared changes 1, 2, 4), `packages/api/src/db/types.ts` (every `'claude' | 'copilot' | 'ollama'` column type gains `'codex'`; the trace `source` near line 626 becomes `CliDialect | 'unknown'`), `packages/api/src/services/cli-model-naming.ts` (`FALLBACK_MODEL_BY_CLI.codex = 'gpt-5.3-codex'`), `packages/runner/src/probe.ts` (`probeCapabilities`), `packages/runner/src/configure.ts` (`MCP_CONFIG_FILE.codex`), `packages/api/src/services/runner-local.ts` (nothing to edit if it already derives from `CLI_DIALECT`; confirm), `packages/api/src/scripts/check-prereqs.ts` (one optional row `{ name: 'codex', cmd: 'codex', args: ['--version'], optional: true }`)
- Test: `packages/shared/src/cli/cli.test.ts`, `packages/api/src/services/cli-models.test.ts`, `packages/api/src/routes/agents.test.ts`, `packages/runner/src/probe.test.ts`, `packages/runner/src/configure.test.ts`, `packages/api/src/services/runner-local.test.ts`
- Docs: `.agents/data-model.md` (`cli_models`, `agents.cli`, `cli_sessions.cli`, `marketplace_agents.cli`: four values), `.agents/api-surface.md` (migrations index row; `/api/cli/availability` lists four CLIs and `ATLAS_CODEX_BINARY`), `AGENTS.md` ("CLI values" bullet: add `codex`)

**Interfaces (Produces):**
- Migration `up`: for each of `agents`, `cli_models`, `cli_sessions`, `marketplace_agents`: `ALTER TABLE <t> DROP CONSTRAINT <t>_cli_check, ADD CONSTRAINT <t>_cli_check CHECK (cli = ANY (ARRAY['claude'::text, 'copilot'::text, 'ollama'::text, 'codex'::text]))`. Then `INSERT INTO cli_models (id, cli, model_name, note, sort_order) VALUES ('seed-codex-gpt-5-3-codex', 'codex', 'gpt-5.3-codex', 'Code-tuned. The default for Codex agents.', 1), ('seed-codex-gpt-5-4', 'codex', 'gpt-5.4', 'General reasoning.', 2) ON CONFLICT (cli, model_name) DO NOTHING`.
- Migration `down`: `DELETE FROM cli_models WHERE cli = 'codex'`, then restore the four three-value constraints. It fails if a Codex agent or session exists; that is intended (WHY comment: a down that deleted agents would lose work).
- `probeCapabilities`: also runs `version(cliBinary('codex'))`; returns `codex: codexV !== null` and `versions.codex`.
- `IRunnerCapabilities.codex: boolean`; `RUNNER_PROTOCOL_VERSION` + 1.

- [ ] **Step 1: Write the failing tests.**

`cli.test.ts`:
```ts
it('codex is its own dialect with a label and a default model', () => {
    expect(AGENT_CLIS).toEqual(['claude', 'copilot', 'ollama', 'codex']);
    expect(CLI_DIALECT.codex).toBe('codex');
    expect(CLI_LABEL.codex).toBe('OpenAI Codex');
    expect(CLI_SHORT_LABEL.codex).toBe('Codex');
    expect(asAgentCli('codex')).toBe('codex');
});
```
`cli-models.test.ts`:
```ts
it('every CLI default model is in the registry after migrations', async () => {
    for (const cli of AGENT_CLIS) {
        const row = await db.selectFrom('cli_models').select('id').where('cli', '=', cli).where('model_name', '=', DEFAULT_MODEL_BY_CLI[cli]).executeTakeFirst();
        expect(row, cli).toBeDefined();
    }
});
```
`agents.test.ts` (beside the existing create tests, same helpers):
```ts
it('creates a Codex agent with the default model', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/agents', ...asAdmin, payload: { ...validAgentBody, cli: 'codex', model: undefined } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ cli: 'codex', model: 'gpt-5.3-codex' });
});
```
`probe.test.ts` (same faking as the existing tests):
```ts
it('reports codex when its binary answers --version, honouring ATLAS_CODEX_BINARY', async () => {
    // fake: only the binary named by ATLAS_CODEX_BINARY answers
    expect(caps.codex).toBe(true);
    expect(caps.versions['codex']).toBeDefined();
    expect(caps.claude).toBe(false);
});
```
`configure.test.ts`:
```ts
it('does not write a Codex config even when codex is installed', async () => {
    // clis: { claude: false, copilot: false, codex: true }, home = tmp
    expect(existsSync(join(home, '.codex', 'config.toml'))).toBe(false);
    expect(logged.join('\n')).not.toMatch(/codex/i);
});
```
`runner-local.test.ts`:
```ts
it('lists codex in CLI availability from the runner hello', async () => {
    // one online runner whose capabilities are { codex: true, versions: { codex: '1.2.3' } }
    expect(list.find((c) => c.cli === 'codex')).toEqual({ cli: 'codex', binary: 'codex', available: true, version: '1.2.3' });
});
```

- [ ] **Step 2:** Run each file: `pnpm -F @atlas/shared exec vitest run src/cli/cli.test.ts`; `pnpm -F @atlas/api exec vitest run src/services/cli-models.test.ts src/routes/agents.test.ts src/services/runner-local.test.ts`; `pnpm -F @atlas/runner exec vitest run src/probe.test.ts src/configure.test.ts`. Expected: FAIL (type errors on `'codex'`, then missing rows).
- [ ] **Step 3:** Make the shared edits, the migration, `db/types.ts`, `cli-model-naming.ts`, `probe.ts`, `check-prereqs.ts`.
- [ ] **Step 4:** Run `pnpm -r typecheck`. Expected: it fails **only** with "Property 'codex' is missing" in: `CLI_DIALECTS`, `TRANSCRIPT_FILES`, `MCP_CONFIG_FILE`, `API_DIALECTS`, `SUBAGENT_INGEST`, `RUN_EVENT_SOURCE`, and the web `Record<AgentCli, …>` tables (`CLI_ICON`, `MODEL_NAME_PLACEHOLDER`, `CLI_META`, `CLI_ACCENT`). Any other error is a place Wave 4a missed: stop and report. Then fill the tables:
  - Temporary, each throwing `new Error('codex: not implemented')` from its functions: `CLI_DIALECTS.codex` (with the real `binary: { env: 'ATLAS_CODEX_BINARY', name: 'codex' }` and `userMcpConfig: null`, so the probe works), `TRANSCRIPT_FILES.codex`, every member of `API_DIALECTS.codex` (`stagesHomeAgentFile: false`), `SUBAGENT_INGEST.codex`.
  - Temporary, data: `RUN_EVENT_SOURCE.codex = RUN_EVENT_SOURCE.claude`'s values, marked `// TEMP wave-4b task 7`.
  - Final: `MCP_CONFIG_FILE.codex = () => null` (Decision 11; a throwing entry would break every `configure`). Its test is in Step 1.
  - Final, the four web `Record<AgentCli, …>` entries (they are data; Task 7 tests them): `CodeRounded`, `'gpt-5.3-codex…'`, `{ title: 'OpenAI Codex CLI', sub: "OpenAI Codex. Auth comes from `codex login` on the runner's machine.", chip: 'cli · codex' }`, `ATLAS_PALETTE.slate60`.
- [ ] **Step 5:** Run Step 2's commands again and `pnpm -r typecheck`. Expected: PASS. Existing tests that assert the exact list of CLIs or the protocol version (`cli-availability.test.ts`, `ModelRegistryTab.test.tsx`, the "refuses another protocol version" runner e2e reads the constant) may now fail on a count: update the expected list to four, nothing else.
- [ ] **Step 6:** Update the three docs.
- [ ] **Step 7:** Commit: `feat: codex is a CLI value (registry, migration, capability probe)`.

---

### Task 3: Codex argv

**Files:**
- Modify: `packages/shared/src/cli/dialects.ts`
- Test: `packages/shared/src/cli/dialects.test.ts`, `packages/runner/src/agent-run.test.ts`, `packages/runner/src/terminal.test.ts`

**Interfaces (Produces):** `CLI_DIALECTS.codex`:

- `binary`: `{ env: 'ATLAS_CODEX_BINARY', name: 'codex' }`
- `userMcpConfig`: `null` (`--ignore-user-config` does the isolating)
- MCP flags `MCP(url)` = `['-c', `mcp_servers.atlas.url=${url}`, '-c', 'mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN']`. The token never appears in argv: both executors and the terminal host already export `ATLAS_RUN_TOKEN` to the child.
- `agentRun(input).args` = `['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'danger-full-access']` + (itemAttached: `['--ignore-user-config']`) + `['--model', model]` + (effort ≠ `'none'`: `['-c', `model_reasoning_effort=${effort}`]`) + `['-c', 'approval_policy=never', '-c', 'web_search=disabled']` + `MCP(mcp.url)` + `['-']`
- `agentRun(input).stdin` = `` `Follow the instructions in .claude/commands/atlas-${slug}.md exactly. Read .atlas/constitution.md, .atlas/current-task.md and .atlas/outcome.md first, then complete the work.` ``
- `terminal(input)` = (resume: `['resume', '--last']`) + `['--model', model]` + (mcp: `MCP(mcp.url)`). `cliSessionId` is unused (Decision 9; WHY comment).
- `mcp.configJson` / `mcp.configFile` are unused by this dialect. The runner still writes its 0600 file; it is deleted with the scratch folder as today.

- [ ] **Step 1: Write the failing tests** in `dialects.test.ts` (`base` is Task 4a-1's fixture):

```ts
it('a) codex item run', () => {
    expect(CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex' })).toEqual({
        args: ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'danger-full-access', '--ignore-user-config',
            '--model', 'm', '-c', 'model_reasoning_effort=high', '-c', 'approval_policy=never', '-c', 'web_search=disabled',
            '-c', 'mcp_servers.atlas.url=http://x/mcp', '-c', 'mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN', '-'],
        stdin: 'Follow the instructions in .claude/commands/atlas-coder.md exactly. Read .atlas/constitution.md, .atlas/current-task.md and .atlas/outcome.md first, then complete the work.',
    });
});
it('b) effort none passes no effort flag', () => {
    expect(CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex', effort: 'none' }).args.join(' ')).not.toContain('model_reasoning_effort');
});
it('c) effort max passes through, and never as --effort', () => {
    const { args } = CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex', effort: 'max' });
    expect(args).toContain('model_reasoning_effort=max');
    expect(args).not.toContain('--effort');
});
it('d) a run with no item keeps the user config', () => {
    expect(CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex', itemAttached: false }).args).not.toContain('--ignore-user-config');
});
it('e) the run token is never in argv', () => {
    const input = { ...base, cli: 'codex' as const, mcp: { url: 'http://x/mcp', configJson: atlasMcpConfigJson('http://x/mcp', 'SECRET'), configFile: null } };
    expect(CLI_DIALECTS.codex.agentRun(input).args.join(' ')).not.toContain('SECRET');
});
it('f) terminal: start, resume, and in-process (no MCP)', () => {
    const mcp = { url: 'http://x/mcp', configFile: '/s/c.json' };
    expect(CLI_DIALECTS.codex.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp })).toEqual(
        ['--model', 'm', '-c', 'mcp_servers.atlas.url=http://x/mcp', '-c', 'mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN']);
    expect(CLI_DIALECTS.codex.terminal({ model: 'm', cliSessionId: 'u', resume: true, mcp }).slice(0, 4)).toEqual(['resume', '--last', '--model', 'm']);
    expect(CLI_DIALECTS.codex.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp: null })).toEqual(['--model', 'm']);
});
it('g) no argument contains a space or a quote (Windows cmd.exe passes them unchanged)', () => {
    for (const a of CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex' }).args) expect(a).not.toMatch(/[\s"]/);
});
```

`agent-run.test.ts` (same mocked `child_process` as "runs Copilot with the agent prompt…"):
```ts
it('runs Codex with the prompt on stdin and the run token only in the environment', async () => {
    // payload.agent = { cli: 'codex', model: 'gpt-5.3-codex', effort: 'low', slug: 'coder', … }, item_attached: true
    expect(h.spawned.file).toBe('codex');               // or the shell line on Windows, as the Copilot test does
    expect(h.spawned.args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(h.spawned.args.join(' ')).not.toContain(payload.run_token);
    expect(h.spawned.env['ATLAS_RUN_TOKEN']).toBe(payload.run_token);
    expect(h.stdinWritten).toContain('.claude/commands/atlas-coder.md');
});
```
`terminal.test.ts` (same fake binary set-up; add `fake-codex` to the list of names written, and `ATLAS_CODEX_BINARY`):
```ts
it('starts a Codex PTY with no session id flag and resumes with `resume --last`', async () => {
    // start: the fake prints its argv
    expect(startArgv).not.toContain('--session-id');
    expect(startArgv).toContain('mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN');
    expect(resumeArgv.slice(0, 2)).toEqual(['resume', '--last']);
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/shared exec vitest run src/cli/dialects.test.ts -t codex`; `pnpm -F @atlas/runner exec vitest run src/agent-run.test.ts -t Codex`; `pnpm -F @atlas/runner exec vitest run src/terminal.test.ts -t Codex`. Expected: FAIL with `codex: not implemented`.
- [ ] **Step 3:** Replace the temporary `CLI_DIALECTS.codex` entry with the real one. Each flag gets a one-line WHY comment taken from the Decisions (sandbox parity, ignore-user-config = strict MCP, token by env).
- [ ] **Step 4:** Run Step 2's commands without `-t`. Expected: PASS. The runner needs no code change in `agent-run.ts` or `terminal.ts` for argv: that is what Wave 4a bought.
- [ ] **Step 5:** Commit: `feat(shared): Codex CLI argv for agent runs and terminals`.

---

### Task 4: Reading a Codex run: cost, trace, final text, outcome

**Files:**
- Create: `packages/api/src/services/codex-output-parser.ts`, `packages/api/src/services/codex-output-parser.test.ts`
- Modify: `packages/api/src/services/cli-dialects.ts` (`API_DIALECTS.codex`), `packages/api/src/services/run-outcome-parser.ts` (`parseRunOutcome` gains a second parameter), `packages/api/src/services/agent-runner.ts` (the one `parseRunOutcome(output)` call in `completeRun`, and the same call on the error path if there is one: pass the lifted text), `packages/api/src/services/cli-transcript-ingest.ts` (`SUBAGENT_INGEST.codex`)
- Test: also `packages/api/src/services/run-outcome-parser.test.ts`, `packages/api/src/services/cli-dialects.test.ts`
- Docs: `.agents/functional-checklist.md` (X7: add "Codex = tokens with a `null` cost; a Codex run cut short before `turn.completed` = `null`"), `.agents/api-surface.md` (services index: `codex-output-parser.ts`), `.agents/data-model.md` (`agent_runs` cost columns: note the Codex meaning of `input_tokens` / `cache_read_tokens`)

**Interfaces (Produces), in `codex-output-parser.ts`:**

```ts
export function parseCodexCost(output: string): CostFields | null;
export function parseCodexTrace(output: string, startedAt: string | null): RunTraceSummary;
export function extractCodexTranscript(output: string): RunTranscript;
/** The text of the last completed `agent_message` item. */
export function extractCodexFinalText(output: string): string | null;
/** The last `token_count` in a rollout file (terminal sessions). */
export function parseCodexRolloutUsage(content: string): ReturnType<typeof parseClaudePtyUsage>;   // same shape; every field Codex cannot report is null, total_cost_usd always null
```

Rules (item field names are U4; use what the Task 1 fixture shows):

| Output | From |
|---|---|
| `parseCodexCost` | Sum `usage` over every `turn.completed`. `cache_read_tokens` = Σ `cached_input_tokens`; `input_tokens` = Σ `input_tokens` − Σ `cached_input_tokens`; `output_tokens` = Σ `output_tokens`; `cache_creation_tokens`, `total_cost_usd`, `credits` = `null`. No `turn.completed` → return `null`. |
| trace `turns` | count of `item.completed` with `item.type === 'agent_message'` |
| trace `tool_calls`, `tools`, `tool_sequence` | every `item.completed` of type `command_execution` (name `command_execution`), `file_change` (name `file_change`), `web_search` (name `web_search`), `mcp_tool_call` (name `mcp__<server>__<tool>`, the form Claude uses, so one test expectation works on both CLIs). Caps as in `run-trace-parser.ts` (`SEQUENCE_CAP`, `FILES_CAP`; export them from there). |
| trace `thinking_blocks` | count of completed `reasoning` items |
| trace `files_touched` | `changes[].path` of completed `file_change` items, de-duplicated |
| trace `errors` | completed `command_execution` with a non-zero `exit_code`, plus completed `mcp_tool_call` with `status === 'failed'`, plus top-level `error` events |
| trace `subagent_turns`, `ttft_ms` | `null` |
| trace `source` | `'codex'` |
| transcript `reply` | `extractCodexFinalText`, cut to `REPLY_CAP` |
| transcript `commands` | `command` of each completed `command_execution` |
| transcript `tool_calls` | `{ name, input }` per tool item: `{ command }`, `{ changes }`, or the MCP item's `arguments` |
| `parseCodexRolloutUsage` | last line with `type === 'event_msg'` and `payload.type === 'token_count'`; same cached-token subtraction; `null` when there is none |

Lines that are not JSON (the `[stderr] …` lines the executors add, a truncated last line) are skipped, never thrown on.

`API_DIALECTS.codex` = `{ parseCost: parseCodexCost, parseTrace: parseCodexTrace, extractTranscript: extractCodexTranscript, finalText: extractCodexFinalText, stagesHomeAgentFile: false, sessionTranscriptPath: () => ({ path: null, skipReason: 'codex transcripts are read on a runner' }), parseSessionUsage: (content) => parseCodexRolloutUsage(content) }`. `SUBAGENT_INGEST.codex` = an async no-op (WHY: Codex records no per-sub-agent usage).

`parseRunOutcome(outputText: string | null | undefined, liftedText?: string | null): IRunOutcome | null` — scans `liftedText ?? extractClaudeResultText(outputText) ?? outputText`. `completeRun` passes `API_DIALECTS[CLI_DIALECT[cli]].finalText(output)`. The judge (`agent-tests-judge.ts`) keeps calling it with one argument. This keeps `run-outcome-parser.ts` free of any dialect import.

- [ ] **Step 1: Write the failing tests** in `codex-output-parser.test.ts`. `FIX` is the Task 1 fixture read from disk; `S` builds a stream from objects with `JSON.stringify` per line.

```ts
it('a) cost: tokens summed over turns, cached part moved out of input, no dollars', () => {
    const out = S({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 7, reasoning_output_tokens: 0 } },
                  { type: 'turn.completed', usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 3, reasoning_output_tokens: 1 } });
    expect(parseCodexCost(out)).toEqual({ input_tokens: 70, cache_read_tokens: 80, output_tokens: 10, cache_creation_tokens: null, total_cost_usd: null, credits: null });
});
it('b) the documented usage example', () => {
    expect(parseCodexCost(S({ type: 'turn.completed', usage: { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: 122, reasoning_output_tokens: 0 } })))
        .toMatchObject({ input_tokens: 315, cache_read_tokens: 24448, output_tokens: 122 });
});
it('c) the captured real run parses: a cost, a reply, at least one command and one file', () => {
    expect(parseCodexCost(FIX)?.output_tokens).toBeGreaterThan(0);
    const t = parseCodexTrace(FIX, null);
    expect(t).toMatchObject({ source: 'codex', subagent_turns: null, ttft_ms: null });
    expect(t.tools['command_execution']).toBeGreaterThan(0);
    expect(t.files_touched).toContain('hello.txt');
    expect(extractCodexTranscript(FIX).commands?.some((c) => c.includes('ls'))).toBe(true);
});
it('d) a run cut short has no cost but keeps its trace', () => {
    const out = S({ type: 'thread.started', thread_id: 't' }, { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls', exit_code: 0, status: 'completed' } }) + '\n{"type":"item.comp';
    expect(parseCodexCost(out)).toBeNull();
    expect(parseCodexTrace(out, null).tool_calls).toBe(1);
});
it('e) MCP calls are named the way Claude names them; failures count as errors', () => {
    const out = S({ type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call', server: 'atlas', tool: 'getItem', status: 'failed' } },
                  { type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: 'false', exit_code: 1, status: 'failed' } });
    const t = parseCodexTrace(out, null);
    expect(t.tool_sequence).toEqual(['mcp__atlas__getItem', 'command_execution']);
    expect(t.errors).toBe(2);
});
it('f) the outcome block survives JSON escaping', () => {
    const text = 'Done. Path "C:\\\\x".\n\n```atlas-outcome\noutcome: done\nsummary: Said "hi" \\ ok.\n```';
    const out = S({ type: 'item.completed', item: { id: 'i9', type: 'agent_message', text } }, { type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 } });
    expect(extractCodexFinalText(out)).toBe(text);
    expect(parseRunOutcome(out)).toBeNull();                                   // the raw stream has no real newlines
    expect(parseRunOutcome(out, extractCodexFinalText(out))).toMatchObject({ kind: 'done', summary: 'Said "hi" \\ ok.' });
});
it('g) the last agent message wins, and stderr lines are ignored', () => {
    const out = S({ type: 'item.completed', item: { id: 'a', type: 'agent_message', text: 'first' } }) + '\n[stderr] warning\n' + S({ type: 'item.completed', item: { id: 'b', type: 'agent_message', text: 'second' } });
    expect(extractCodexFinalText(out)).toBe('second');
});
it('h) no agent message at all: no final text, so the outcome is null', () => {
    const out = S({ type: 'turn.failed', error: { message: 'not logged in' } });
    expect(extractCodexFinalText(out)).toBeNull();
    expect(parseRunOutcome(out, extractCodexFinalText(out))).toBeNull();
});
it('i) rollout usage: the last token_count, or null', () => {
    expect(parseCodexRolloutUsage(ROLLOUT_FIX)).toMatchObject({ total_cost_usd: null, cache_creation_tokens: null });
    expect(parseCodexRolloutUsage(ROLLOUT_FIX)?.output_tokens).toBeGreaterThan(0);
    expect(parseCodexRolloutUsage('{"type":"session_meta","payload":{}}')).toBeNull();
});
```

`run-outcome-parser.test.ts`:
```ts
it('prefers the lifted text when the caller supplies one, and behaves as before without it', () => {
    const block = '```atlas-outcome\noutcome: done\nsummary: x\n```';
    expect(parseRunOutcome('garbage', block)).toMatchObject({ kind: 'done' });
    expect(parseRunOutcome(block)).toMatchObject({ kind: 'done' });
    expect(parseRunOutcome(block, null)).toMatchObject({ kind: 'done' });
});
```
`cli-dialects.test.ts`:
```ts
it('codex: dispatchers reach the Codex parsers; the transcript path is runner-only', () => {
    const out = '{"type":"turn.completed","usage":{"input_tokens":2,"cached_input_tokens":1,"output_tokens":3,"reasoning_output_tokens":0}}';
    expect(parseCostFromOutput(out, 'codex')).toMatchObject({ input_tokens: 1, cache_read_tokens: 1, output_tokens: 3, total_cost_usd: null });
    expect(parseRunTrace(out, 'codex')?.source).toBe('codex');
    expect(API_DIALECTS.codex.sessionTranscriptPath({ cliSessionId: 'u', worktreePath: '/w' })).toEqual({ path: null, skipReason: 'codex transcripts are read on a runner' });
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/codex-output-parser.test.ts src/services/run-outcome-parser.test.ts src/services/cli-dialects.test.ts`. Expected: FAIL (module not found; `parseRunOutcome` ignores its second argument).
- [ ] **Step 3:** Write `codex-output-parser.ts`; fill `API_DIALECTS.codex` and `SUBAGENT_INGEST.codex`; add the `parseRunOutcome` parameter and pass it from `completeRun`. In `cli-dialects.ts` `parseRunTrace`, `'codex'` must reach its own parser: the "known dialect" lookup from Wave 4a Task 4 already does that for every `cli` except `ollama` and null; confirm with the test.
- [ ] **Step 4:** Run Step 2's command plus `src/services/agent-run-trace.integration.test.ts src/services/agent-runner-outcome-routing.test.ts`. Expected: PASS.
- [ ] **Step 5:** `pnpm -F @atlas/api typecheck && pnpm -F @atlas/api lint`. Expected: clean.
- [ ] **Step 6:** Update the three docs.
- [ ] **Step 7:** Commit: `feat(api): read Codex runs (tokens, trace, outcome)`.

---

### Task 5: Runner disk tables and the fit check

**Files:**
- Modify: `packages/runner/src/terminal.ts` (`TRANSCRIPT_FILES.codex`)
- Test: `packages/runner/src/terminal.test.ts`, `packages/api/src/services/runner-exec.test.ts`
- Docs: `packages/runner/AGENTS.md` (the `agent-run.ts` and `configure.ts` lines name four CLIs; Codex is not registered by `configure`, with the reason), `.agents/architecture.md` (CLI section: Codex paragraph — argv source, token by env, transcript lookup by folder, no configure entry)

**Interfaces (Produces):**
- `TRANSCRIPT_FILES.codex(cliSessionId, cwd)`: `[]` when `cwd` is null. Otherwise: list `rollout-*.jsonl` files under `join(process.env['CODEX_HOME']?.trim() || join(homedir(), '.codex'), 'sessions')` (recursive `readdirSync`), newest `mtime` first, look at no more than the newest 50, and return the first whose first line parses to `type === 'session_meta'` with `payload.cwd` equal to `cwd` or to `recordedCwd(cwd)`; `[]` if none. Add the comment `// ponytail: scans the newest 50 rollouts; index by thread id if terminals ever need an exact match`.

`runner-exec.ts` needs no edit: its dialect list is typed from `CliDialect` since Wave 4a and `IRunnerCapabilities.codex` exists since Task 2.

- [ ] **Step 1: Write the failing tests.**

`terminal.test.ts`:
```ts
it('finds a Codex transcript by the session folder, newest first, and ignores other folders', () => {
    // CODEX_HOME = tmp; write sessions/2026/11/10/rollout-a.jsonl (cwd /other), rollout-b.jsonl (cwd = dir, older), rollout-c.jsonl (cwd = dir, newer, body "C")
    expect(readTranscript('codex', 'ignored-uuid', dir)).toContain('"C"');
    expect(readTranscript('codex', 'ignored-uuid', join(dir, 'nowhere'))).toBeNull();
    expect(readTranscript('codex', 'ignored-uuid', null)).toBeNull();
});
it('returns null when CODEX_HOME has no sessions folder', () => {
    expect(readTranscript('codex', 'u', dir)).toBeNull();
});
```
`runner-exec.test.ts` (beside the existing "missing CLI" test, same fixtures):
```ts
it('a) a workflow with a Codex agent fits a runner that reported codex', async () => {
    expect(await runnerFit(userId, wfWithCodexAgent)).toEqual({ runner_id: runner.id });
});
it('b) and waits with "missing CLI codex" on a runner that did not', async () => {
    expect(await runnerFit(userId, wfWithCodexAgent)).toEqual({ reason: 'missing CLI codex' });
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/runner exec vitest run src/terminal.test.ts -t Codex`; `pnpm -F @atlas/api exec vitest run src/services/runner-exec.test.ts`. Expected: the terminal tests FAIL with `codex: not implemented`; the two fit tests PASS already (they prove Wave 4a's typing and Task 2's capability; keep them).
- [ ] **Step 3:** Implement `TRANSCRIPT_FILES.codex`.
- [ ] **Step 4:** Run Step 2's commands without `-t`. Expected: PASS. Then `grep -rn "codex: not implemented" packages/*/src --include='*.ts' --include='*.tsx'` prints nothing.
- [ ] **Step 5:** Update the two docs.
- [ ] **Step 6:** Commit: `feat(runner): Codex terminal transcripts; dispatch waits for a runner with codex`.

---

### Task 6: A fake Codex CLI, and a Codex Task that ends in a PR

**Files:**
- Create: `packages/api/tests/runner-e2e/fake-codex.mjs`
- Modify: `packages/api/tests/runner-e2e/runner-process.e2e.ts` (put the fake on the runner's PATH as `codex` beside `fake-claude`, set `ATLAS_CODEX_BINARY`; three tests)
- Docs: `.agents/testing.md` (the fake CLIs paragraph: add `fake-codex.mjs` and `ATLAS_CODEX_BINARY`), `.agents/functional-checklist.md` (new golden-path row: "a Codex Task ends in a PR", proof = this e2e), `.agents/release-readiness.md` only if it lists the fakes

**Interfaces (Produces):** `fake-codex.mjs`, modelled on `fake-claude.mjs` (same `readStdin`, `status`, control-file pattern with `~/fake-codex.json`):
- `--version` → prints `9.9.9 (fake-codex e2e)`.
- `exec … --json … -` → reads stdin; calls `${ATLAS_API_URL}/api/agents` once with `ATLAS_RUN_TOKEN` and once with a bogus token; writes `e2e-agent.txt` in its cwd (`prompt=`, `proxy_authorized=`, `proxy_bogus=`, `argv=` the JSON of its args); prints `thread.started`, one completed `command_execution`, one completed `file_change` for `e2e-agent.txt`, one completed `agent_message` whose text is `` `fake-codex working on ${prompt}\n\n```atlas-outcome\noutcome: done\nsummary: Fake Codex step.\n```` ``, then `turn.completed` with `usage { input_tokens: 10, cached_input_tokens: 4, output_tokens: 20, reasoning_output_tokens: 0 }`; exits 0. Shapes copied from the Task 1 fixture.
- Control `{ "mode": "auth" }` → prints `{"type":"turn.failed","error":{"message":"not logged in"}}` and `Not logged in. Run codex login.` on stderr, exits 1.
- anything else (interactive) → prints `[fake-codex] new session` or, when argv starts `resume --last`, `[fake-codex] resuming last session`; appends a rollout file `${CODEX_HOME:-~/.codex}/sessions/2026/11/10/rollout-fake.jsonl` whose first line is `session_meta` with `payload.cwd = process.cwd()` and second line a `token_count` event; echoes typed lines like `fake-claude`.

- [ ] **Step 1: Write the three failing e2e tests** in `runner-process.e2e.ts`, beside "runs a Task end to end on the runner…" and reusing its helpers:

```ts
it('a) runs a Codex Task end to end on the runner and opens the PR', async () => {
    // same workflow as the Claude test, its agent switched to { cli: 'codex', model: 'gpt-5.3-codex' }
    expect(run.status).toBe('completed');
    expect(step.output_text).toContain('fake-codex working on Follow the instructions in .claude/commands/atlas-');
    expect(step.outcome_kind).toBe('done');
    expect(step).toMatchObject({ input_tokens: 6, cache_read_tokens: 4, output_tokens: 20, total_cost_usd: null });
    expect(JSON.parse(step.trace_summary)).toMatchObject({ source: 'codex', tools: { command_execution: 1, file_change: 1 } });
    expect(agentFile).toContain('proxy_authorized=200');
    expect(agentFile).toContain('proxy_bogus=401');
    expect(agentFile).not.toContain(runTokenOf(step));          // the token is not in argv
    expect(prOf(run)).toMatch(/\/pull\/\d+$/);                   // fake-gh's URL, as the Claude test asserts
});
it('b) relays a Codex terminal and stores its transcript on Stop', async () => {
    await until('the PTY greeting', () => viewer.text().includes('[fake-codex] new session'));
    // stop the session
    expect(row.transcript_jsonl).toContain('session_meta');
    expect(row).toMatchObject({ output_tokens: expect.any(Number), total_cost_usd: null });
});
it('c) a Codex step that is not logged in errors with the CLI message instead of hanging', async () => {
    // control: { mode: 'auth' }
    expect(step.status).toBe('error');
    expect(step.output_text).toContain('Not logged in. Run codex login.');
});
```

  Use the column names the neighbouring tests read (`outcome_kind`, `trace_summary`, the PR accessor); if a helper named above does not exist, use the expression the Claude test uses for the same thing.
- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run -c vitest.runner-e2e.config.ts -t Codex`. Expected: FAIL (`codex` is not on the runner's PATH: the Queue reason is `missing CLI codex`).
- [ ] **Step 3:** Write `fake-codex.mjs` and wire it into the suite's runner environment the way `FAKE_CLAUDE` is.
- [ ] **Step 4:** Run Step 2's command. Expected: PASS. A failure here in (a) on `outcome_kind` means the remote completion path does not pass the lifted text to `parseRunOutcome`: find the second call site (`grep -n "parseRunOutcome(" packages/api/src/services/*.ts`) and pass `finalText` there too, with a unit test beside it.
- [ ] **Step 5:** Run the whole runner e2e file once (`pnpm -F @atlas/api test:runner-e2e`). Expected: PASS; the version-refusal test uses the bumped `RUNNER_PROTOCOL_VERSION`.
- [ ] **Step 6:** Update the docs.
- [ ] **Step 7:** Commit: `test(api): fake Codex CLI; a Codex Task ends in a PR on a runner`.

---

### Task 7: Web

**Files:**
- Modify: `packages/web/src/components/RunEventViewer.tsx` (`RunEventSource` gains `'codex'`; `RUN_EVENT_SOURCE.codex`, `PREVIEW.codex`, `DEFAULT_VIEW.codex`), `packages/web/src/pages/AgentRunDetail.tsx` (the final-answer extractor near line 58: a Codex fallback), `packages/web/src/pages/Runners.tsx` (`CLIS` gains `'codex'`; the sentence "…your own git, GitHub and Claude/Copilot logins" → "…your own git, GitHub and AI CLI logins"), `packages/web/src/pages/Terminal.tsx` ("Start one to spin up a Claude Code or GitHub Copilot REPL…" → "…a Claude Code, GitHub Copilot or Codex session…"), `packages/web/src/components/StartSessionDialog.tsx` (same wording change in its helper text)
- Already done in Task 2: `utils/cliIcons.ts`, `pages/settings/ModelEditModal.tsx`, `pages/settings/ModelRegistryTab.tsx`, `pages/analytics/_TerminalSessionsCard.tsx`
- Test: `packages/web/src/components/RunEventViewer.test.tsx`, `packages/web/src/pages/AgentRunDetail.test.tsx`, `packages/web/src/pages/Runners.test.tsx`, `packages/web/src/pages/settings/ModelRegistryTab.test.tsx`, `packages/web/src/pages/analytics/_TerminalSessionsCard.test.tsx`
- Docs: `.agents/pages/16a-agent-run-detail.md` (Codex runs: timeline view, tokens with no cost), `.agents/pages/42-runners.md` (chip list), `.agents/pages/23-terminal.md` and `26-terminal-standalone.md` (Codex sessions: no `/atlas-*` commands; Resume reopens the folder's last Codex session), `.agents/pages/25-terminal-history.md` (Codex transcript source), the page doc that covers Admin → Model registry (`grep -ln "Model registry" .agents/pages/`): a fourth card

**Interfaces (Produces):**
- `RUN_EVENT_SOURCE.codex = { run: 'codex', pty: 'codex' }`; `DEFAULT_VIEW.codex = 'timeline'`.
- `PREVIEW.codex(obj)`: for an exec event, `item.text ?? item.command ?? item.type ?? ''` (and `mcp__<server>__<tool>` for an MCP item); for a rollout line (no `item`), `payload.type ?? type ?? ''`. One function serves agent runs and terminal history.
- `AgentRunDetail` final answer: after the existing Claude and Copilot attempts, the `text` of the last line with `type === 'item.completed'` and `item.type === 'agent_message'`.

- [ ] **Step 1: Write the failing tests.**

`RunEventViewer.test.tsx`:
```ts
it('renders a Codex run as a timeline with a preview per event', () => {
    // output: an item.completed command_execution ("bash -lc ls"), an item.completed agent_message ("All done"), a turn.completed
    render(<RunEventViewer output={out} source="codex" />);
    expect(screen.getByText(/bash -lc ls/)).toBeInTheDocument();
    expect(screen.getByText(/All done/)).toBeInTheDocument();
});
it('maps the codex dialect', () => {
    expect(RUN_EVENT_SOURCE.codex).toEqual({ run: 'codex', pty: 'codex' });
});
```
`AgentRunDetail.test.tsx` (same fixtures as the existing "final answer" tests):
```ts
it('shows the final answer of a Codex run and "—" for its cost', async () => {
    // agent.cli = 'codex'; run.output_text = the stream above; run.total_cost_usd = null; run.output_tokens = 20
    expect(await screen.findByText('All done')).toBeInTheDocument();
    expect(screen.queryByText(/\$0\.00/)).toBeNull();
});
```
`Runners.test.tsx`:
```ts
it('shows a codex chip for a runner that reported it', () => {
    // capabilities: { codex: true, claude: false, … }
    expect(screen.getByText('codex')).toBeInTheDocument();
});
```
`ModelRegistryTab.test.tsx`:
```ts
it('has an OpenAI Codex card with its seeded models', async () => {
    expect(await screen.findByText('OpenAI Codex CLI')).toBeInTheDocument();
    expect(screen.getByText('gpt-5.3-codex')).toBeInTheDocument();
});
```
`_TerminalSessionsCard.test.tsx`:
```ts
it('labels a Codex segment "Codex"', () => {
    // terminalByCli includes { cli: 'codex', sessions: 1, … }
    expect(screen.getByText('Codex')).toBeInTheDocument();
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/web exec vitest run src/components/RunEventViewer.test.tsx src/pages/AgentRunDetail.test.tsx src/pages/Runners.test.tsx src/pages/settings/ModelRegistryTab.test.tsx src/pages/analytics/_TerminalSessionsCard.test.tsx`. Expected: the viewer, run-detail and Runners tests FAIL; the registry and analytics tests may already pass from Task 2 (keep them).
- [ ] **Step 3:** Implement. If the run-detail cost row prints `$0.00` for a `null` cost, that is an existing bug in the null rendering: fix it there (render "—"), since X7 depends on it.
- [ ] **Step 4:** Run Step 2's command. Expected: PASS. Then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint && pnpm -F @atlas/web build && pnpm -F @atlas/web bundle:check`. Expected: clean and inside the budgets of ADR 0013 / 0033 (one more MUI icon and a few strings; if a budget fails, the icon import pulled in the icons barrel: import `@mui/icons-material/CodeRounded` by path as `cliIcons.ts` does for the others).
- [ ] **Step 5:** `grep -rn "codex: not implemented\|TEMP wave-4b" packages/*/src --include='*.ts' --include='*.tsx'` prints nothing.
- [ ] **Step 6:** Update the page docs.
- [ ] **Step 7:** Commit: `feat(web): Codex runs, sessions, runner chip and model registry card`.

---

### Task 8: README, ADR and the remaining docs

No code.

**Files:**
- Create: `docs/adr/<next>-codex-cli-third-dialect.md`
- Modify: `docs/adr/README.md` (index row), `README.md`, `.agents/architecture.md`, `.agents/glossary.md` (if it defines "dialect" or lists the CLIs), `.agents/coming-soon.md` (only if a row mentions more CLIs), `docs/guide/install.md` (runner prerequisites list, if it names the CLIs)

- [ ] **ADR.** Sections: Context (three CLIs, each a branch; Wave 4a's adapters); Decision (Codex is a dialect; Decisions 1–14 of this plan, each one line with its reason); the "What Codex cannot do" table verbatim; "Verified against the CLI" (the U1–U10 results from Task 1, with the CLI version they were checked on); Consequences (budgets do not cap Codex; a runner protocol bump forces a runner update; one-shots still need Claude Code); "Adding the next CLI" (fill the six `CliDialect` tables and the `AgentCli` records; add a fake; `tsc` lists the rest).
- [ ] **README.** In the prerequisites list near the Ollama bullet (line ~113): add "**Codex** (`codex`) — OpenAI's Codex CLI, optional". Line ~128: add `codex` to the list of tools that show `[skip]`. After the "Ollama (free, local models)" section, add a section "OpenAI Codex" of the same length: install and `codex login` on the runner's machine; pick `codex` as the agent's CLI and a model from Admin → Model registry → OpenAI Codex; what is different (tokens are recorded but cost is not, so budgets do not count Codex runs; item runs ignore `~/.codex/config.toml`; agents run without Codex's sandbox, as the other CLIs do; `/atlas-*` commands are not available in a Codex terminal; Resume reopens the folder's last session; memory regeneration and agent-test judging still need Claude Code).
- [ ] **`.agents/architecture.md`.** In the CLI/dialect section: three dialects, four CLIs; the Codex isolation line beside the Claude and Copilot ones (the paragraph near line 125); the terminal paragraph near line 320 (Codex gets the session token through `ATLAS_RUN_TOKEN` and `bearer_token_env_var`, not a config file).
- [ ] **Verify:** `grep -rn "claude. | .copilot. | .ollama.\b\|claude, copilot,\? \(and \|or \)\?ollama\b" README.md AGENTS.md .agents docs/guide packages/*/AGENTS.md | grep -v codex` — read each hit; a sentence that lists the CLIs must list four (a sentence about Ollama being Claude Code is fine as it is).
- [ ] **Commit:** `docs: Codex CLI (README, ADR, .agents)`.

---

## Wave gate

After Task 8, on the branch: `pnpm -r typecheck && pnpm -r lint && pnpm lint:knip`. The full release-readiness gates (`.agents/release-readiness.md`) run once before the PR is opened, with the "Last run" table updated in that PR. Before merging, one manual run on a real runner with a real `codex` login: a `quick` workflow Task whose Coder agent is set to Codex ends in a PR, and its run page shows tokens, "—" for cost and a readable timeline. Record that run's Codex version in the ADR.
