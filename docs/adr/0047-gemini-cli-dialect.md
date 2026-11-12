# 0047. Gemini CLI, the Fourth CLI Dialect

**Date:** 2026-11-12
**Status:** Accepted. Read from the `@google/gemini-cli@0.68.0` package source; not yet run against a logged-in CLI (pilot P11). Raises the runner protocol to 5 (every runner must be reinstalled). Relates to 0038.

## Context

ADR 0038 added OpenAI Codex as the third dialect behind the adapters `CLI_DIALECTS` (argv), `API_DIALECTS` (cost, trace, final text, transcripts) and the small `Record<CliDialect, …>` tables in the runner and the web. Customers asked for Google's Gemini CLI (`gemini`). It is a separate binary with its own flags, its own `stream-json` event stream and its own session store, so it is a fourth dialect.

No Gemini login was available while this was built. Every fact below was read from the published 0.68.0 package (its `--help` and its bundled source), never from a live run. Each unverified item is marked `ponytail:` in the code and listed under pilot P11.

## Decision

`AgentCli` and `CliDialect` gain `'gemini'` (labels "Gemini CLI" / "Gemini"), migration `032_gemini_cli` adds it to the four `cli` CHECK constraints and seeds two models, the runner reports `gemini` in its capabilities, and `deploy/runner/Dockerfile` installs `@google/gemini-cli@0.68.0`.

13. **Agent runs:** `-p <pointer prompt> -m <model> --approval-mode yolo --output-format stream-json --skip-trust`. Item-attached runs add `--allowed-mcp-server-names atlas --extensions none`, Gemini's equivalent of Claude's `--strict-mcp-config`. The pointer prompt is Codex's ("Follow the instructions in .claude/commands/atlas-<slug>.md exactly…"), because Gemini has no non-interactive slash command. No `--sandbox`, for parity with Claude's Bash and Copilot's `--allow-all-tools`. `--skip-trust` is needed: a headless run in a folder never trusted exits 55, and an untrusted folder also drops yolo and every MCP server.
14. **Atlas MCP comes from the user's Gemini settings, upserted before each run and terminal.** Before every Gemini run and terminal, in runner and local mode, the executor makes sure the runner user's `~/.gemini/settings.json` (Gemini's own home rule: `$GEMINI_CLI_HOME/.gemini`, else the OS home) holds `mcpServers.atlas = {"url":"${ATLAS_MCP_URL}","type":"http","headers":{"Authorization":"Bearer ${ATLAS_RUN_TOKEN}"}}`. `url` + `type: http` is 0.68.0's streamable-HTTP form; `httpUrl` is deprecated. The `${…}` are literal. Gemini expands them from the child's env when it loads its settings, and every Gemini **run** exports `ATLAS_RUN_TOKEN` and `ATLAS_MCP_URL`: the runner sets the URL to its local proxy (`<proxy>/mcp`, the endpoint Claude and Codex use), local mode to the API's MCP host; a runner terminal exports them too. The in-process (local-mode) terminal exports neither, so there the entry stays inert and that terminal has no Atlas MCP tools. So the token is never on disk or in argv. The upsert keeps every other key and is idempotent. It writes atomically, with a temp file + rename, and gives a new file mode 0600. A symlinked `settings.json` (a dotfiles repo) is written through `realpathSync`, so the link stays a link. When the rename is refused (`EPERM`/`EACCES`/`EBUSY`: on Windows, another program holds the file open) the temp file is removed and the run fails with a message that names the file and the entry to add by hand. A file that is not plain JSON is never rewritten: Gemini accepts comments, Atlas does not. Instead the run (or terminal) fails, and the message names the exact entry to add by hand. The helpers are `ensureGeminiAtlasServer` in `packages/runner/src/gemini-home.ts`, and its twin in `packages/api/src/services/gemini-home.ts`.
    - *Outside Atlas the entry is inert.* Neither variable is set in the user's own `gemini` sessions, so the `atlas` server fails to connect with a warning and nothing else changes.
    - *A user's own `atlas` entry is replaced.* Rename it to keep it.
    - *Why not a per-run file.* The first build pointed `GEMINI_CLI_SYSTEM_SETTINGS_PATH` at a per-run file and merged the machine's system file into it. Gemini 0.68.0 loads that path only when the file **and every parent directory** are root-owned and not group- or other-writable (`isFileAndDirectorySecureSync`). A temp file never is, so runs got no Atlas server, and the machine's real policy was dropped too. Atlas no longer touches `GEMINI_CLI_SYSTEM_SETTINGS_PATH`: the machine's system settings and system defaults apply untouched (F23).
15. **Effort is not passed.** Gemini has no per-run reasoning flag.
16. **Cost is tokens × a list price, never null for a run that reached `result`.** Gemini reports tokens only. `services/gemini-model-pricing.ts` holds the Gemini API list price (USD per 1M input, output and cache-read tokens, ≤200K-token tier) for the two seeded models and for the flash-lite model the CLI calls internally.
    - Cost = (input − cached) × input + cached × cache_read + output × output.
    - It is priced per model when `result.stats.models` breaks usage down, else at `init.model`'s rate.
    - A name missing from the table is priced at its family's row when the family is clear (`*flash-lite*`, `*flash*`), else at the dearest row, so a budget errs high.
    - A run cut short before its `result` line has no tokens and keeps a null cost (X7).
    - Budgets count Gemini. Codex stays null (ADR 0038 decision 6).
17. **`input_tokens` excludes the cached part** (`input_tokens − cached`), the cached part goes to `cache_read_tokens`, and thinking (`total_tokens − input_tokens − output_tokens`) is added to `output_tokens`, so the columns mean what they mean for Claude.
18. **Terminals:** start with `--session-id <uuid> -m <model>`; **Resume** runs `--resume <uuid> -m <model>`. 0.68.0 has a `--session-id` flag (G9), so each session resumes itself, not the folder's last one.
    - Gemini's resume lists only sessions with a real message, so a terminal stopped before its first prompt would exit 42 on Resume. In that case the executor starts it fresh with the same id: `geminiSessionResumable` looks for a `session-*-<id8>.jsonl` with a user or model record.
    - The terminal does not pass `--skip-trust`: the person at the keyboard answers Gemini's own trust prompt. Until the folder is trusted Gemini starts **no MCP servers**, Atlas's included (`McpClientManager` returns early). Whether trusting it mid-session loads them without a restart is a pilot P11 check.
19. **Terminal transcripts are not read.** Gemini files sessions under a short project id from its own registry (`~/.gemini/projects.json`), not a hash of the folder (G8), so the chat file cannot be found from the cwd alone. `TRANSCRIPT_FILES.gemini` returns nothing and `parseSessionUsage` returns null: Gemini terminal sessions show the existing "no transcript" state and no cost.
20. **The run-end detectors read `status`.** Gemini's `result` event says `status: 'success' | 'error'`, not `subtype`. The runner's `resultLine` and the API's `detectCliResultLine` read it, so a run that lingers after success is reported as exit 0, not 1.
21. **`atlas-runner configure` registers nothing for Gemini** (`MCP_CONFIG_FILE.gemini = () => null`). Decision 14's upsert runs before each Gemini run instead, so a runner that gains Gemini later needs no reconfigure.
22. **Memory regeneration and the agent-test judge still run Claude Code** for a Gemini agent (ADR 0038 decision 12).
23. **Models and presentation:** `gemini-2.5-pro` (the default, `DEFAULT_GEMINI_MODEL` in 0.68.0) and `gemini-3.5-flash` (`DEFAULT_GEMINI_FLASH_MODEL`). Icon MUI `GridViewRounded`, chart accent `ATLAS_PALETTE.cerulean`. The plan named `AutoAwesomeRounded`, but every icon lands in the startup `mui-icons` chunk, so a new icon grew every route's first visit; `GridViewRounded` is already shipped.

Reading a run (`gemini-output-parser.ts`): a run of consecutive assistant `message` deltas is one turn; each `tool_use` is a tool call named by `tool_name`, with MCP tools (`mcp_<server>_<tool>`) renamed `mcp__<server>__<tool>`; `files_touched` is the `file_path` of `write_file` and `replace`; errors are failed `tool_result`s, `error` events with severity `error`, and a `result` with status `error`; `ttft_ms` is the first assistant message's timestamp minus `init`'s; the final text is the assistant text after the last tool event; `subagent_turns` and `thinking_blocks` are null.

### What Gemini cannot do in Atlas, and how the product shows it

| Feature | Gemini | What the user sees |
|---|---|---|
| Slash-command staging | No; runs get a pointer prompt | Agent runs work; `/atlas-*` commands are Claude and Copilot only in a terminal |
| Effort | No (Decision 15) | The effort picker still saves; the README says Gemini ignores it |
| Cost in dollars | Not reported; Atlas estimates it (Decision 16) | Cost is a list-price estimate, high for free-tier and Code Assist logins; budgets count it |
| Sub-agent turns | Not reported | `subagent_turns: null` → "—" |
| Choosing the session id | Yes (`--session-id`, Decision 18) | Resume reopens that session; one that never got a prompt starts fresh with the same id |
| MCP in a terminal folder Gemini does not trust | No servers until the folder is trusted (Decision 18) | Gemini's own trust prompt; Atlas tools appear once trusted |
| Terminal transcript and cost | No (Decision 19) | The existing "no transcript" state; no cost on the session |
| One-shot prompts | Not wired (Decision 22) | Unchanged: they need Claude Code |

## Read from the 0.68.0 package source; runtime unverified (pilot P11)

Installed with `npm install --prefix <scratch> @google/gemini-cli@0.68.0` on 2026-11-12 (darwin-arm64), outside the repo. `--version` and `--help` were run with an empty `GEMINI_CLI_HOME` and no key; everything else is read from `bundle/`. No login, no API key and no model call.

| # | Fact | Result |
|---|---|---|
| G1 | `gemini --version` prints the version, exit 0, no login | Confirmed: `0.68.0` on stdout, exit 0. |
| G2 | An `atlas` MCP entry with `${ATLAS_MCP_URL}` / `Bearer ${ATLAS_RUN_TOKEN}` reaches the server with both expanded | Source: user settings (`$GEMINI_CLI_HOME\|~/.gemini/settings.json`) go through `resolveSettings` → `resolveEnvVarsInObject` at load, which expands `$VAR`, `${VAR}` and `${VAR:-default}` from `process.env`; an MCP entry takes `url` + `type: http` (or the deprecated `httpUrl`). **The token works only through this load-time expansion**: the MCP transport's own header expansion (`createTransportRequestInit`) runs through `sanitizeEnvironment` with redaction forced on, and `/TOKEN/i` is never allowed, so a CLI release that narrowed settings-level expansion would send the literal and get a 401. The system-settings route (`GEMINI_CLI_SYSTEM_SETTINGS_PATH`) is unusable for a per-run file: `loadSystemFile` skips any file that is not root-owned all the way up (Decision 14). **Not run against a listener.** |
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

- **Budgets cap Gemini, with an estimate.** The price is the paid API's list price. A free-tier or Code Assist login pays less or nothing, so Analytics overstates its spend and a budget stops it early. A model missing from the table is priced at its family's row (flash, flash-lite) or, when the family is unclear, at the dearest row, until its row is added; 3.x pro previews list above 2.5 Pro, so they are underpriced. Prompts over 200K tokens bill higher on Pro than the table says.
- **Every runner must be upgraded.** `IRunnerCapabilities` gained `gemini`, so `RUNNER_PROTOCOL_VERSION` went from 4 to 5, once. An older runner is refused until reinstalled.
- One-shot prompts (memory regeneration, the agent-test judge) still need Claude Code on the runner.
- **Atlas edits the runner user's `~/.gemini/settings.json`.** The `atlas` entry stays between runs and is inert outside them: no URL, so Gemini warns that it cannot connect. A file with comments is never rewritten, so the first Gemini run on such a machine fails and names the entry to add. The machine's system settings and policies apply to Atlas runs untouched. An enforced policy that disables MCP or excludes `atlas` stops the run from reaching Atlas, which is the policy working. A trusted workspace `.gemini/settings.json` in a repo that defines its own `atlas` server overrides the user entry for terminals and no-item runs.
- A Gemini run's `files_touched` keeps the paths as the model wrote them: `init` carries no cwd to strip.
- Gemini terminals store no transcript and show no cost until P11 finds the chat file by the `--session-id` prefix in its name.

### Pilot P11 (before the release)

Run one Task and one terminal on a real Gemini login with 0.68.0, and check:
- G2: the MCP server sees `Authorization: Bearer <token>`. This works only by load-time settings expansion; check it again on every CLI bump.
- G3.
- G4 nesting. Save the stream as the parser fixture.
- G6 and G7 exit codes.
- G10 served names.
- `git status` is clean after a run (no `.gemini/` in the worktree).
- `~/.gemini/settings.json` gained only the `atlas` entry.
- The thinking split in Decision 17.
- The prices of `gemini-3.5-flash` and `gemini-3.1-flash-lite`.
- A terminal in an untrusted folder: no Atlas tools until it is trusted, and whether trusting loads them without a restart.
- Resume of a terminal stopped before its first prompt starts fresh.
