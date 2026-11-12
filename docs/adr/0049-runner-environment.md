# 0049. Runner Environment

**Date:** 2026-11-12
**Status:** Accepted (Wave 11). Raises the runner protocol to 6 (every runner must be reinstalled). Relates to 0035 (shared runners) and 0041 (more than one API replica). The AI CLI login checks stay pending until pilot P12.

## Context

A runner runs jobs with the machine's own logins and tools, but Atlas could not say what a machine had beyond the AI CLIs, `git`, `gh` and `glab`. A project that builds with Java or .NET was dispatched to any runner and failed in its setup script. Machine-only settings (`JAVA_HOME`, `HTTPS_PROXY`, a private registry token) had to live in the user's shell profile, which a runner started by systemd or a login item may not read.

This is Atlas's selling point (`docs/superpowers/specs/2026-11-11-enterprise-ii-campaign.md`, Context): the AI CLIs run on runners the customer controls, with the customer's own logins. Real development needs machine setup (toolchains, SDKs, a VPN, licensed tools, local services) that a shared cloud environment cannot change safely; a runner the customer owns can. Wave 11 item 2 makes that visible and usable: a page per runner showing what the machine has, toolchain probing and required tools, a per-runner env file whose values stay on the machine, owner-edited labels, and a way to test a setup script on your own runner.

## Decisions in brief

Numbered as in the Wave 11 plan (D9, D10 and D12 are the failure hints and Get started, outside this ADR).

- **D1.** **Probe at start and on Re-check, never on a timer.** A machine's tools change when someone installs one, not on a schedule; `probed_at` shows freshness, and no idle runner does background work.
- **D2.** **Protocol 5 → 6, once.** The `hello` fields (`arch`, `tools`, `env_keys`, `env_file`, `probed_at`), the `probe` and `capabilities` messages and the `setupTest` repo op all change the wire. An older runner cannot answer `probe` or run a setup test, so it is refused with the existing "Update your runner" message rather than half-working.
- **D3.** **Old stored rows are normalized, not migrated.** `normalizeCapabilities` fills the new fields as empty wherever a row is read, because an offline runner's row predates the bump until it reconnects.
- **D4.** **AI CLI login state is `null` ("Login not checked") until verified.** Finding out must never log a user out or spend tokens; the run-time hint still catches a logged-out CLI from its own output.
- **D5.** **Toolchains by `--version`, with the env file merged.** A `PATH` or `JAVA_HOME` set only in the env file must count, and a non-zero exit (the macOS stubs) must read as not found.
- **D6.** **Required tools gate dispatch before the simulated shortcut.** Setup scripts and Script steps run for real even with AI off, so a Task must not go to a machine that cannot build it.
- **D7.** **One env file per runner, literal values, 0600, below Atlas's own variables.** Machine-only values belong to the machine; literal values avoid surprising expansion; Atlas's variables must always win so a file cannot redirect a run's token or API.
- **D8.** **Env values never reach the server.** Only key names and the path are sent, and every text field the runner reports is masked in one place, because the server stores and shows that text to other people.
- **D11.** **Setup test on the caller's own runner, nothing stored.** It answers "will my script work on my machine" without a Task, and its output is streamed to the caller only and rebuilt from re-masked lines.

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
- What is masked: every value of **8+ chars**, plus 4–7 char values whose key has a whole underscore-separated segment such as `TOKEN`, `SECRET`, `PASS`, `PASSWORD`, `KEY`, `AUTH`, `CRED`, `PIN`, `PWD` or `PAT` (so `GH_TOKEN` and `DB_PASS` match, `PATH`, `CLASSPATH`, `NODE_PATH` and `BYPASS` do not). Each is masked raw, JSON-escaped (stream-json and JSONL show `\` and `"` escaped) and URL-encoded (a proxy URL with credentials), longest first. Any other short value is logged locally once, by key name only: `env file: <KEY> is short and will not be masked`.
- The mask list is **add-only** for the life of the runner process: a Re-check adds the new values and keeps every old one, because a job started before it still holds the old values in its env.
- Output is masked **before** any cut (the command tail and step log, the test check script's 1000 chars, a one-shot's stderr tail, setup output past 8 MB), and every stream is decoded with `setEncoding('utf8')`. The `.atlas/checks/*.log` step logs are masked too.
- A **JSON line** (stream-json, JSONL transcripts) is masked inside its string tokens only, in the raw text: the line stays byte-for-byte the same apart from the masked substrings (leading whitespace, number spelling, `false`/`null` untouched), so a diff hunk or indented log line keeps its shape and the server still parses it. A token is re-encoded only if the in-place cut would break one of its escapes. Other lines are masked as text.
- **Known ceilings and exemptions** (`ponytail:` in `env-file.ts`); each was accepted in review:
  - Agent → local MCP proxy request bodies are not masked: an agent that reads its env can post a value into Atlas on purpose.
  - Other encodings: base64 (a `git.op exec` `stdout_b64`, a Basic-auth header in a curl trace), double JSON-escaping (a JSON string inside a stream-json `tool_result`), JSON `\uXXXX` escapes (Python's `ensure_ascii`, Go's `<>&`), and bash xtrace quoting of `'`.
  - A secret printed as a bare JSON number or literal (not a string) in a JSON line stays visible.
  - Part of a composite value: the password inside `HTTPS_PROXY=http://user:pw@host` is masked only where the whole URL appears.
  - Overlapping values: with `abcdefgh12` and `gh12345678`, `abcdefgh12345678` leaves `***345678`.
  - A PEM project secret's body lines are masked whatever their length; other multi-line values line by line from 8 chars.
  - Paths are masked too: a `JAVA_HOME` in a log line reads `***`. A per-key opt-out is the upgrade.
  - Structural result keys are never masked (`path`, `base_sha`, `cwd`, `paths`, branch names, PR `url`, `stdout_b64`, `json`): the server reads them back, and masking them breaks runs. A value equal to one of those is sent as is there.
  - PTY bytes are not masked. They cross the API in memory to the session owner's browser only and are never stored; the stored transcript is a `job.result` text field and is masked.
- Streams are split per line, decoded as UTF-8 per stream, so a value never straddles two messages. A line past 64 KB (stderr, setup output) is flushed early after masking and keeps the last *longest value − 1* characters back. Agent stdout gets **no forced flush**: it stays whole-line and uncapped, because cutting a stream-json line in two breaks the server's parsing of cost and outcome; masking still applies to the whole line. `redact` also masks every 8+ char line of a multi-line project secret (a PEM), since streamed output is masked line by line.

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
- **Masked paths are the ceiling.** A machine path in the env file (`JAVA_HOME`) reads `***` in logs and run reports. Over-masking is accepted (`ponytail:` in `env-file.ts`); a per-key opt-out is the upgrade.
- **No periodic probe.** A tool installed while the runner is up is not seen until someone presses Re-check or the runner restarts.
- **Login state is `null` for the four AI CLIs** until P12 verifies a status command for each; the page shows "Login not checked" and the Get started checklist counts `null` as done.
- **Labels are a routing hint, not a trust boundary** (above): they steer only the owner's own Tasks.
- **The env file is literal.** `$VAR` is not expanded, so `PATH=$PATH:/opt/x` sets the literal text; write the whole absolute list.
- A machine's toolchains, key names and probe time are visible to the runner's owner and org admins on the Runner page.
- Over-masking is accepted in text; JSON lines are masked inside strings only. Under-masking is limited to the structural keys, short values and the exemptions above.
