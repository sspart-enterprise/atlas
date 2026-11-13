# 0048. OpenCode, the Fifth CLI Dialect

**Date:** 2026-11-13
**Status:** Accepted. The Wave 10 spike (Task 13) passed all five criteria against `opencode-ai@1.19.5` and a local Ollama model, in under half an hour of its four-hour timebox (Task 14 then built the dialect). Adds a capability field and no protocol bump (protocol stays 6). Relates to 0038 and 0047.

## Context

ADR 0038 and ADR 0047 added Codex and Gemini behind the dialect adapters. The spec makes OpenCode (`opencode`, sst/opencode) a fifth CLI only if a time-boxed spike shows it fits the way Atlas runs a CLI. The plan fixed five pass criteria before the spike began:

1. One JSON event per tool call, with a status that reads completed or error.
2. Input and output token counts per run.
3. A non-zero exit when the model call fails, and when no provider is logged in.
4. No interactive prompt under `run` with stdin closed, while it edits a file and runs a shell command.
5. An `mcp.atlas` remote entry whose header reads `{env:ATLAS_RUN_TOKEN}`, loaded from config named by an env var, reaches a loopback listener with the token expanded.

## Spike: run against the CLI (2026-11-13)

- **Install.** `npm i -g --prefix <scratch>/opencode opencode-ai@1.19.5`. 1.19.5 was `latest`. The npm package is a wrapper; its postinstall links the platform binary (`opencode-darwin-arm64`).
- **Isolation.** Every run had `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` pointed at scratch folders, and no cloud API key in the env.
- **Provider.** The local Ollama server (0.40.14), model `qwen2.5:7b`, declared as an `@ai-sdk/openai-compatible` provider named `ollama` (`baseURL http://127.0.0.1:11434/v1`). The run's model id is `ollama/qwen2.5:7b`.
- **Repo.** A throwaway git repo outside the Atlas tree.
- **Listener.** A loopback HTTP listener that logged each request's `Authorization` header and answered MCP `initialize`, `tools/list` and `tools/call`.

| # | Criterion | Command | Seen | Verdict |
|---|---|---|---|---|
| 1 | One event per tool call, with a status | `ATLAS_RUN_TOKEN=tok-e2e OPENCODE_CONFIG=<cfg> opencode run --format json -m ollama/qwen2.5:7b '<call atlas_getItem, write hello.txt, run ls, reply done>' </dev/null` | One `{"type":"tool_use",…,"part":{"tool":"atlas_getItem"\|"write"\|"bash","callID",…,"state":{"status":"completed"\|"error","input",…,"output"\|"error",…}}}` line per call. The line comes when the call has finished, so there is no separate "started" event. An earlier run's bad path gave `"status":"error","error":"Unknown: FileSystem.writeFile (/hello.txt)"` | **Pass** |
| 2 | Token usage | same run | Every model step ends with `{"type":"step_finish","part":{"reason":"tool-calls"\|"stop","tokens":{"total","input","output","reasoning","cache":{"read","write"}},"cost"}}`. The run total is the sum over steps. `input` excludes `cache.read`: 2046 + 127 + 4 = 2177 = `total`, and a later step reported `input: 12, cache.read: 2038` | **Pass** |
| 3a | Non-zero exit: bad model id | `… -m ollama/no-such-model 'say hi'` | exit **1**. Stdout carried one `{"type":"error","error":{"name":"UnknownError","data":{"message":"Unexpected server error. Check server logs for details.","ref":"err_…"}}}`. `--print-logs` shows the cause on stderr: `ProviderModelNotFoundError` | **Pass** |
| 3b | Non-zero exit: the model call fails | a configured model the Ollama server lacks (`ollama/ghost:1b`) | exit **1**. Stdout carried `{"type":"error","error":{"name":"APIError","data":{"message":"model 'ghost:1b' not found","statusCode":404,…}}}` | **Pass** |
| 3c | Non-zero exit: no provider logged in | empty `HOME`/XDG folders, no config, `-m anthropic/claude-sonnet-5` | exit **1**, at once, with the same `UnknownError` line. The cause is `ProviderModelNotFoundError`: a provider with no credentials lists no models | **Pass** |
| 4 | No prompt under `run`, stdin closed | criterion 1's run (`permission` allow-all in the config), and again with no `permission` key and `--auto` | Both finished (exit 0) after a `write` and a `bash` call, one of them writing outside the project folder. Without `--auto` and with a permission that would ask, the call is rejected (`"The user rejected permission to use this specific tool call."`) and the run goes on: it never waits | **Pass** |
| 5 | MCP from config named by env, token from env | criterion 1's run: `OPENCODE_CONFIG` names a file with `mcp.atlas = {"type":"remote","url":"http://127.0.0.1:<port>/mcp","headers":{"Authorization":"Bearer {env:ATLAS_RUN_TOKEN}"}}` | Every request (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`, the SSE `GET`s) arrived with `Authorization: Bearer tok-e2e`. The MCP tool reached the model as `atlas_getItem`. The listener saw `tools/call` with `name: "getItem"` | **Pass** |

**Verdict: PASS (5 of 5).** `packages/api/src/services/__fixtures__/opencode-run.jsonl` is criterion 1's stream with its paths replaced by `/work/repo`.

### Other facts found in the spike

- **Where config comes from.** OpenCode reads these env vars: `OPENCODE_CONFIG` (a file), `OPENCODE_CONFIG_CONTENT` (inline JSON), `OPENCODE_CONFIG_DIR`, `OPENCODE_PERMISSION`, `OPENCODE_DISABLE_PROJECT_CONFIG` and `OPENCODE_DB`. All config sources are merged.
  - `OPENCODE_CONFIG_CONTENT` expands `{env:…}` in both `url` and `headers`. It merges with the user's global config: the provider came from `$XDG_CONFIG_HOME/opencode/opencode.json`, and the MCP entry came from the env.
  - **Precedence matters for the token.** A repo `opencode.json` that defines its own `atlas` beats `OPENCODE_CONFIG`: the token went to the repo's URL. It does **not** beat `OPENCODE_CONFIG_CONTENT`: the repo's URL was never called.
- **No ownership rule.** A 0600 `OPENCODE_CONFIG` file in an `os.tmpdir()` `mkdtemp` folder, owned by the user, was loaded. Gemini's root-owned rule (ADR 0047 decision 14) has no OpenCode equivalent.
- **Nothing in the worktree.** `git status` was clean after each run. OpenCode writes no `.opencode/` folder unless asked to.
- **Sessions are stored in SQLite.** They live in `$XDG_DATA_HOME/opencode/opencode.db` (with `-wal`/`-shm`), not in per-session files. There are also `snapshot/`, `repos/` and `log/`. Every event carries `sessionID` (`ses_…`).
- **Session ids.** No flag names a new session. `-s/--session <id>` continues an existing one, and `-c/--continue` continues the folder's last.
- **Flags of `opencode run` in 1.19.5.**
  - `--format default|json`, `-m/--model provider/model`, `--agent`, `--variant` (provider-specific reasoning effort), `--auto` (approve every permission not explicitly denied), `--pure` (no external plugins), `-c`, `-s`, `--fork`, `-f/--file`, `--title`, `--attach`, `--dir`, `--port`, `--thinking` and `-i/--interactive`.
  - The message is positional.
  - Nothing hides the user's own MCP servers for one run.
- **A run with no `-m` and no login does not fail.** It answered "Hi" from OpenCode's own keyless hosted model (`opencode/big-pickle`). Atlas always passes `-m`.
- **Exit codes.** 0 when the run finishes, including when a tool call errored or a permission was rejected. 1 when it cannot start or the model call fails. No `result` event is printed: the process exits after the last `step_finish` (`reason: "stop"`).
- **`cost`.** Each `step_finish` has a `cost`. It was `0` for the local model; for hosted models it is a models.dev price.

## Decision

`AgentCli` and `CliDialect` gain `'opencode'` (labels "OpenCode" / "OpenCode"). Migration `034_opencode_cli` adds it to the four `cli` CHECK constraints and seeds one model. The runner reports `opencode` in its capabilities and probes `opencode --version`. `deploy/runner/Dockerfile` installs `opencode-ai@1.19.5`. `IRunnerCapabilities.opencode` is a new field but **not a protocol bump**:
- The protocol stays at 6.
- `normalizeCapabilities` reads a hello that lacks the field as `false`. A runner without OpenCode is never sent an OpenCode job, so an older runner is safe.
- The plan's global constraints rule out a second bump in this wave.

The decisions below follow ADR 0047's numbering (13–23, plan Decisions 13–25) with OpenCode's own facts.

13. **Agent runs:** `opencode run --format json -m <provider/model> --auto --print-logs --log-level ERROR <pointer prompt>`.
    - The pointer prompt is Codex's and Gemini's, and it is the last positional.
    - `--auto` gives the same parity as Claude's Bash and Copilot's `--allow-all-tools`. Without it, `run` rejects each permission that would ask: it does not hang, but it does no work.
    - `--print-logs --log-level ERROR` puts the cause of a failed start on stderr. Stdout alone says only "Unexpected server error". At that level a run that succeeds printed nothing to stderr in the spike.
    - Item runs and runs with no item get the same argv. No flag hides the user's own MCP servers for one run.
14. **Atlas MCP comes from `OPENCODE_CONFIG_CONTENT`, never from a file.** `CLI_DIALECTS.opencode.mcpEnv` is the constant `{"mcp":{"atlas":{"type":"remote","url":"{env:ATLAS_MCP_URL}","headers":{"Authorization":"Bearer {env:ATLAS_RUN_TOKEN}"}}}}`.
    - `ICliDialectSpec` gained the optional `mcpEnv` field. Every executor that exports `ATLAS_RUN_TOKEN` and `ATLAS_MCP_URL` spreads it into the child's env: the runner's agent run and terminal, and the API's local agent run. OpenCode fills both references from that env, so the token is in neither argv nor any file.
    - Why not `OPENCODE_CONFIG` pointing at the run's 0600 file:
      - A repo's own `opencode.json` outranks `OPENCODE_CONFIG`. The spike showed a repo-defined `atlas` receiving the token.
      - `OPENCODE_CONFIG_CONTENT` outranks project config.
      - There is no ownership rule like Gemini's, so a temp file would have loaded. The file would simply have lost to the repo's config.
    - Nothing is written to the user's OpenCode config, and the user's own providers and settings still load.
    - The in-process (local-mode) terminal exports neither variable, so it gets no `mcpEnv`. It has no Atlas MCP tools, as for the other CLIs.
15. **Effort is not passed.** `--variant` names differ per provider, and a wrong one fails the run.
16. **Cost is `null`; tokens are recorded** (plan Decision 25). `step_finish.cost` is a models.dev price, wrong for subscription and local providers. Budgets do not count OpenCode runs.
17. **Token columns.**
    - `input_tokens` is the sum of `step_finish.tokens.input`, which already excludes `cache.read`.
    - `cache_read_tokens` is `cache.read` and `cache_creation_tokens` is `cache.write`.
    - `output_tokens` is `output + reasoning`.
    - A run with no `step_finish` has a null cost row.
18. **Terminals:** they start with `-m <model>`. **Resume** runs `--continue -m <model>`, the folder's last session, because no flag names a new session. `cliSessionId` is unused, as with Codex.
19. **Terminal transcripts are not read.** OpenCode keeps sessions in one SQLite database, not in a file per session. So `TRANSCRIPT_FILES.opencode` returns nothing, `sessionTranscriptPath` returns null and `parseSessionUsage` returns null.
20. **No run-end detector change.** OpenCode prints no `result` line and exits by itself after the last `step_finish`, so the exit code decides.
21. **`atlas-runner configure` registers nothing for OpenCode** (`MCP_CONFIG_FILE.opencode = () => null`).
22. **Memory regeneration and the agent-test judge still run Claude Code** for an OpenCode agent.
23. **Models and presentation.**
    - One seeded model: `ollama/qwen2.5:7b`, the id the spike ran. It works only where the user declared an `ollama` provider; any other provider's `provider/model` id is added in the model registry.
    - Icon `DataObjectRounded`; chart accent `ATLAS_PALETTE.eggplant`.
    - Install and login hint: `npm i -g opencode-ai` / `opencode auth login`.

Reading a run (`opencode-output-parser.ts`):
- One turn per `step_start`.
- One tool call per `tool_use`, named by `part.tool`. MCP tools (`<server>_<tool>`, e.g. `atlas_getItem`) are renamed `mcp__<server>__<tool>`; OpenCode's own tool names have no `_`.
- Errors are `tool_use` with `state.status: error`, plus `error` events.
- `files_touched` is the `filePath` of `write` and `edit`.
- `ttft_ms` is the first `text` or `tool_use` minus the first event.
- The final text is the `text` parts after the last `tool_use`.
- `subagent_turns` and `thinking_blocks` are null.

### What OpenCode cannot do in Atlas, and how the product shows it

| Feature | OpenCode | What the user sees |
|---|---|---|
| Slash-command staging | No; runs get a pointer prompt | Agent runs work; `/atlas-*` commands are Claude and Copilot only in a terminal |
| Effort | No (Decision 15) | The effort picker still saves; the guide says OpenCode ignores it |
| Cost in dollars | Not trusted (Decision 16) | Tokens are shown and cost is "—"; budgets do not count OpenCode runs |
| Isolating an item run from the user's MCP servers and plugins | No per-run flag | Item runs also see the user's own servers and plugins; Atlas's `atlas` entry still wins |
| Choosing the session id | No (Decision 18) | Resume continues the folder's last session |
| Terminal transcript and cost | No: sessions are in a database (Decision 19) | The existing "no transcript" state; no cost on the session |
| A useful error on stdout when it cannot start | No ("Unexpected server error") | The cause is in the step output from `--print-logs` (for example `Model not found: <id>` with no login) |
| One-shot prompts | Not wired (Decision 22) | Unchanged: they need Claude Code |

## Consequences

- OpenCode spend is invisible to budgets and Analytics dollars. Tokens are still counted.
- **No reinstall needed.** Runners on protocol 6 that predate this change keep working; they report `opencode: false` until upgraded. An OpenCode **terminal** started on such a runner fails at once (its dialect table has no `opencode`), as a terminal for a CLI the machine lacks does; nothing hangs.
- **Install scripts must be allowed.** npm 12 blocks install scripts by default, and `opencode-ai` needs its postinstall to link the platform binary: install with `--allow-scripts=opencode-ai`. The runner image's npm 10 runs it.
- **An Atlas run with no provider logged in fails at once with exit 1.** A user's own `opencode run` with no `-m` and no login silently uses OpenCode's keyless hosted model. Atlas always passes `-m`, so its runs never do.
- `files_touched` keeps the paths as the model wrote them: no event carries the cwd.
- A server name containing `_` splits at the first underscore in the trace (`ponytail:` in the parser).

### Pilot P13 (before the release)

The spike used a local Ollama model only. On a runner with a hosted provider logged in, check:
- A Task ends in a PR.
- Token counts and the `step_finish` nesting still match.
- `--print-logs` names the cause when the provider's key is revoked.
- A repo `opencode.json` that defines `atlas` is ignored.
