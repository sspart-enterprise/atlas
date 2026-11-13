# 0048. OpenCode, the Fifth CLI Dialect

**Date:** 2026-11-13
**Status:** Accepted. The Wave 10 spike (Task 13) passed all five criteria against `opencode-ai@1.19.5` and a local Ollama model, in under half an hour of its four-hour timebox. Adds a capability field and no protocol bump (protocol stays 6). Relates to 0038 and 0047.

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
