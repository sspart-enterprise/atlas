# Terminal

**Route:** `/terminal` • **Component:** `packages/web/src/pages/Terminal.tsx` • **Slug:** `terminal`

## Purpose
List every PTY-backed Claude Code, GitHub Copilot, Codex, Gemini, OpenCode, or Ollama CLI session scoped to a **project worktree**. Filter the list by status, CLI, project, or free-text search; click a card to open the single-session view; create a new session from the Start Session dialog.

**Project sessions only.** The page fetches `useCliSessions({ standalone: false })`; folder-scoped sessions live on [Terminal — Standalone](26-terminal-standalone.md), which is an independent channel with its own create dialog and opposite Stop semantics (leave-untouched, not finalize-and-tear-down). Every filter here — project, branch, item — is empty for a standalone session, which is why the two are separate surfaces rather than one filtered list.

## States
- **Loading**: `useCliSessions().isLoading` → centered `CircularProgress` (`Terminal.tsx`).
- **Empty (no sessions at all)**: `sessions.length === 0` → the shared dashed `EmptyState` "No sessions yet" / "Start your AI CLI in a fresh worktree on your runner." with **New session** (opens `StartSessionDialog`).
- **Filtered-empty**: `sessions.length > 0 && filtered.length === 0` → centered "No sessions match these filters." text. The filter pills stay rendered so the user can clear them.
- **Populated**: header + filter row + card grid.

## UI elements

**Header**
- `h1` "Terminal" with a 36px `TerminalRounded` icon tinted with `ATLAS_PALETTE.green`.
- Stats line in JetBrains Mono: `{total} sessions · {active} active · {paused} paused`.
- **Start Session** button (right) → opens `<StartSessionDialog>`.

**Filter row (`TerminalFilters`)**
- **Status pills** (single-select with All): All · Active · Paused · Closed · Errored. Each pill carries the status's accent color and a material-symbols icon. Count chip shows the unfiltered session count per status.
- **CLI dropdown chip**: Any · Claude Code · GitHub Copilot · Ollama · Codex · Gemini · OpenCode. Options render from `AGENT_CLIS`; the icon comes from `utils/cliIcons.ts` (`Terminal.tsx:14`), a module deliberately split out of `cliPresentation.ts`.
- **Project dropdown chip**: Any · then every project from `useProjects()`.
- **Search field**: substring match against `title`, `worktree_branch`, `id`, and `item_id`. `/` keyboard shortcut focuses it (inherited from `SearchPillTextField`).
- Filter state persists to `localStorage` under `atlas.terminal-filters.v1` so a reload preserves the chip configuration.

**Card grid (`SessionCard`)** — `gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: 'repeat(3, 1fr)' }`, fixed `height: 200`, hover-lift transform.
- Row 1: CLI icon from `utils/cliIcons.ts` (TerminalRounded for Claude, SmartToyRounded for Copilot, MemoryRounded for Ollama, CodeRounded for Codex, GridViewRounded for Gemini, DataObjectRounded for OpenCode) + truncated title.
- Row 2: status chip (colored), CLI chip (outlined), optional item-id chip (monospace, outlined).
- Row 3 (bottom-anchored): project name (mono), branch · model line, "last active …" timestamp.
- Click anywhere on the `CardActionArea` → `navigate('/terminal/:id')`.

## Why these affordances exist
- **Filter pills** — the list grows quickly because sessions live until explicitly closed; status + CLI + project are the three axes the Owner naturally reaches for.
- **Persisted filter state** — without persistence, the user re-toggles "Active only" every reload; with it, the page lands where they left it.
- **Fixed-height cards** — keeps the grid uniform even when one session has an item-id chip and another doesn't.
- **Start Session in the header** — the most frequent action; the dialog itself stays callback-driven so other pages (the multi-pane workspace, future deep-links) can reuse it inline.

## Modals / drawers
- `StartSessionDialog` (`packages/web/src/components/StartSessionDialog.tsx`) — CLI toggle, project select, model select, item picker, title/branch/initial-prompt inputs. Calls `POST /api/cli/sessions` and emits `onCreated(session)` so the caller decides what to do next (this page navigates to the new session's deep link; the multi-pane workspace would set the new id into a pane slot). In runner mode (Atlas Enterprise P4) it shows a **Runner** select (`RunnerPicker`) and posts `runner_id`; the session's checkout and PTY are on that runner and the terminal stream is relayed through the server. No runner online → "No runner online" alert and Start disabled. A refused start shows a toast through `toastFromError` (`utils/apiErrorToast.ts`): a `no_runner` / `runner_offline` / over-budget error with `details.hint` shows the hint's message, its fix (and command) as detail and its link as the action (Wave 11); any other error shows "Could not start session" with the message (standalone: "Could not open terminal").
- `StopSessionModal` (`packages/web/src/components/StopSessionModal.tsx`) — "Stop session — review & finalize", reached from any session's Stop control. A full-height two-pane review, and the gate before Atlas commits + pushes + (optionally) opens a PR.
  - **Two scope tabs**: *Uncommitted* (worktree vs HEAD, incl. untracked — these carry the staging checkboxes) and *Committed on branch* (merge-base..HEAD, read-only). Together they are what the PR will contain.
  - **Left panel** `DiffFileList`: status letter, dir-dimmed path, `+N −M`, `← old/path` on renames, `bin` for binaries. **Right pane** `DiffFilePane`: split (default) or unified, per-file lazy patch fetch, hunk separators that expand context `3 → 25`, and gates on binary / too-large / >5 000-line diffs.
  - Rendering lives in `components/diff/` behind `lazyNamed` + `Suspense` — a static import would put ~10 KB gz into the initial chunk, which has ~0.1 KB of slack.
  - **"Open a pull request for this branch"** checkbox. Disabled when there is nothing to push (mirrors the server gate). The confirm button relabels "Stop & open PR" / "Stop session". The **push always happens** — the worktree is deleted on close — so unchecking only skips PR creation. A credentialed GitLab repo's MR is opened by the server even on a runner session (as workflow delivery does). When a PR or MR was asked for and none came back, the response still reports no PR and the user gets a `pr_open_failed` notification with the host's reason.
  - Preferences (`openPr`, `viewMode`, `wrap`) persist to `localStorage` under `atlas.stop-session-prefs.v1`.
  - A failed diff request shows an inline alert and does **not** block stopping.

## Hooks used
- `useCliSessions()` — `GET /api/cli/sessions`, returns `ICliSession[]` sorted by `last_active_at desc` (cap 200).
- `useProjects()` — fuels the project dropdown.
- `useCreateCliSession()` (consumed inside `StartSessionDialog`).
- `useToast`, `useNavigate`.

## API endpoints touched
- `GET /api/cli/sessions?standalone=false`
- (Indirectly via the dialog) `POST /api/cli/sessions`
- (Indirectly via `StopSessionModal`) `POST /api/cli/sessions/:id/preflight-stop`, `GET /api/cli/sessions/:id/diff`, `GET /api/cli/sessions/:id/diff/file`, `POST /api/cli/sessions/:id/stop`

## Permissions / guards
- The Start-session dialog's project list holds only projects where the caller is a member or admin (`useProjectRoles`).
- Signed-in users only (`AuthGate`).
- The dialog requires a project — Start is disabled until one is picked.

## Edge cases / quirks
- Filter state lives in `localStorage` with a versioned key (`v1`). Bumping the shape later requires bumping the key and clearing stale state on first load.
- `relativeAgo` returns `''` for non-finite or future timestamps to avoid noisy "NaN ago" strings.
- The Copilot (`SmartToyRounded`) and Ollama (`MemoryRounded`) icons are stand-ins — MUI ships no mark for either. All three live in `utils/cliIcons.ts`.

## Connectivity
- **Pages**: `/terminal/:id` (`TerminalSession.tsx`) — single-session deep link target; no dedicated page doc yet, see the route row in [routes-map](../routes-map.md). Its live pane is the shared `TerminalXterm` documented in [Terminal Layout](24-terminal-layout.md). [Terminal — Standalone](26-terminal-standalone.md) is the sibling surface for folder-scoped sessions.
- **Routes**: `GET /api/cli/sessions`, `POST /api/cli/sessions`.
- **Entities**: `cli_sessions`, `projects` (for the filter + dialog dropdowns), `agents`-adjacent only insofar as a session's `item_id` may link to a Atlas issue.

## Coming soon on this page
- Multi-pane workspace entry-point (Task 2 — split-button caret on Start Session linking to `/terminal/layout`).
- "View transcript" affordance on closed/errored cards (Task 3 — routes to `/terminal/:id/history`).

## Codex sessions
- Codex cannot be given a session id up front: a new session starts plain, and **Resume** runs `codex resume --last`, which reopens the folder's last Codex session (two standalone Codex sessions in one folder resume whichever was used last).
- The staged `/atlas-*` slash commands are Claude and Copilot only; they are not available in a Codex session.
- The analytics card lists sub-agents for Codex without per-subagent cost, as for Copilot.
- Codex terminals pass no sandbox or approval flags, so Codex keeps its own interactive defaults and **prompts for approvals** before acting (Claude and Copilot terminals do not). Web search is off (`-c web_search=disabled`), as Claude terminals deny WebFetch/WebSearch.
- The transcript is read on a runner only (`ATLAS_EXECUTION=local` stores none, and the history page shows "Transcript unavailable"). The runner picks the newest `rollout-*.jsonl` under `$CODEX_HOME|~/.codex/sessions` whose `session_meta.cwd` is the session's folder and that was written after the terminal started; two Codex sessions open in the same folder at the same time can still be matched to each other's rollout (ADR 0038).

## OpenCode sessions
- A new session starts with `-m <provider/model>`; **Resume** runs `opencode --continue`, the folder's last session (OpenCode cannot be given a session id, ADR 0048).
- The terminal reaches Atlas MCP through `OPENCODE_CONFIG_CONTENT` (`{env:ATLAS_MCP_URL}` / `Bearer {env:ATLAS_RUN_TOKEN}`, filled from the PTY env). No `/atlas-*` commands.
- No transcript or cost is stored: OpenCode keeps sessions in one SQLite database (`TRANSCRIPT_FILES.opencode` is empty).

## Gemini sessions
- A new session starts with `--session-id <uuid>` and **Resume** runs `gemini --resume <uuid>`, so each session reopens itself (ADR 0047 decision 18). The model goes in with `-m`; effort is ignored.
- The staged `/atlas-*` slash commands are Claude and Copilot only; they are not available in a Gemini session.
- The terminal reaches Atlas MCP through the `atlas` entry Atlas upserts into the runner user's `~/.gemini/settings.json` before it starts (`${ATLAS_MCP_URL}` / `Bearer ${ATLAS_RUN_TOKEN}`, filled from the PTY env; ADR 0047 decision 14). A settings file with comments is not rewritten and the start fails with the entry to add. Gemini's own trust prompt appears in a folder it has not seen, and until the folder is trusted Gemini starts no MCP servers, Atlas's included.
- **Resume** of a session that never got a prompt starts it fresh with the same id (Gemini cannot resume an empty session; it would exit 42).
- No transcript or cost is stored yet: Gemini files sessions under its own project registry, so the runner cannot find the chat file from the folder (`TRANSCRIPT_FILES.gemini` is empty). The history page shows its existing "no transcript" state, and the analytics card lists no per-subagent cost.
