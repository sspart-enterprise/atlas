# 0038. OpenAI Codex, the Third CLI Dialect

**Date:** 2026-11-11
**Status:** Accepted. Raises the runner protocol to 3 (every runner must be reinstalled).

## Context

Atlas ran agents and terminals on three CLI values: `claude`, `copilot` and `ollama`, which is Claude Code pointed at an Ollama server. Each CLI used to be a branch in the executors, the parsers and the web. Wave 4a moved everything that differs per CLI into adapters keyed by `CliDialect`: `CLI_DIALECTS` (`packages/shared/src/cli/dialects.ts`, argv and stdin for agent runs and terminals), `API_DIALECTS` (`packages/api/src/services/cli-dialects.ts`, cost, trace, final text and transcripts), and the small lookup tables beside the code that uses them. A new dialect fails to compile until each is filled.

Customers asked for OpenAI's Codex CLI (`codex`). It is a separate binary with its own flags, its own JSON event stream and its own on-disk sessions, so it is a third dialect, not a CLI-level rule like Ollama.

## Decision

Codex is a dialect: `AgentCli` and `CliDialect` gain `'codex'` (labels "OpenAI Codex" / "Codex"), migration 017 adds it to the four `cli` CHECK constraints and seeds two models, and the runner reports `codex` in its capabilities. The pinned version is `@openai/codex@0.167.1`, also installed by `deploy/runner/Dockerfile`.

1. **Agent runs give Codex no OS sandbox** (`--sandbox danger-full-access`, `-c approval_policy=never`). This is parity with Claude's unrestricted `Bash` and Copilot's `--allow-all-tools` on the user's own runner. `workspace-write` blocks network and cannot write a worktree's git directory, which lives outside the checkout, so agents could not commit. `codex exec` has no `-a` flag in 0.167.1, so approvals go through the config key.
2. **Runs on a Task ignore the user's Codex config** (`--ignore-user-config`), the equivalent of Claude's `--strict-mcp-config`: the run sees the Atlas MCP server and nothing the user registered. Runs with no Task keep the user's config, as on the other CLIs. A model provider set only in `~/.codex/config.toml` therefore does not apply to Task runs.
3. **Web search is off** (`-c web_search=disabled`) for agent runs and terminals, matching Claude's `--disallowedTools … WebFetch,WebSearch`.
4. **No named tool allow-list.** Codex has none. The guard rails are 1 to 3; the UI lists no allowed tools per agent for any CLI, so nothing is hidden.
5. **The agent's instructions reach Codex as a short stdin prompt pointing at the already-staged command file** (`.claude/commands/atlas-<slug>.md`). Codex has no non-interactive slash command. Nothing new is staged and the runner protocol's `bundle` is unchanged.
6. **Cost in dollars is `null`; tokens are recorded.** The CLI reports tokens only, and many users pay through a ChatGPT plan, so a per-token price would be invented (invariant X7 allows a documented `null`).
7. **`input_tokens` is stored without the cached part** (`input_tokens − cached_input_tokens`, floored at 0), the cached part in `cache_read_tokens`, so the columns mean what they mean for Claude. `cached_input_tokens`, `reasoning_output_tokens` and the new `cache_write_input_tokens` are optional; the last is ignored.
8. **Effort:** `none` passes no flag; any other level passes as `-c model_reasoning_effort=<level>`. The CLI does not validate the level; a model that rejects it fails the run with the API's message.
9. **Terminals cannot choose a session id.** A new session starts plain; **Resume** runs `codex resume --last`, which Codex scopes to the folder. Two standalone Codex sessions in one folder resume whichever was used last; project sessions each have their own checkout.
10. **Terminal transcripts are read on a runner only.** With `ATLAS_EXECUTION=local` a Codex session stores no transcript and the history page says it is unavailable. Runner mode is the product.
11. **`atlas-runner configure` writes nothing to `~/.codex/config.toml`.** Runs and terminals pass the server by flag (`-c mcp_servers.atlas.url=…`, `-c mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN`), so the token is in the child's env, never argv. This also avoids writing TOML.
12. **Memory regeneration and the agent-test judge still run Claude Code** for a Codex agent, as they already do for a Copilot agent. A runner with only Codex cannot do either.
13. **Seeded models:** `gpt-5.3-codex` (default) and `gpt-5.4`. Admins edit the list in Admin → Model registry → OpenAI Codex CLI.
14. **Presentation:** icon MUI `CodeRounded`, chart accent `ATLAS_PALETTE.slate60`.

Reading a run (`codex-output-parser.ts`): only `item.completed` items count; `todo_list` and `item.updated` are ignored; `collab_tool_call` counts as a tool of that name; MCP calls are named `mcp__<server>__<tool>` (`mcp__unknown` if either is missing); errors are `error` events plus items whose status is `failed`/`declined` or whose `exit_code` is non-zero plus a `turn.failed` with no `error` event before it in the same turn (an unauthenticated run prints only `turn.failed`; when an `error` came first, `turn.failed` is assumed to repeat it, unverified against a live run). A terminal's rollout is the newest `rollout-*.jsonl` under `$CODEX_HOME|~/.codex/sessions` whose first line is a `session_meta` for the session's folder, written after the terminal started; a `.jsonl.zst` (Codex's opt-in compression) is skipped.

### What Codex cannot do in Atlas, and how the product shows it

| Feature | Codex | What the user sees |
|---|---|---|
| Slash-command staging (`/atlas-<slug>`) | No. Runs get a pointer prompt instead (Decision 5). In a terminal, the staged `/atlas-*` commands are not available. | Agent runs work. `.agents/pages/23-terminal.md` and the README state that `/atlas-*` commands are Claude and Copilot only. |
| Named allowed / disallowed tools | No (Decision 4). | Nothing; ADR and README state the guard rails. |
| Cost in dollars | No (Decision 6). | Tokens shown, cost "—"; README and ADR 0034 say Codex spend is not capped by budgets. |
| Sub-agent turns in the run trace | Not reported. | `subagent_turns: null` → "—" in the trace panel, never 0. |
| Time to first token | Not reported (the stream has no timestamps). | `ttft_ms: null` → "—". |
| Per-sub-agent usage in terminal analytics | No. | The session row shows no sub-agent breakdown. |
| Choosing the session id | No (Decision 9). | Resume picks the folder's last session. |
| Terminal transcript in local mode | No (Decision 10). | Transcript panel shows its existing "no transcript" state. |
| One-shot prompts | Not wired (Decision 12). | Unchanged behaviour: they need Claude Code. |

## Verified against the CLI

Checked on `@openai/codex@0.167.1` (darwin-arm64) on 2026-11-11 from `--version`, every `--help`, `features list`, `login status`, `mcp list --json` with `-c` overrides, the app-server schema and `strings` on the native binary. No login, no API key and no model call were available, so nothing below comes from a live run.

| # | Fact | Result |
|---|---|---|
| U1 | `codex --version` prints a version, exit 0 | Confirmed; it prints `codex-cli 0.167.1` on stdout. The probe stores the raw line. |
| U2 | `mcp_servers.atlas.url` / `.bearer_token_env_var` settable with `-c`, and still applied with `--ignore-user-config` | Confirmed for the config layer (`mcp list --json` shows the server, `streamable_http`, `bearer_token`); `--ignore-user-config` skips only `config.toml`. Not run end to end. |
| U3 | A normal `codex login` still authenticates with `--ignore-user-config` | Help text only ("auth still uses `CODEX_HOME`"). **Unverified against a live run.** |
| U4 | Item field names | Names confirmed in the binary (`command_execution.exit_code`/`status`, `file_change.changes[].path`/`kind`, `mcp_tool_call.server`/`tool`/`status`, `reasoning`, `collab_tool_call`); the plan item is `todo_list`, not "plan". Statuses: `in_progress`, `completed`, `failed`, `declined`. **Nesting unverified against a live run.** |
| U5 | One `turn.completed` per `codex exec` | **Unverified against a live run.** The parser sums every `turn.completed`, so more than one is still counted correctly. |
| U6 | Interactive `codex` and `codex resume --last` accept `--model` and `-c` | Confirmed from `--help`. `resume --last` skips non-interactive sessions, which terminals are not. |
| U7 | Rollouts at `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`, first line `session_meta` with `payload.cwd` | Plain `.jsonl` by default (a `.jsonl.zst` only with an opt-in feature); `CODEX_HOME` honoured. The date folders, the uuid suffix and `payload.cwd` are **unverified against a live run.** |
| U8 | Rollout `event_msg` `token_count` lines with `info.total_token_usage` | Names confirmed in the binary; **nesting unverified against a live run.** |
| U9 | `gpt-5.3-codex` and `gpt-5.4` are served to a Codex login | **Unverified**: the model list comes from the server. |
| U10 | Windows `codex.cmd` passes `-c key=value` unchanged | **Unverified on Windows.** The npm wrapper spawns `codex.exe` with its arguments and no shell; no Atlas value has a space or a quote. |

Also unverified: the exit code of an `exec` whose turn fails, and that an unauthenticated `exec` exits instead of hanging (the fake CLI proves Atlas's side). Every parser fixture is hand-written from these names and OpenAI's published examples. The manual rows in `.agents/release-readiness.md` section 6 check each of these on a real login before the release.

## Consequences

- **Budgets do not cap Codex.** A Codex run's cost is `null` and counts as $0 toward every budget (ADR 0034, known limits). Analytics shows its tokens, not its cost. A Codex login on a shared runner is spent by every project that uses the runner and is not capped by budgets. Follow-up options: a token-denominated cap, or an org setting that keeps Codex off shared runners.
- **Every runner must be upgraded.** `IRunnerCapabilities` gained `codex`, so `RUNNER_PROTOCOL_VERSION` went from 2 to 3. A server on this release refuses an older runner with "Update your runner: … protocol 3 …" until it is reinstalled from My runners (`npm i -g …/runner/atlas-runner.tgz`, or `docker restart` for the shared-runner image). Without the bump an old runner would be sent `cli: 'codex'` jobs it cannot run.
- One-shot prompts (memory regeneration, the agent-test judge) still need Claude Code on the runner.
- A Codex run's `files_touched` keeps the absolute paths `file_change` reports, since the exec stream has no cwd to strip; agent-test expectations match by substring, so a `files_untouched` term that appears in the workspace path would hit.

### Known limits

- **Formats unverified against a live run.** The U3, U4 nesting, U5, U7, U8, U9 and U10 items above, the failing and unauthenticated exit behaviour, whether `changes[].path` is absolute, and whether the pointer prompt (Decision 5) is followed. The release-readiness manual rows cover each one; record the Codex version of that run here.
- **Null cost.** See the first consequence.
- **A user `[mcp_servers.atlas]` entry can conflict.** Terminals and runs with no Task load `~/.codex/config.toml`. If it already defines an `atlas` server, for example a stdio one with `command`, Atlas's `-c mcp_servers.atlas.url=…` is merged into it and Codex may refuse the server or fail to reach Atlas. Task runs are unaffected (`--ignore-user-config`). The install guide tells users to remove or rename that entry.
- **Terminal transcripts are found by a heuristic.** Codex cannot be told a session id, so the runner takes the newest rollout for the session's folder among the last 50 by mtime, skipping rollouts last written before the terminal started. Two Codex sessions open in the same folder at the same time can still be matched to each other's rollout, and when the runner restarted between start and stop it no longer knows the start time and falls back to the newest match. The runner lists `~/.codex/sessions` recursively but stats only the 200 newest rollouts by name (names start with their creation timestamp), so a terminal kept open while 200 newer Codex sessions start loses its transcript.
- **Codex terminals prompt for approvals.** Terminals pass no sandbox or approval flags, so the TUI keeps Codex's own defaults and asks before acting; Claude and Copilot terminals do not. This is stricter, not weaker, than the other CLIs.
- **Protocol 3.** Until each runner is reinstalled it is refused and takes no work (see Consequences).

## Adding the next CLI

1. Add the value to `AgentCli` and, if it is a new binary, `CliDialect` (`packages/shared/src/types/index.ts`) and `AGENT_CLIS`.
2. Fill the six `CliDialect` tables: `CLI_DIALECTS` (shared), `API_DIALECTS` and `SUBAGENT_INGEST` (api), `TRANSCRIPT_FILES` and `MCP_CONFIG_FILE` (runner), `RUN_EVENT_SOURCE` (web, plus its `PREVIEW` / `DEFAULT_VIEW` rows for a new event source).
3. Fill the `AgentCli` records: `CLI_DIALECT`, `CLI_LABEL`, `CLI_SHORT_LABEL`, `DEFAULT_MODEL_BY_CLI`, `FALLBACK_MODEL_BY_CLI`, and the web's `CLI_ICON`, `MODEL_NAME_PLACEHOLDER`, `CLI_META`, `CLI_ACCENT`.
4. Probe it by hand in `packages/runner/src/probe.ts`, add a field to `IRunnerCapabilities` and bump `RUNNER_PROTOCOL_VERSION`.
5. Add a migration for the `cli` CHECK constraints and seed models; add a fake CLI to `packages/api/tests/runner-e2e/`.
6. `pnpm -r typecheck` lists whatever is left.
