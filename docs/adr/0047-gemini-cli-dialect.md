# 0047. Gemini CLI, the Fourth CLI Dialect

**Date:** 2026-11-12
**Status:** Accepted. Read from the `@google/gemini-cli@0.68.0` package source; not yet run against a logged-in CLI (pilot P11). Raises the runner protocol to 5 (every runner must be reinstalled). Relates to 0038.

## Context

ADR 0038 added OpenAI Codex as the third dialect behind the adapters `CLI_DIALECTS` (argv), `API_DIALECTS` (cost, trace, final text, transcripts) and the small `Record<CliDialect, …>` tables in the runner and the web. Customers asked for Google's Gemini CLI (`gemini`). It is a separate binary with its own flags, its own `stream-json` event stream and its own session store, so it is a fourth dialect.

No Gemini login was available while this was built. Every fact below was read from the published 0.68.0 package (its `--help` and its bundled source), never from a live run. Each unverified item is marked `ponytail:` in the code and listed under pilot P11.

## Decision

`AgentCli` and `CliDialect` gain `'gemini'` (labels "Gemini CLI" / "Gemini"), migration `032_gemini_cli` adds it to the four `cli` CHECK constraints and seeds two models, the runner reports `gemini` in its capabilities, and `deploy/runner/Dockerfile` installs `@google/gemini-cli@0.68.0`.

13. **Agent runs:** `-p <pointer prompt> -m <model> --approval-mode yolo --output-format stream-json --skip-trust`. Item-attached runs add `--allowed-mcp-server-names atlas --extensions none`, Gemini's equivalent of Claude's `--strict-mcp-config`. The pointer prompt is Codex's ("Follow the instructions in .claude/commands/atlas-<slug>.md exactly…"), because Gemini has no non-interactive slash command. No `--sandbox`, for parity with Claude's Bash and Copilot's `--allow-all-tools`. `--skip-trust` is needed: a headless run in a folder never trusted exits 55, and an untrusted folder also drops yolo and every MCP server.
14. **Atlas MCP comes from a settings file.** The run's 0600 file in the scratch dir (never under the worktree) holds `{"mcpServers":{"atlas":{"httpUrl":"<url>","headers":{"Authorization":"Bearer ${ATLAS_RUN_TOKEN}"}}}}`, and `GEMINI_CLI_SYSTEM_SETTINGS_PATH` points at it. The `${…}` is literal: Gemini expands `$VAR`, `${VAR}` and `${VAR:-default}` in settings strings from the child's env, and every executor exports `ATLAS_RUN_TOKEN`, so the token is in neither the file nor argv. System settings override the user's and the workspace's, so a user `atlas` entry cannot shadow the run's.
15. **The machine's system settings are merged, not replaced.** Pointing `GEMINI_CLI_SYSTEM_SETTINGS_PATH` at Atlas's file would otherwise drop an enterprise's enforced policy (auth type, telemetry, MCP allowlist). The executor reads the file that variable named before (an inherited value, else `/etc/gemini-cli/settings.json`, `/Library/Application Support/GeminiCli/settings.json` or `C:\ProgramData\gemini-cli\settings.json`), adds `mcpServers.atlas` to it and writes the result to the 0600 file. The runner (`writeMcpFile`) and the in-process API executor (`mcpFileContent`) do the same merge.
16. **Effort is not passed.** Gemini has no per-run reasoning flag.
17. **Cost is tokens × a list price, never null for a run that reached `result`.** Gemini reports tokens only. `services/gemini-model-pricing.ts` holds the Gemini API list price (USD per 1M input, output and cache-read tokens, ≤200K-token tier) for the two seeded models. Cost = (input − cached) × input + cached × cache_read + output × output, per model when `result.stats.models` breaks usage down, else at `init.model`'s rate. An unknown model is priced at the dearest row, so a budget errs high. A run cut short before its `result` line has no tokens and keeps a null cost (X7). Budgets count Gemini. Codex stays null (ADR 0038 decision 6).
18. **`input_tokens` excludes the cached part** (`input_tokens − cached`), the cached part goes to `cache_read_tokens`, and thinking (`total_tokens − input_tokens − output_tokens`) is added to `output_tokens`, so the columns mean what they mean for Claude.
19. **Terminals:** start with `--session-id <uuid> -m <model>`; **Resume** runs `--resume <uuid> -m <model>`. 0.68.0 has a `--session-id` flag (G9), so each session resumes itself, not the folder's last one. The terminal does not pass `--skip-trust`: the person at the keyboard answers Gemini's own trust prompt.
20. **Terminal transcripts are not read.** Gemini files sessions under a short project id from its own registry (`~/.gemini/projects.json`), not a hash of the folder (G8), so the chat file cannot be found from the cwd alone. `TRANSCRIPT_FILES.gemini` returns nothing and `parseSessionUsage` returns null: Gemini terminal sessions show the existing "no transcript" state and no cost.
21. **The run-end detectors read `status`.** Gemini's `result` event says `status: 'success' | 'error'`, not `subtype`. The runner's `resultLine` and the API's `detectCliResultLine` read it, so a run that lingers after success is reported as exit 0, not 1.
22. **`atlas-runner configure` registers nothing for Gemini** (`MCP_CONFIG_FILE.gemini = () => null`), as for Codex.
23. **Memory regeneration and the agent-test judge still run Claude Code** for a Gemini agent (ADR 0038 decision 12).
24. **Models and presentation:** `gemini-2.5-pro` (the default, `DEFAULT_GEMINI_MODEL` in 0.68.0) and `gemini-3.5-flash` (`DEFAULT_GEMINI_FLASH_MODEL`). Icon MUI `GridViewRounded`, chart accent `ATLAS_PALETTE.cerulean`. The plan named `AutoAwesomeRounded`, but every icon lands in the startup `mui-icons` chunk, so a new icon grew every route's first visit; `GridViewRounded` is already shipped.

Reading a run (`gemini-output-parser.ts`): a run of consecutive assistant `message` deltas is one turn; each `tool_use` is a tool call named by `tool_name`, with MCP tools (`mcp_<server>_<tool>`) renamed `mcp__<server>__<tool>`; `files_touched` is the `file_path` of `write_file` and `replace`; errors are failed `tool_result`s, `error` events with severity `error`, and a `result` with status `error`; `ttft_ms` is the first assistant message's timestamp minus `init`'s; the final text is the assistant text after the last tool event; `subagent_turns` and `thinking_blocks` are null.

### What Gemini cannot do in Atlas, and how the product shows it

| Feature | Gemini | What the user sees |
|---|---|---|
| Slash-command staging | No; runs get a pointer prompt | Agent runs work; `/atlas-*` commands are Claude and Copilot only in a terminal |
| Effort | No (Decision 16) | The effort picker still saves; the README says Gemini ignores it |
| Cost in dollars | Not reported; Atlas estimates it (Decision 17) | Cost is a list-price estimate, high for free-tier and Code Assist logins; budgets count it |
| Sub-agent turns | Not reported | `subagent_turns: null` → "—" |
| Choosing the session id | Yes (`--session-id`, Decision 19) | Resume reopens that session |
| Terminal transcript and cost | No (Decision 20) | The existing "no transcript" state; no cost on the session |
| One-shot prompts | Not wired (Decision 23) | Unchanged: they need Claude Code |

## Read from the 0.68.0 package source; runtime unverified (pilot P11)

Installed with `npm install --prefix <scratch> @google/gemini-cli@0.68.0` on 2026-11-12 (darwin-arm64), outside the repo. `--version` and `--help` were run with an empty `GEMINI_CLI_HOME` and no key; everything else is read from `bundle/`. No login, no API key and no model call.

| # | Fact | Result |
|---|---|---|
| G1 | `gemini --version` prints the version, exit 0, no login | Confirmed: `0.68.0` on stdout, exit 0. |
| G2 | Settings `mcpServers.atlas.httpUrl` + `headers` from `GEMINI_CLI_SYSTEM_SETTINGS_PATH`, with `${ATLAS_RUN_TOKEN}` expanded | Source: `getSystemSettingsPath()` returns the env var when set; `resolveEnvVarsInString` expands `$VAR`, `${VAR}`, `${VAR:-default}` from `process.env`; MCP config takes `httpUrl` or `url`. **Not run against a listener.** |
| G3 | `--allowed-mcp-server-names atlas` hides other servers; `--extensions none` loads none | Source: the argv list replaces `mcp.allowed` and clears `mcp.excluded`; `ExtensionEnablementManager` treats a lone `none` as "disable all". **Not run.** |
| G4 | stream-json field names | Source (`StreamJsonFormatter`, `nonInteractiveCli`): `init {timestamp, session_id, model}`; `message {timestamp, role: user\|assistant, content, delta?}`; `tool_use {timestamp, tool_name, tool_id, parameters}`; `tool_result {timestamp, tool_id, status: success\|error, output, error?: {type, message}}`; `error {timestamp, severity: warning\|error, message}`; `result {timestamp, status: success\|error, error?: {type, message}, stats}` with `stats = {total_tokens, input_tokens, output_tokens, cached, input, duration_ms, tool_calls, models: {<model>: {total_tokens, input_tokens, output_tokens, cached, input}}}`. `input_tokens` is the prompt count including `cached`; `input` = prompt − cached; `output_tokens` is candidates only, thinking is only in `total_tokens`. **Nesting unverified against a live run.** |
| G5 | Tool names | Source: MCP tools are `mcp_<server>_<tool>` (`generateValidName`; a server name with no `_`); shell is `run_shell_command` (`command`, `description`, `dir_path`, `is_background`); file writes are `write_file` (`file_path`, `content`) and `replace` (`file_path`, `old_string`, `new_string`, `instruction`, `allow_multiple`). |
| G6 | No auth: `-p` exits non-zero without prompting | Source: `validateNonInteractiveAuth` exits **41** (`FATAL_AUTHENTICATION_ERROR`) with "Please set an Auth method in your … settings.json or specify one of the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_GENAI_USE_GCA" on stderr. With `stream-json` no `result` line is printed (only `json` gets one), so the run has a null cost. **Not run.** |
| G7 | `--skip-trust` lets yolo run in an untrusted folder | Source: the flag sets `GEMINI_CLI_TRUST_WORKSPACE=true`; without it a headless run throws `FatalUntrustedWorkspaceError` (exit **55**), and an untrusted folder overrides yolo to `default` and disables MCP servers. **Not run.** |
| G8 | Chat file location and format | **Differs from the plan.** Sessions live in `<GEMINI_CLI_HOME or ~>/.gemini/tmp/<short id>/chats/session-<YYYY-MM-DDTHH-MM>-<first 8 of session id>.jsonl` (JSONL, not one JSON document). `<short id>` comes from a registry, `~/.gemini/projects.json`; the old SHA-256-of-the-root folders are migrated to it. The folder therefore cannot be derived from the cwd (Decision 20). |
| G9 | A flag assigns a session id | **Yes**: `--session-id <id>` ("Start a new session with a manually provided UUID", `[A-Za-z0-9_-]+`), mutually exclusive with `--resume` and `--session-file`. `--resume` takes `latest`, an index or a session id. Used by Decision 19. |
| G10 | Default model names | Source: `DEFAULT_GEMINI_MODEL = "gemini-2.5-pro"`, `DEFAULT_GEMINI_FLASH_MODEL = "gemini-3.5-flash"` (preview accounts may be routed to `gemini-3-pro-preview` / `gemini-3.8-flash`). **Which names a normal login is served is unverified.** |

Exit codes from the source: 0 success, 1 general, 41 auth, 42 input, 53 turn limit, 55 untrusted folder.

## Consequences

- **Budgets cap Gemini, with an estimate.** The price is the paid API's list price. A free-tier or Code Assist login pays less or nothing, so Analytics overstates its spend and a budget stops it early. An unknown model (a preview, a model added in the registry) is priced at the dearest row until its row is added. Prompts over 200K tokens bill higher on Pro than the table says.
- **Every runner must be upgraded.** `IRunnerCapabilities` gained `gemini`, so `RUNNER_PROTOCOL_VERSION` went from 4 to 5, once. An older runner is refused until reinstalled.
- One-shot prompts (memory regeneration, the agent-test judge) still need Claude Code on the runner.
- **The machine's system settings are merged, with two gaps.** A system file Gemini can read but `JSON.parse` cannot (Gemini strips comments first) is skipped, and the Atlas run then runs without that policy. `system-defaults.json` is looked up beside `GEMINI_CLI_SYSTEM_SETTINGS_PATH`, so the machine's defaults file is not read for Atlas runs (defaults are the lowest layer, not policy). An enforced policy that disables MCP stops the run from reaching Atlas, which is the policy working.
- A Gemini run's `files_touched` keeps the paths as the model wrote them: `init` carries no cwd to strip.
- Gemini terminals store no transcript and show no cost until P11 finds the chat file by the `--session-id` prefix in its name.

### Pilot P11 (before the release)

Run one Task and one terminal on a real Gemini login with 0.68.0 and check: G2 (the listener sees `Authorization: Bearer <token>`), G3, G4 nesting (save the stream as the parser fixture), G6 and G7 exit codes, G10 served names, `git status` clean after a run (no `.gemini/` in the worktree), the thinking split in Decision 18, and the price of `gemini-3.5-flash`.
