# @atlas/runner — AI Rules

## Responsibility

`atlas-runner`, the program each user runs on their own machine (Atlas Enterprise, ADR 0032).
It connects outbound to the Org server over one WebSocket (`/api/runners/connect`) and executes the
jobs the server sends with **that user's own** git, `gh` and AI-CLI logins: checkouts, git steps,
Script-step commands and agent CLI runs, plus (P4) terminal PTYs relayed through the server, one-shot
prompts, agent-test workspaces and local questions (folders, reveal). It also hosts the local MCP + API proxy agents talk to.

It never touches Postgres, never decides routing, and never holds secrets beyond one job: the server
sends what a job needs (staged files, setup scripts with secrets substituted, a redaction list, a run
token) and the runner forgets it when the job ends.

```
src/
├── cli.ts         → `atlas-runner configure | run` (argv only; no logic)
├── configure.ts   → device-code registration, saves ~/.atlas-runner/<name>/config.json (0600), then
│                    registers the `atlas` MCP server (its local proxy URL) in ~/.claude.json and
│                    ~/.copilot/mcp-config.json for the CLIs probe finds (the repo
│                    bootstrap scripts no longer do this)
├── config.ts      → config file load/save (ATLAS_RUNNER_HOME moves the root)
├── client.ts      → startRunner(): socket, hello/heartbeat/reconnect, job dispatch, result buffer
├── layout.ts      → where a run's clones and checkouts live (deterministic from repos + branch)
├── git.ts         → checkout.prepare and git.op (per-repo lock)
├── command.ts     → command.run (Script steps), output redaction
├── agent-run.ts   → agent.run: staging bundle, setup scripts, claude/copilot/ollama spawn or simulation
├── mcp-proxy.ts   → 127.0.0.1 MCP + /api proxy that accepts only live jobs' run tokens (and live terminal session tokens)
├── terminal.ts    → `terminal` job: PTY host (node-pty), viewers, attach snapshot, idle, transcript read on kill
├── screen-state.ts→ headless xterm mirror for the attach snapshot
├── oneshot.ts     → `prompt.oneshot` (memory regeneration, test judge); simulated when AI is off
├── local-rpc.ts   → `local.rpc`: fs.list/stat/join/home (folder picker), reveal
├── repo-op.ts     → `repo.op`: agent-test workspace open/collect, test check script
└── probe.ts       → capabilities reported in hello
```

## Hard rules

- Message and payload types come from `@atlas/shared` (`runner-protocol/`) — never redeclare them here.
- Git uses the user's own credential helper and identity. Keep `GIT_TERMINAL_PROMPT=0` so a missing
  login fails fast. Never add `http.extraheader` or a bot identity.
- A job's secrets (`setup`, `redact`, `run_token`) are never written anywhere but the job's own temp
  files, which are deleted when the job ends.
- Every job handler must be idempotent on a resent `job.start` (`client.ts` already dedupes by id).
- Agent steps run the real CLIs by default; only `ATLAS_AI_ENABLED=false` makes them simulated.

## Distribution

Users install the runner from their server: `GET /runner/atlas-runner.tgz` (API `services/runner-package.ts`)
packs `bin/` + `src/` (no tests) with `@atlas/shared` and `@atlas/mcp` copied into `node_modules/` as
`bundleDependencies`, their third-party deps hoisted into one `package.json`, version = the server's
`ATLAS_VERSION`. So: a new third-party import here (or in shared/mcp) must be a `dependencies` entry,
and a new workspace dependency must be added to that bundle list.
