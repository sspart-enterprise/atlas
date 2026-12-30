# @atlas/runner — AI Rules

## Responsibility

`atlas-runner`, the program that runs on a machine in the org: a person's laptop or an always-on shared server (Atlas, ADR 0032, ADR 0035).
It connects outbound to the Org server over one WebSocket (`/api/runners/connect`) and executes the
jobs the server sends with **the machine's own** git, `gh`/`glab` and AI-CLI logins (a person's on a personal runner, a bot account's on a shared one): checkouts, git steps,
Script-step commands and agent CLI runs, plus (P4) terminal PTYs relayed through the server, one-shot
prompts, agent-test workspaces and local questions (folders, reveal). It also hosts the local MCP + API proxy agents talk to.

It never touches Postgres, never decides routing, and never holds secrets beyond one job: the server
sends what a job needs (staged files, setup scripts with secrets substituted, the values its setup scripts substituted, to mask, a run
token) and the runner forgets it when the job ends.

```
src/
├── cli.ts         → `atlas-runner configure | run`: argv, plus the terminal ask/spawn the wizard is given
├── configure.ts   → device-code registration, saves ~/.atlas-runner/<name>/config.json (0600), then
│                    registers the `atlas` MCP server (its local proxy URL) in ~/.claude.json and
│                    ~/.copilot/mcp-config.json for the CLIs probe finds (the repo
│                    bootstrap scripts no longer do this). Codex and Gemini are not
│                    registered: Codex runs and terminals get Atlas by `-c` flags; Gemini's
│                    get an `atlas` entry upserted into ~/.gemini/settings.json before
│                    each start (gemini-home.ts), and outside Atlas the proxy would
│                    answer 401
├── wizard.ts      → interactive `configure` (flags missing + a TTY): questions, then git identity / gh+glab /
│                    AI CLI checks with fixes, machine variables, the device-code flow above, then
│                    "Start the runner now?". All I/O injected (`IWizardDeps`); cli.ts supplies the terminal.
│                    gh's token from `GET /api/runner/github-token` goes to `gh auth login --with-token` on stdin only;
│                    Jira's state from `GET /api/runner/connections` (no tokens) is printed before the start prompt
├── config.ts      → config file load/save (ATLAS_RUNNER_HOME moves the root)
├── git-identity.ts→ git identities (ADR 0066): `withJobIdentity` wraps every job in client.ts and puts the identity its repos name
│                    into the job's env through `withJobEnv`; bot tokens are minted here, `gh` logins read with `gh auth token`
├── env-file.ts    → the runner's env file (~/.atlas-runner/<name>/env): parse, 0600 check, withJobEnv for every
│                    spawn, and the masks applied to everything the runner reports (ADR 0049; `summary`, `vars` and `outputs` are masked text keys since protocol 7)
├── client.ts      → startRunner(): socket, hello/heartbeat/reconnect, job dispatch, result buffer
├── layout.ts      → where a run's clones and checkouts live (deterministic from repos + branch)
├── git.ts         → checkout.prepare and git.op (per-repo lock); openPr through gh, or glab for `provider: 'gitlab'`
├── command.ts     → command.run (Script steps): payload `env` (ATLAS_VAR_*, below the runner's own env), a 0600 `$ATLAS_OUTPUT` temp file parsed into `outputs` (masked, protocol 7), output redaction
├── step-exec.ts   → `step.exec` (protocol 7): a workflow HTTP step (no redirects, 30 s default timeout clamped to 1-300, body streamed and cut at 1 MiB, var values URL-encoded in the URL and no secrets there, secrets sent with the job, error text is the kind only) or Extract step (glob in the realpath'd checkout, 1 MiB per file, node_modules/.git skipped) on this machine; `job.cancel` aborts it through the job's AbortSignal; the pure parts (limits, result and summary text, URL building, the capped body read `readCappedBody`) come from `@atlas/shared` `workflows/actions.ts`; the result is masked with every secret it was sent plus env-file values. Mirrors api `services/workflow-actions.ts`: change both together
├── agent-run.ts   → agent.run: staging bundle, setup scripts, claude/copilot/ollama/codex/gemini/opencode spawn or simulation (OpenCode gets OPENCODE_CONFIG_CONTENT from the dialect's mcpEnv)
├── gemini-home.ts → ensureGeminiAtlasServer (upserts the env-expanded `atlas` entry into ~/.gemini/settings.json; refuses a file with comments) and geminiSessionResumable (Resume of an empty session starts fresh); twin in api services/gemini-home.ts
├── mcp-proxy.ts   → 127.0.0.1 MCP + /api proxy that accepts only live jobs' run tokens (and live terminal session tokens)
├── terminal.ts    → `terminal` job: PTY host (node-pty), viewers, attach snapshot, idle, transcript read on kill
├── screen-state.ts→ headless xterm mirror for the attach snapshot
├── oneshot.ts     → `prompt.oneshot` (memory regeneration, test judge); simulated when AI is off
├── local-rpc.ts   → `local.rpc`: fs.list/stat/join/home (folder picker), reveal, gh.prView (gh, or `glab api` for GitLab)
├── repo-op.ts     → `repo.op`: agent-test workspace open/collect, test check script, setupTest (a setup script in a throwaway worktree, streamed)
└── probe.ts       → capabilities reported in hello (AI CLI logins via `LOGIN_CHECKS`: only `claude auth status` so far; the rest report null)
```

CLI argv comes from `CLI_DIALECTS` in `@atlas/shared`; per-dialect disk paths are the `Record<CliDialect, …>` tables in `terminal.ts` (`TRANSCRIPT_FILES`) and `configure.ts` (`MCP_CONFIG_FILE`).

## Hard rules

- Message and payload types come from `@atlas/shared` (`runner-protocol/`) — never redeclare them here.
- Git uses the user's own credential helper and identity, unless the job's repos name a git identity set up on this machine (ADR 0066). Keep `GIT_TERMINAL_PROMPT=0` so a missing
  login fails fast. Never add `http.extraheader`, never take a token from the server, and never fall back to another login when a named identity fails.
- A job's secrets (`setup`, `redact`, `run_token`) are never written anywhere but the job's own temp
  files, which are deleted when the job ends.
- Protocol 7 (ADR 0059): `command.run` returns `outputs` only from the `$ATLAS_OUTPUT` file the runner itself created (0600, deleted in `finally`); a payload `env` can never override PATH, CI, `ATLAS_OUTPUT` or the env file. `step.exec` never logs its payload (it carries secrets). A protocol change to HTTP/Extract safety rules must be made in `step-exec.ts` and api `services/workflow-actions.ts` together.
- Every job handler must be idempotent on a resent `job.start` (`client.ts` already dedupes by id).
- Agent steps run the real CLIs by default; only `ATLAS_AI_ENABLED=false` makes them simulated.
- `glab` only ever talks to the GitLab host it is configured for (`glab config get host`: `GITLAB_HOST`, else its config, else its default). `assertGlabHost` refuses an MR or repo URL on any other host before glab runs, because a `GITLAB_TOKEN` in the env would go to whatever host glab is pointed at. `openPr` passes the server's repo URL as `--repo` (the host just checked), and `glab api` gets `--hostname=<host>` as one argv token. Never pass a token in argv. A self-managed GitLab needs `GITLAB_HOST` set on the runner.

## The env file (ADR 0049)

`~/.atlas-runner/<name>/env` (`runnerDir(name)` + `/env`; `ATLAS_RUNNER_HOME` moves it) holds machine-only variables: `JAVA_HOME`, `HTTPS_PROXY`, a private registry token. `configure` creates it empty with a header at 0600 and never overwrites it. Format: `KEY=VALUE` per line, `#` comments, optional `export `, one pair of matching quotes stripped, last key wins, a BOM dropped, values literal (no `$VAR` expansion, no inline comments); a bad line is skipped with `env file line <n> ignored: <why>`. On POSIX a file others can read stops `run`: `<path> is readable by other users. Run: chmod 600 <path>`.

- **Every spawn** goes through `withJobEnv(base, atlas)`: agent runs, terminals, one-shots, `command.run` (on top of its allowlist), setup scripts, every `git`/`gh`/`glab` call (`git.ts`, `repo-op.ts`, `local-rpc.ts`), the test check script and the probe. Never spawn with a bare `process.env`.
- **Precedence**, lowest first: the runner's own env (or `command.run`'s allowlist), the env file, Atlas's own variables (`ATLAS_API_URL`, `ATLAS_RUN_TOKEN`, `ATLAS_MCP_URL`, `ATLAS_CLI_SESSION_ID`, `GIT_TERMINAL_PROMPT`, `CI`, the Ollama overrides), which always win. A setup script that exports a key wins for its job.
- **Values never leave the machine.** Only the key names and the path go in `hello`/`capabilities`. `client.ts` `maskOutgoing` masks every value of 8+ chars (4+ when a whole `_`-separated segment of the key looks secret: `TOKEN`, `SECRET`, `PASS`, `KEY`, `AUTH`, `CRED`, `PIN`, `PWD`, `PAT`…; never `PATH`/`CLASSPATH`), raw, JSON-escaped and URL-encoded, as `***` in job event lines, a failed job's error, a result's text keys (`maskJobResult`: `output`, `reason`, `transcript`, `stdout`, `stderr`, `diff`, `collect_error`, `message`, `text`; never structural keys like `path`, `base_sha`, `cwd`, `url`) and the capability frames. Shorter values are logged locally by key name only. The mask list is add-only per process (a Re-check never unmasks an old value); output is masked before any cut; a JSON line is masked inside its string tokens in the raw text, never re-serialised, so it stays byte-for-byte apart from the masked substrings. Streams are split per line (`lineBuffer`, UTF-8 decoded) so a value is never cut between two messages. PTY bytes are not masked (the owner's own screen, never stored).
- `ATLAS_RUNNER_TOOLS` (comma-separated, read only by the runner) adds toolchains to the probe.

## Distribution

Users install the runner from their server: `GET /runner/atlas-runner.tgz` (API `services/runner-package.ts`)
packs `bin/` + `src/` (no tests) with `@atlas/shared` and `@atlas/mcp` copied into `node_modules/` as
`bundleDependencies`, their third-party deps hoisted into one `package.json`, version = the server's
`ATLAS_VERSION`. So: a new third-party import here (or in shared/mcp) must be a `dependencies` entry,
and a new workspace dependency must be added to that bundle list.

`deploy/runner/` holds the headless packaging: a `Dockerfile` + `entrypoint.sh` (CLIs baked in, the runner package installed from the server at start) and the `atlas-runner@.service` systemd unit.
