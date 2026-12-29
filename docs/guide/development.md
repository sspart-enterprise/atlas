# Develop Atlas

This page gets a contributor from a fresh clone to a running dev stack in 10–15 minutes on Windows,
macOS or Linux, with one command on each. It moved here from the repository's `README.md`. To run
Atlas for a team instead, see [Installing Atlas](install.md).

---

## One-command install (Windows)

Skip the manual prerequisites section if you're on Windows 11 and want a
single command to set everything up — tools, env files, master key, database,
and verification:

```powershell
# Open an ELEVATED PowerShell at the repo root, then:
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap.ps1
```

`scripts/bootstrap.ps1` installs (or upgrades) Git, Node.js LTS, pnpm, Docker
Desktop, GitHub CLI, GitHub Copilot CLI extension, and Claude Code CLI via
`winget`; enables WSL2 + Windows long paths; copies `.env` / `.env.prod` from
their examples; generates a random `ATLAS_MASTER_KEY`; runs `pnpm install`;
brings Postgres up and applies migrations; and finishes by running
`pnpm doctor`. Registering `atlas` as an MCP server with Claude Code CLI and
GitHub Copilot CLI is `atlas-runner configure`'s job (it points them at the
runner's local proxy; `docs/guide/install.md`), or do it by hand as below. It is idempotent — re-running on a configured machine walks
every prompt with **Keep** as the default, so a single Enter trip-through is
safe.

Flags:

- `-SkipOptionalCLIs` — skip Claude / gh / Copilot installs (CI scenario).
- `-NonInteractive` — take the default for every prompt (CI / unattended).

Both `.env` and `.env.prod` are always created — the dev and prod local stacks
are designed to coexist, so leaving one out breaks the other.

After it finishes, run `pnpm dev` and open <http://localhost:4000>.

If the script just enabled WSL2 for you, reboot Windows once before `pnpm dev`
so Docker Desktop's engine can come up cleanly. For real AI agent runs, also
sign in to the CLIs the script can't drive interactively:

```powershell
claude login         # Anthropic sign-in
gh auth login        # GitHub sign-in (also unlocks `gh copilot`)
```

---

## One-command install (macOS / Linux)

The same setup as the Windows script, for macOS (Homebrew), Debian/Ubuntu
(apt), Fedora/RHEL (dnf) and Arch (pacman):

```bash
# From the repo root, as your normal user (it calls sudo where it needs to):
bash scripts/bootstrap.sh
```

`scripts/bootstrap.sh` installs whatever is missing: Git, Node.js ≥ 20
(Homebrew on macOS, NodeSource on apt/dnf), pnpm ≥ 9 (via corepack), Docker
(Docker Desktop on macOS; Docker Engine + Compose plugin on Linux, adding you
to the `docker` group), and optionally GitHub CLI, the GitHub Copilot CLI
extension and Claude Code CLI (`npm install -g @anthropic-ai/claude-code`). On
macOS without Homebrew it offers to install Homebrew first. Then it copies
`.env` / `.env.prod` from their examples, generates a random
`ATLAS_MASTER_KEY`, runs `pnpm install`, brings Postgres up and migrates it,
and finishes with `pnpm doctor`. Like the Windows script, it leaves MCP
registration to `atlas-runner configure`.

It is idempotent: every step checks first and prints `keep:` when there is
nothing to do, so re-running on a configured machine changes nothing. If a
step fails, the script names it — fix the cause and re-run; finished steps are
skipped. Other distros get a list of the manual steps instead.

Flags:

- `--skip-optional-clis` — skip gh / Copilot / Claude installs.
- `--non-interactive` — take the default for every prompt (install what is
  missing, keep what exists).
- `--dry-run` — print every command it would run and change nothing.

If it added you to the `docker` group, log out and back in (or run
`newgrp docker`) before `pnpm dev`. Then sign in to `claude` / `gh` as above.

---

## Prerequisites

Install these once, then never again:

- **Node** 20 or newer
- **pnpm** 9 or newer (`npm i -g pnpm` if you don't have it)
- **Docker** — Docker Desktop on Windows/macOS, Docker Engine + Compose v2 on Linux
- **Postgres 16** — runs in Docker via `pnpm db:up`. SQLite is no longer supported.
- **Git** on your `PATH`

Optional (only matters once you start spawning real agent runs):

- **Claude Code CLI** (`claude`) — for live agent runs with `ATLAS_AI_ENABLED=true`
- **GitHub CLI** (`gh`) — only needed if you use GitHub PAT credentials and want the CLI's helpers
- **GitLab CLI** (`glab`) — only needed on a runner that opens merge requests for GitLab repos without a server credential (ADR 0042)
- **Ollama** (`ollama`) — for the free, local `ollama` CLI option (see below)
- **Codex** (`codex`) — OpenAI's Codex CLI, optional (see below)
- **Gemini CLI** (`gemini`) — Google's Gemini CLI, optional (see below)
- **OpenCode** (`opencode`) — OpenCode, optional (see below)

---

## Setup check (optional)

Once Node and pnpm are installed, run:

```bash
pnpm install
pnpm doctor
```

`pnpm doctor` verifies that node ≥ 20, pnpm ≥ 9, docker, and git are on
your `PATH`, and reports the versions it found. Optional checks for
`claude`, `copilot`, `ollama`, `codex`, and `gh` will show `[skip]` if they aren't
installed. Use this if you're not sure your machine has everything before
running `pnpm dev`.

---

## Ollama (free, local models)

Atlas exposes four CLI choices per agent and per terminal session: `claude`,
`copilot`, `ollama` and `codex` (below). `ollama` runs your agents on local (or Ollama
Cloud) models at **no cost**.

`ollama` is not a separate tool. Ollama serves an
[Anthropic-compatible API](https://docs.ollama.com/integrations/claude-code),
so Atlas spawns the **same `claude` binary** and repoints it at your Ollama
server. Everything else is unchanged: same flags, same streamed transcript,
same Pause/Resume, same worktree flow. Only the model list and the price differ.

Setup:

1. Install [Ollama](https://ollama.com/download) and make sure `ollama` is on
   your `PATH`. Keep the Claude Code CLI installed too — Ollama drives it.
2. Pull a model. For anything beyond trivial edits, give local models a 64k+
   context window; small contexts are the usual cause of an agent "forgetting"
   the task mid-run.
   ```bash
   ollama pull qwen3.5
   ```
3. If your Ollama server isn't on the default `http://localhost:11434`, set
   `ATLAS_OLLAMA_BASE_URL` in `.env` (or edit it under **Settings → Env**).
4. In Atlas, go to **Admin → Model registry → Ollama** and make sure the
   models you actually pulled are listed. Three are seeded as a starting point;
   add or remove rows so the list matches `ollama list`.
5. Pick **Ollama** as the CLI when creating an agent, or in the Terminal's
   Start Session dialog.

Ollama runs record `$0` and are labelled Free in Analytics, so the per-CLI
breakdown shows exactly what you saved.

---

## OpenAI Codex

`codex` runs your agents on OpenAI's [Codex CLI](https://github.com/openai/codex).
Atlas was built and tested against `@openai/codex@0.167.1`; the shared-runner
Docker image installs that version.

Setup:

1. On the runner's machine, install the CLI and log in as the user the runner
   runs as:
   ```bash
   npm i -g @openai/codex@0.167.1
   codex login
   ```
2. Restart the runner (`atlas-runner run`) so it reports `codex` on **My runners**.
3. In Atlas, go to **Admin → Model registry → OpenAI Codex CLI** and check the
   models your account can use. `gpt-5.3-codex` (the default) and `gpt-5.4`
   are seeded.
4. Pick **OpenAI Codex** as the CLI when creating an agent, or in the
   Terminal's Start Session dialog.

What is different:

- Tokens are recorded but cost is not: Codex reports no dollar amount, so
  cost shows `—` and budgets count a Codex run as `$0`.
- Runs on a Task ignore `~/.codex/config.toml` (they see only the Atlas MCP
  server), so a model provider set only in that file does not apply to them.
- Agents run without Codex's sandbox and never ask for approval, as Claude
  and Copilot agents run with their tools unrestricted. Web search is off.
- In a Codex terminal the `/atlas-*` commands are not available, Codex asks
  before acting, and **Resume** reopens the folder's last Codex session.
- Memory regeneration and agent-test judging still need Claude Code.

---

## OpenCode

`opencode` runs your agents on [OpenCode](https://opencode.ai) with whatever
provider you have set up in it: a hosted one you signed in to, or a local
Ollama. Atlas is built against `opencode-ai@1.19.5` (ADR 0048); the
shared-runner Docker image installs that version.

Setup:

1. On the runner's machine, install the CLI and log in to a provider as the
   user the runner runs as (npm 12 blocks install scripts by default, and
   OpenCode's links its binary, so allow it):
   ```bash
   npm i -g --allow-scripts=opencode-ai opencode-ai@1.19.5
   opencode auth login
   ```
2. Restart the runner (`atlas-runner run`) so it reports `opencode` on **My runners**.
3. In Atlas, go to **Admin → Model registry → OpenCode** and add the
   `provider/model` ids your setup serves (`opencode models` lists them).
   `ollama/qwen2.5:7b` is seeded: it works only if you declared an `ollama`
   provider in your OpenCode config.
4. Pick **OpenCode** as the CLI when creating an agent, or in the Terminal's
   Start Session dialog.

What is different:

- Cost is `—`: OpenCode's own price comes from models.dev and is wrong for
  subscription and local providers, so Atlas keeps the tokens only, and
  budgets do not count OpenCode runs.
- Atlas passes its MCP server in `OPENCODE_CONFIG_CONTENT`, with
  `{env:ATLAS_MCP_URL}` / `{env:ATLAS_RUN_TOKEN}` filled in from the run's
  environment. It outranks a repo's own `opencode.json`, and nothing is written
  to your OpenCode config.
- Runs approve every tool (`--auto`). Your own MCP servers and plugins still
  load, also on a Task: OpenCode has no per-run switch to drop them.
- OpenCode ignores the effort setting (its `--variant` names differ per
  provider).
- In an OpenCode terminal the `/atlas-*` commands are not available, **Resume**
  continues the folder's last session, and no transcript or cost is stored.
- Memory regeneration and agent-test judging still need Claude Code.

---

## Gemini CLI

`gemini` runs your agents on Google's [Gemini CLI](https://github.com/google-gemini/gemini-cli).
Atlas is built against `@google/gemini-cli@0.68.0`; the shared-runner Docker
image installs that version.

Setup:

1. On the runner's machine, install the CLI and sign in as the user the runner
   runs as (or set `GEMINI_API_KEY` in the runner's environment):
   ```bash
   npm i -g @google/gemini-cli@0.68.0
   gemini
   ```
2. Restart the runner (`atlas-runner run`) so it reports `gemini` on **My runners**.
3. In Atlas, go to **Admin → Model registry → Gemini CLI** and check the
   models your account can use. `gemini-2.5-pro` (the default) and
   `gemini-3.5-flash` are seeded.
4. Pick **Gemini CLI** as the CLI when creating an agent, or in the
   Terminal's Start Session dialog.

What is different:

- Gemini reports tokens, not dollars. Atlas prices the tokens at the Gemini
  API list price, so the cost is an estimate (high for free-tier or Code Assist
  logins) and budgets count it.
- Before each Gemini run or terminal, Atlas adds an `atlas` server to the
  runner user's `~/.gemini/settings.json`. The entry's URL and token are
  `${ATLAS_MCP_URL}` / `${ATLAS_RUN_TOKEN}`, filled in from the run's
  environment. Outside Atlas they are unset, so your own `gemini` sessions only
  warn that `atlas` cannot connect. If that file has comments, Atlas leaves it
  alone and the run fails with the entry to add by hand.
- Runs on a Task see only the Atlas MCP server and no extension. The machine's
  system settings and policies apply untouched.
- Agents run in yolo mode without Gemini's sandbox, as Claude and Copilot
  agents run with their tools unrestricted. Gemini ignores the effort setting.
- In a Gemini terminal the `/atlas-*` commands are not available, and the
  session stores no transcript or cost yet.
- Memory regeneration and agent-test judging still need Claude Code.

---

## Quickstart

To try Atlas without a runner, an AI key or a GitHub account (simulated agents, one demo
project, this machine only; see [`trial.md`](trial.md)):

```bash
docker compose -f deploy/docker-compose.trial.yml up --build
```

To develop Atlas:

```bash
git clone <your-fork-or-this-repo>
cd atlas
cp .env.example .env   # then set ATLAS_MASTER_KEY; the file says how to generate one
pnpm install
pnpm doctor    # verifies Node, pnpm, Docker, and Postgres connectivity — run this first if anything later fails
pnpm dev
```

The web UI opens at `http://localhost:4000`. The API runs at `http://localhost:4001`.
On first run the API logs a setup token. Open the web UI, which sends you to
`/setup`, enter the token and create the first org admin, then sign in at
`/login`.

Atlas uses dedicated non-default ports across every tier so dev, prod, and E2E
can coexist with each other and with any other app on the machine:

| Tier | Web | API | MCP | Postgres (host) | Postgres DB |
|---|---|---|---|---|---|
| Dev  | 4000 | 4001 | 4500 | 5500 | `atlas` |
| Prod | 5000 | 5001 | 4500 | 5510 | `atlas_prod` |
| E2E  | 6000 | 6001 | —    | 5500 (dev container, separate DB) | `atlas_e2e` |

---

## Dev vs prod local stacks

Atlas ships two parallel local stacks so you can run a stable instance for
your day-to-day work AND hack on the code without one breaking the other.
They live in the same repo, share `node_modules`, and never collide:

| Surface | Dev (`pnpm dev`) | Prod (`pnpm prod`) |
|---|---|---|
| Web port | `4000` | `5000` |
| API port | `4001` | `5001` |
| Postgres host port | `5500` | `5510` |
| Postgres container | `atlas-postgres` | `atlas-postgres-prod` |
| Postgres data volume | `atlas-pg` | `atlas-pg-prod` |
| Postgres database | `atlas` | `atlas_prod` |
| Env file | `.env` | `.env.prod` |
| HMR / watch | ✅ vite HMR + tsx watch | ❌ vite preview + plain tsx |

`pnpm prod` runs `pnpm build` first, then serves the static build via `vite
preview` and starts the API in non-watch mode. Editing `.ts` / `.tsx` files
does NOT affect the running prod instance — to pick up new code, re-run
`pnpm prod`. Meanwhile `pnpm dev` in another terminal keeps its HMR /
auto-restart behaviour.

The two stacks are switched by a single env var, `ATLAS_ENV`. When unset
it defaults to dev. The root `pnpm prod` script wraps every step with
`cross-env ATLAS_ENV=prod`, so the API's `load-env.ts` and web's
`vite.config.ts` both read from `.env.prod`. To set up prod for the first
time:

```bash
cp .env.prod.example .env.prod   # then edit creds / tokens as needed
pnpm prod                        # first boot starts atlas-postgres-prod
                                 # and runs migrations against atlas_prod
```

### Faster prod: HTTPS + HTTP/2 (`pnpm prod:https`)

`vite preview` speaks HTTP/1.1, so the browser fetches six files at a time
while a cold page makes 30–65 requests. `pnpm prod:https` runs the same prod
chain but serves the UI through [Caddy](https://caddyserver.com) at
**https://localhost:5443** with HTTP/2 and HTTP/3, the build's Brotli files,
immutable caching for `/assets`, and `/api` (SSE + WebSockets) proxied to
the API. Measured on slow 4G it loads pages 5–25% sooner (ADR 0031).

```bash
brew install caddy     # once (Linux: your package manager; Windows: winget install CaddyServer.Caddy)
caddy trust            # once: trusts Caddy's local CA (asks for your password)
pnpm prod:https        # https://localhost:5443
```

It sets `ATLAS_HTTPS_PORT=5443`, which makes the web serve via Caddy
(`packages/web/Caddyfile`, started by `scripts/serve.mjs`) and makes the API
trust `https://localhost:5443` as a browser origin. Plain `pnpm prod` is
unchanged. LAN access over HTTPS isn't covered — LAN devices keep using
`http://<ip>:5000`.

Useful prod-side scripts (all driven by `cross-env ATLAS_ENV=prod`):

```
pnpm prod                  # full chain: build + db up + migrate + start
pnpm db:up:prod            # start the prod Postgres container only
pnpm db:down:prod          # stop the prod container (keep data)
pnpm db:down:prod:purge    # stop + WIPE the prod volume (rare, explicit)
pnpm db:migrate:prod       # apply pending migrations to prod
pnpm db:status:prod        # show prod migration state
```

By design there is no `pnpm db:reset:prod` — wiping the prod DB shouldn't
be a one-liner.

---

## What `pnpm dev` actually does

`pnpm dev` chains four steps in order:

1. **`pnpm db:up`** — brings up the `atlas-postgres` container via
   `docker compose up -d postgres`. The compose file at the repo root pins
   pgvector/pgvector:pg16, host port 5500 → container port 5432, with
   `atlas`/`atlas`/`atlas` defaults (matching `DATABASE_URL` in
   `.env.example`).
2. **`pnpm db:wait`** — polls until Postgres accepts a connection (≤60 s).
3. **`pnpm db:migrate`** — applies the SQL migrations from
   `packages/api/src/db/migrations/`.
4. **`pnpm --parallel -r dev`** — starts the API (Express on `:4001`) and
   the web UI (Vite on `:4000`) in parallel.

All four steps are pure Node — no PowerShell, no shell-specific syntax. The
same `pnpm dev` works identically on Windows, macOS, and Linux.

---

## First boot

The first time the API starts it logs a setup token. `/setup` asks for that
token and creates the first org admin; after that, sign in at `/login`.
Setup is refused once any user exists.

---

## Multi-device access (LAN)

Atlas signs every request in (session cookie) and accepts browser
writes only from one origin: `ATLAS_PUBLIC_URL` (dev default
`http://localhost:4000`). To use it from another device, set
`ATLAS_PUBLIC_URL` to the address that device opens (for example
`http://atlas.local:4000`), bind the API beyond loopback with
`ATLAS_BIND_HOST=0.0.0.0` if you serve it directly, and sign in. For anything
beyond a home network, put it behind TLS (see `docs/guide/install.md`).

---

## Connecting Atlas to your AI CLI (MCP)

The Atlas API hosts an MCP listener in-process at
`http://127.0.0.1:4500/mcp`. Your AI clients (Claude Code, Claude Desktop,
GitHub Copilot CLI) connect to that single URL. No repo paths, no tokens, no
copy-paste between dev and prod, no `<REPO>` placeholders to update when you
move the clone.

**One URL, two stacks.** Whichever local stack (`pnpm dev` or `pnpm prod`)
starts first owns port 4500 and serves MCP. The other instance catches
`EADDRINUSE`, logs `[mcp] port 4500 in use — running API-only`, and serves
its own `/api/*` traffic without MCP. To hand MCP over, stop the owning
instance and start the other — the client config never changes.

The listener binds loopback only. Every API call it makes needs a principal:
agent runs Atlas starts pass their own short-lived run token in the
`--mcp-config` they are given, and the listener forwards it. On a runner, agent runs and Atlas
terminals reach MCP through the runner's local proxy with their own token
(`packages/runner/src/mcp-proxy.ts`); `atlas-runner configure` writes the
`atlas` entry for Claude Code and Copilot. A client with no live Atlas job
gets 401.

**Prerequisite:** the API must be running (`pnpm dev` or `pnpm prod`). If you
hit `ATLAS_HOST_MCP=false` in your env, the listener is disabled on that
stack — useful for headless / CI runs, but then no client can connect
unless MCP runs on its own.

**MCP as its own process.** To restart MCP apart from the API, set `ATLAS_HOST_MCP=false` on the API and run
`pnpm -F @atlas/mcp start:http` with `ATLAS_API_BASE` (that API's address) and `ATLAS_MCP_PORT`. Give the API the
same `ATLAS_MCP_PORT`: it passes that address to agent runs.

### Claude Code CLI (`claude mcp`)

From any directory:

```powershell
claude mcp add-json atlas --scope user '{\"url\":\"http://127.0.0.1:4500/mcp\"}'
```

Verify with `claude mcp list` — you want `atlas ✓ Connected`. The `--scope
user` flag makes the registration follow you across projects.

To update or remove, `claude mcp remove atlas -s user` then re-run `add-json`.

### Claude Desktop

Edit your Claude Desktop config file:

- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`

Merge this entry into the top-level `mcpServers` object (create the object
if the file is empty), then fully restart the desktop app:

```json
{
  "mcpServers": {
    "atlas": {
      "url": "http://127.0.0.1:4500/mcp"
    }
  }
}
```

### GitHub Copilot CLI (`copilot mcp`)

Copilot CLI keeps its MCP registrations in `~/.copilot/mcp-config.json`
(override the parent directory by setting `$COPILOT_HOME`). Merge this entry
into the top-level `mcpServers` object, then restart any open `copilot`
sessions:

```json
{
  "mcpServers": {
    "atlas": {
      "type": "http",
      "url": "http://127.0.0.1:4500/mcp",
      "tools": ["*"]
    }
  }
}
```

`tools: ["*"]` exposes every tool the Atlas MCP server registers. Replace
the wildcard with an explicit list if you want to scope down (e.g. block
`createAgent` on a particular workstation).

Verify with `copilot mcp list` — you want `atlas ✓ Connected`.

If your Copilot CLI version doesn't recognise `"type": "http"`, drop in the
`mcp-remote` stdio shim that bridges to the HTTP endpoint — same single URL,
same zero-credential client config:

```json
{
  "mcpServers": {
    "atlas": {
      "type": "local",
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:4500/mcp"],
      "tools": ["*"]
    }
  }
}
```

### Legacy stdio transport

The MCP package still ships a stdio entry point at `packages/mcp/src/index.ts`
for CI and sandboxed environments where the API process can't host the
listener. See [`.agents/mcp.md`](../../.agents/mcp.md) for that path — it requires
a built `dist/`, a `ATLAS_API_BASE` env var, and manual reconfiguration when
you switch between dev (4001) and prod (5001). The HTTP host above is the
supported flow for every other case.

---

## Setting up external notifications

Atlas delivers outbound alerts (reminder fires, agent completions,
quiet-hours-respecting notifications) through a provider-agnostic transport.
It supports **Telegram** and **Microsoft Teams**. All setup happens under
**Settings → Notifications** in the UI — no file edits required.

### Telegram (fast, personal)

1. Chat with [@BotFather](https://t.me/BotFather) on Telegram and send
   `/newbot`. Follow the prompts to name your bot; save the returned **bot
   token**.
2. Message your new bot from the chat you want notifications to land in.
3. Open `https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates` in a
   browser and copy the `"chat":{"id":...}` value — that's your **chat ID**.
4. In Atlas: **Settings → Notifications → Provider: Telegram** → paste
   token + chat ID → **Send Test Message**.

### Microsoft Teams (via Power Automate)

Atlas's Teams transport posts a v1.4 Adaptive Card as the entire HTTP body
(`packages/api/src/services/transports/teams.ts#buildAdaptiveCard`). Your
Power Automate flow needs to deserialise that body and feed it to
`PostCardToConversation`. Minimal working recipe on
[make.powerautomate.com](https://make.powerautomate.com) → **Create →
Instant cloud flow**:

1. **Trigger:** *When an HTTP request is received* — leave the request body
   schema blank (Power Automate accepts any JSON).
2. **Action 1:** *Initialize variable* — Name `Body`, Type `String`, Value
   `@{string(triggerBody())}`.
   > ⚠ **Critical:** stringify the WHOLE incoming object, NOT a sub-field.
   > Older guides mapping `triggerBody()?['text']` break under Atlas's
   > Adaptive Card payload.
3. **Action 2:** *Post card in a chat or channel* (`PostCardToConversation`)
   — Post as `Flow bot`, Post in `Group chat` or `Channel`, Recipient = the
   chat/channel ID, Adaptive Card = `@{variables('Body')}`.
4. Save the flow. Copy the HTTP POST URL Power Automate generates.
5. In Atlas: **Settings → Notifications → Provider: Microsoft Teams** →
   paste the webhook URL → **Send Test Message**.

The card Atlas sends is:

```json
{
  "type": "AdaptiveCard",
  "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
  "version": "1.4",
  "body": [
    { "type": "TextBlock", "text": "Your notification text here", "wrap": true }
  ]
}
```

`wrap: true` is required so multi-line messages render with line breaks
preserved. Paste into [adaptivecards.io/designer](https://adaptivecards.io/designer/)
to preview / tweak.

### Fine-tuning

- **Per-event opt-ins** — same Notifications tab. Toggle each event class
  (agent completion, reminder fire, run error, item transition) independently.
- **Quiet hours** — deliveries queue during the configured window and
  release at the next allowed slot. Applies to both external transport and
  in-app.
- **Tokens encrypted at rest** — bot token and webhook URL are encrypted via
  `settingsService.updateExternalNotificationToken` before storage.

### Troubleshooting

- **Flow run fails with `AdaptiveSerializationException: Property 'type'
  must be 'AdaptiveCard'`** — the `Body` variable is mapped to a sub-field
  instead of `string(triggerBody())`. Fix step 2 of the recipe.
- **Test message reports delivered but nothing arrives in Telegram** — chat
  ID is wrong. Re-send a message from the target chat, re-hit `/getUpdates`,
  and confirm the ID.
- **Test message returns 4xx / connection pill is red** — reveal the token
  / webhook URL and confirm no whitespace was pasted (leading space is the
  most common cause).

The [user guide](README.md) covers the same ground with
screenshots.

---

## Repo layout

```
packages/shared/   — types, status machine, Zod schemas (zero runtime deps)
packages/api/      — Express API + Kysely + Postgres
packages/web/      — React UI + MUI + TanStack Query
packages/mcp/      — Model Context Protocol server
packages/runner/   — atlas-runner: runs jobs on a user's machine
.agents/           — terse functional docs read by AI coding agents
```

Contribution conventions for this repo (hard rules, package patterns, the
`.agents/` self-update protocol): see [`AGENTS.md`](../../AGENTS.md).

Per-package patterns: `packages/shared/AGENTS.md`, `packages/api/AGENTS.md`,
`packages/web/AGENTS.md`, `packages/mcp/AGENTS.md`,
`packages/runner/AGENTS.md`.

---

## Updating to a new version

When new commits land on `main`:

1. `git pull`
2. `pnpm install` — in case dependencies changed.
3. `pnpm db:migrate` — in case the schema changed. **Required if you use `pnpm start`**; auto-runs at boot if you only use `pnpm dev`.
4. Restart the API (`pnpm dev` or `pnpm start`).

If the migration step fails, the API now refuses to start — it prints `[boot] migration failed, refusing to start:` with the underlying error and exits with code 1. Read the error and either fix your `.env` / Postgres state, or use the in-app **Report a bug** link (sidenav footer + `Settings → Help & About`). New installs ship with `ATLAS_FEEDBACK_URL` pointing at the upstream issue tracker (`https://github.com/sspartorg/atlas/issues`); override to a `mailto:` URL or leave blank to hide the link.

---

## Troubleshooting

**`docker compose up failed`** — confirm Docker is running. On Windows/macOS
that's Docker Desktop in the system tray. On Linux it's `systemctl status
docker`.

**`postgres did not become ready within 60s`** — usually means the container
crashed mid-boot. `docker logs atlas-postgres` shows the cause; the most
common is host port 5500 already in use. Stop whatever else is bound there
(`netstat -ano | findstr :5500` on Windows, `lsof -iTCP:5500 -sTCP:LISTEN` on
Mac/Linux) or change the host port in `docker-compose.yml`.

**Writes fail with 403 "Cross-origin request rejected"** — the page's origin
is not `ATLAS_PUBLIC_URL`. See "Multi-device access" above.

**`PowerShell` no longer used.** Every API script (db, clone)
runs in Node and spawns `git` / `docker` directly. Atlas's runtime has no
PowerShell dependency on any OS.

