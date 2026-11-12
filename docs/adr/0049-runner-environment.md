# 0049. Runner Environment

**Date:** 2026-11-12
**Status:** Draft (Wave 11, Tasks 1–6). Finished in Task 17. Raises the runner protocol to 6 (every runner must be reinstalled). Relates to 0035 (shared runners) and 0041 (replicas).

## Context

A runner runs jobs with the machine's own logins and tools, but Atlas could not say what a machine had beyond the AI CLIs, `git`, `gh` and `glab`. A project that builds with Java or .NET was dispatched to any runner and failed in its setup script. Machine-only settings (`JAVA_HOME`, `HTTPS_PROXY`, a private registry token) had to live in the user's shell profile, which a runner started by systemd or a login item may not read.

## Decision

### The env file

- `~/.atlas-runner/<name>/env` (`runnerDir(name)`; `ATLAS_RUNNER_HOME` moves it). `atlas-runner configure` creates it with a header at mode 0600 and never overwrites it.
- Format: `KEY=VALUE` per line; `#` comments, blank lines and an optional `export ` prefix; the key matches `^[A-Za-z_][A-Za-z0-9_]*$`; one pair of matching quotes is stripped; the last key wins; a bad line is skipped and logged as `env file line <n> ignored: <why>`. A UTF-8 BOM is dropped. Values are **literal**: no `$VAR` expansion (so a `PATH` entry must be the whole, absolute path list), no inline `# comment` after a value, no `\n` unescaping.
- On POSIX a file with any group or other permission bit refuses to start: `<path> is readable by other users. Run: chmod 600 <path>`. On a re-check the runner keeps the env it had and logs the same line. Windows skips the check.
- Precedence, lowest first: the runner's own env (`command.run` keeps its allowlist, G-021), the env file, Atlas's own variables (`ATLAS_API_URL`, `ATLAS_RUN_TOKEN`, `ATLAS_MCP_URL`, `ATLAS_CLI_SESSION_ID`, `GIT_TERMINAL_PROMPT`, `CI`, the Ollama overrides). Project env vars and secrets never enter the env: they are text in the setup script, so a script that exports a key wins for its job.
- Every spawn goes through one helper, `withJobEnv(base, atlas)`: agent runs, terminals, one-shot prompts, `command.run`, setup scripts, every `git`/`gh`/`glab` call (`git.ts`, `repo-op.ts`, `local-rpc.ts`), the agent-test check script and the probe.

### Values never reach the server

- Only the key names (`capabilities.env_keys`) and the path (`capabilities.env_file`) are sent.
- `client.ts` masks every outgoing frame in one place (`maskOutgoing`), before a result is kept on disk for a resend:
  - `job.event` lines, a failed `job.result`'s `error`, and the **text keys** of a `job.result` at any depth (`output`, `reason`, `transcript`, `stdout`, `stderr`, `diff`, `collect_error`, `message`, `text`).
  - `hello.capabilities` and `capabilities.capabilities` (a tool's version line could print a value; each line is also capped at 200 chars).
- What is masked: every value of **8+ chars**, plus 4–7 char values whose key matches `TOKEN|SECRET|PASS|KEY|AUTH|CRED|PIN|PWD|PAT`. Each is masked raw, JSON-escaped (stream-json and JSONL show `\` and `"` escaped) and URL-encoded (a proxy URL with credentials), longest first. Any other short value is logged locally once, by key name only: `env file: <KEY> is short and will not be masked`.
- The mask list is **add-only** for the life of the runner process: a Re-check adds the new values and keeps every old one, because a job started before it still holds the old values in its env.
- Output is masked **before** any cut (the command tail and step log, the test check script's 1000 chars, a one-shot's stderr tail, setup output past 8 MB), and every stream is decoded with `setEncoding('utf8')`. The `.atlas/checks/*.log` step logs are masked too.
- A **JSON line** (stream-json, JSONL transcripts) is masked inside its string values only and re-serialised only when something changed: the server parses those lines, so a `false` or `3600` in the structure is never rewritten. Other lines are masked as text.
- **Known ceilings and exemptions** (`ponytail:` in `env-file.ts`); each was accepted in review:
  - Agent → local MCP proxy request bodies are not masked: an agent that reads its env can post a value into Atlas on purpose.
  - Other encodings: base64 (a `git.op exec` `stdout_b64`, a Basic-auth header in a curl trace), double JSON-escaping (a JSON string inside a stream-json `tool_result`), JSON `\uXXXX` escapes (Python's `ensure_ascii`, Go's `<>&`), and bash xtrace quoting of `'`.
  - A secret printed as a bare JSON number or literal (not a string) in a JSON line stays visible; a rewritten JSON line loses integer precision past 2^53. A secret in an object key is not masked.
  - Part of a composite value: the password inside `HTTPS_PROXY=http://user:pw@host` is masked only where the whole URL appears.
  - Overlapping values: with `abcdefgh12` and `gh12345678`, `abcdefgh12345678` leaves `***345678`.
  - A PEM project secret's body lines are masked whatever their length; other multi-line values line by line from 8 chars.
  - Paths are masked too: a `JAVA_HOME` in a log line reads `***`. A per-key opt-out is the upgrade.
  - Structural result keys are never masked (`path`, `base_sha`, `cwd`, `paths`, branch names, PR `url`, `stdout_b64`, `json`): the server reads them back, and masking them breaks runs. A value equal to one of those is sent as is there.
  - PTY bytes are not masked. They cross the API in memory to the session owner's browser only and are never stored; the stored transcript is a `job.result` text field and is masked.
- Streams are split per line, decoded as UTF-8 per stream, so a value never straddles two messages. A line past 64 KB (stderr, setup output) is flushed early after masking and keeps the last *longest value − 1* characters back. Agent stdout stays whole-line, uncapped: the server parses each stream-json line. `redact` also masks every 8+ char line of a multi-line project secret (a PEM), since streamed output is masked line by line.

### Probing

- At start and on the server's `probe` message (the Runner page's Re-check), never on a timer. The runner re-reads the env file, probes with it merged (so a `PATH` set there counts), and answers `capabilities`; the holding replica stores the row and kicks dispatch, and other replicas read the row (ADR 0041).
- Toolchains: `RUNNER_PROBED_TOOLS` (`node`, `pnpm`, `npm`, `python3`, `java`, `go`, `dotnet`, `docker`, `make`) plus each valid name in the runner-only `ATLAS_RUNNER_TOOLS`, run as `<tool> --version` (`java -version`, `go version`); the first non-empty line of stdout, else stderr. A non-zero exit or ENOENT means not found.
- Concurrent Re-checks join the probe already in flight (one per runner process).
- macOS ships stubs for `java`, `python3` and `make`. `java` exits 1 ("Unable to locate a Java Runtime"), so it reads as not found, correctly. `python3`/`make` without the Command Line Tools can open the GUI install prompt, as `git` already can.
- `capabilities` also carries `arch`, `env_keys`, `env_file` and `probed_at`. A row stored by an older runner is read through `normalizeCapabilities`, which fills those as empty.

### CLI login checks

`gh` and `glab` keep `auth status`. `claude`, `codex`, `copilot` and `gemini` report `null` ("Login not checked") until a command is verified to exit 0 logged in and non-zero logged out, with no prompt and no model call. Finding out must never log out a user's own CLI.

#### Verified against the CLIs

| CLI | Candidate | Logged in | Logged out | Prompted | Version | Date |
|---|---|---|---|---|---|---|
| claude | `claude auth status` | pending (P12) | pending (P12) | pending (P12) | | |
| codex | `codex login status` | pending (P12) | pending (P12) | pending (P12) | | |
| copilot | `copilot auth status` | pending (P12) | pending (P12) | pending (P12) | | |
| gemini | `gemini auth status` | pending (P12) | pending (P12) | pending (P12) | | |

### Runner labels

Labels are a **routing hint, not a trust boundary**. The owner of a personal runner sets its labels (`PATCH /api/runners/:id`), so a member can satisfy a workflow's `runner_labels` (say `deploy`, meant for a hardened shared runner) with their own laptop for their own Tasks. No privilege is gained: `runnerFit` only ever considers the owner's runners and the shared runners the project allows, and the same secrets reach the owner's runner anyway. A workflow that must run on a particular machine needs a shared runner with labels only an org admin can set.

### Required tools

`projects.required_tools` (migration 033) names toolchains a runner must report in `capabilities.tools`. `runnerFit` checks them right after labels and before the simulated shortcut (setup scripts and Script steps run for real even with AI off); the wait reason is `missing tool <name>`. Terminals, Run-now and the setup test do not enforce them.

### Test setup on my runner

`POST /api/projects/:id/repos/:repoId/setup-test` runs a repo's setup script on the caller's own runner in a detached worktree, with the env file merged, and streams the output over the `dry_run_*` SSE events to the caller only. The repo must belong to `:id`. The runner returns no output in its result; the API builds `dry_run_done` from the lines it streamed and re-masked, so nothing about the test is stored but the job row.

## Consequences

- Protocol 6: every runner must be reinstalled.
- A machine's toolchains, key names and probe time are visible to the runner's owner and org admins on the Runner page.
- Over-masking is accepted in text; JSON lines are masked inside strings only. Under-masking is limited to the structural keys, short values and the exemptions above.
