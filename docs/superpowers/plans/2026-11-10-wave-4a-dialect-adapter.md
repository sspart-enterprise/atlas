# Wave 4a — Dialect Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put every "how do I talk to this CLI" decision behind one typed adapter per dialect, with no behaviour change, so that adding a dialect is a compile error until it is complete.

**Architecture:** Two adapter modules, because the import rules allow no fewer. `packages/shared/src/cli/dialects.ts` holds the pure spawn spec (binary, agent-run argv, terminal argv) that the runner and the in-process executor both build from today by hand. `packages/api/src/services/cli-dialects.ts` holds the server-only reading side (cost, trace, final text, terminal transcript path and usage). The three places that must touch a user's disk on the runner (`terminal.ts` transcript file, `configure.ts` MCP file, `agent-run.ts` user MCP list) become `Record<CliDialect, …>` tables in place: the runner gets no adapter module of its own.

**Tech Stack:** TypeScript strict, Vitest. No new dependency, table, endpoint or migration.

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 4, item 1, first half). Part B is `2026-11-10-wave-4b-codex-cli.md`; it must not start before this plan's PR is merged.

## Global Constraints

- Branch: `refactor/wave-4a-dialect-adapter`, cut from `main` after Waves 0–3 have landed. One commit per task.
- Line numbers below were read at `a3c8504`. Waves 0–3 will have moved them: find each site by the quoted code, not the number.
- Wave 0 Task 1 already replaced the hand-derived dialect in `packages/runner/src/probe.ts`, `agent-run.ts` and `terminal.ts` with `CLI_DIALECT[...]`. If those lines still read `x.cli === 'copilot' ? 'copilot' : 'claude'`, Wave 0 has not landed: stop and report.
- **No behaviour change.** Every argv, env, file path and parsed value is byte-identical before and after. A test that has to change its assertions (not just its import path or the name of the function under test) means the refactor is wrong: stop and report.
- `packages/shared/` is protected. This plan's shared edits are exactly the list under "Shared changes"; nothing else in shared is touched.
- `@atlas/shared` stays pure: no `node:*` import, no `process.env` read, no file access in `cli/dialects.ts`.
- The runner imports only `@atlas/shared` and `@atlas/mcp`. The API never imports from `packages/runner`.
- No unit test spawns a real AI CLI. Runner tests keep their mocked `child_process`; API tests keep theirs.
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does.
- `.agents/` docs change in the same commit as the code they describe.
- Tests: run only the changed files' tests. No full suites, no e2e in this plan (nothing a user can see changes).
- API unit tests need their own DB: set `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave4a_test` (see `.agents/release-readiness.md`).
- Never kill processes by port or name; ports 4100/4101 belong to the user's own dev servers.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Shared changes (approving this plan approves these)

1. **New file `packages/shared/src/cli/dialects.ts`**, re-exported from `packages/shared/src/index.ts` (`export * from './cli/dialects.js';`). Exports, exactly:
   - `interface ICliAgentRunInput`
   - `interface ICliTerminalInput`
   - `interface ICliSpawn`
   - `interface ICliDialectSpec`
   - `const CLI_DIALECTS: Record<CliDialect, ICliDialectSpec>`
   - `function cliBinaryFor(cli: AgentCli, env: Record<string, string | undefined>): string`
   - `function atlasMcpConfigJson(url: string, token: string): string`
2. **New test file `packages/shared/src/cli/dialects.test.ts`.**
3. **`packages/shared/src/runner-protocol/index.ts`:** the three inline `'claude' | 'copilot' | 'ollama'` unions (`IAgentRunPayload.agent.cli`, `ITerminalJobPayload` start/resume `cli`, `ITerminalJobPayload` kill `cli`) become `AgentCli`. Same type today, so the wire format is unchanged and `RUNNER_PROTOCOL_VERSION` is **not** bumped here. `IPromptOneshotPayload.cli: 'claude' | 'ollama'` stays as it is: a one-shot always runs Claude Code.
4. **`packages/shared/src/types/index.ts`:** `IRunTraceSummary.source` (the field typed `'claude' | 'copilot' | 'unknown'`, near line 670) becomes `CliDialect | 'unknown'`. Same type today.

Nothing is removed from shared. `isClaudeDialect` stays (one caller, `agent-memory.ts`, see Task 5).

## Decisions made here (change any)

1. **Two adapter modules, not one and not three.** Argv is pure and needed on both sides of the wire, so it goes in shared. Parsing needs the price table and server code, so it stays in the API. Disk lookups on the runner are three small tables beside the code that already does them.
2. **The MCP config travels the way it does today.** The runner writes the JSON to a 0600 file and passes the path; the in-process executor passes the JSON inline. The spec takes both (`mcp.configFile`, `mcp.configJson`) rather than choosing one, because choosing would be a behaviour change.
3. **The duplicated helpers in `agent-runner.ts` are deleted, not wrapped.** `claudeIsolationArgs`, `allowedToolsFor` and `copilotDenyToolArgs` exist once more in the runner already; after this plan both callers use the shared spec. Their tests move to `dialects.test.ts` with the same assertions.
4. **Ollama's quirks stay where they are.** `cli === 'ollama'` (env overlay, no `--effort`, cost pinned to 0) is a CLI-level rule, not a dialect, and is the only raw `cli` comparison this plan leaves in executors.
5. **One known oddity is preserved, not fixed:** `parseRunTrace` labels an Ollama run's trace `source: 'unknown'` because it compares the raw `cli` to `'claude'`. Fixing it changes stored data; it is listed under "Found, not fixed".
6. **The result-line detector is not made per-dialect.** `detectCliResultLine` (API) and the inline check in the runner both look for `"type":"result"`, which is a no-op for any CLI that never prints one. Nothing needs to move.

## Found, not fixed

- Ollama traces are stored with `source: 'unknown'` (Decision 5). One-line fix once someone wants it: dispatch `parseRunTrace` on `CLI_DIALECT[cli]`.
- `packages/api/src/services/agent-runner.ts` spawns the bare names `claude` / `copilot` and ignores `ATLAS_CLAUDE_BINARY` / `ATLAS_COPILOT_BINARY`, unlike the runner and the in-process terminal host. Left as is.

## Review Focus

1. A Copilot item run on a machine with no `~/.copilot/mcp-config.json`: still denies `github-mcp-server` and nothing else (Task 1 test d, Task 2 existing test).
2. `COPILOT_HOME` set: the user MCP list is read from there, on the runner and in-process (Task 2 existing test, Task 3 moved test).
3. An agent whose `effort` is null on the runner payload: `--effort medium` is still passed (Task 2 Step 3 names the default; existing test "runs setup, then Claude…").
4. An agent run with no `cli` snapshot (old row, `cli` null): the trace is still guessed with the Claude parser and labelled `unknown` (Task 4 test c).
5. A terminal resumed in-process (no MCP file): argv has no `--mcp-config` and no `--additional-mcp-config` (Task 1 tests f and g).

---

### Task 1: The shared spawn spec

Pure functions that return today's argv. Nothing calls them yet.

**Files:**
- Create: `packages/shared/src/cli/dialects.ts`, `packages/shared/src/cli/dialects.test.ts`
- Modify: `packages/shared/src/index.ts`, `packages/shared/src/runner-protocol/index.ts`, `packages/shared/src/types/index.ts` (items 3 and 4 of "Shared changes")

**Interfaces (Produces):**

```ts
export interface ICliAgentRunInput {
    /** The raw CLI: Ollama takes no `--effort`. */
    cli: AgentCli;
    model: string;
    /** Already defaulted by the caller (`'medium'` when the agent has none). */
    effort: string;
    /** Names the staged command (`/atlas-<slug>`). */
    slug: string;
    runId: string;
    cwd: string;
    itemAttached: boolean;
    mcp: {
        /** The MCP endpoint, for a dialect configured by flags rather than by the JSON. */
        url: string;
        /** `atlasMcpConfigJson(url, token)`. */
        configJson: string;
        /** Where the caller wrote `configJson` (runner), or null to pass it inline (in-process). */
        configFile: string | null;
    };
    /** MCP servers the user registered for this dialect (`userMcpConfig`), without `atlas`. */
    userMcpServers: readonly string[];
}

export interface ICliTerminalInput {
    model: string;
    /** The UUID Atlas minted for the session. */
    cliSessionId: string;
    resume: boolean;
    /** Null in-process: those terminals carry no Atlas MCP entry today. */
    mcp: { url: string; configFile: string } | null;
}

export interface ICliSpawn {
    args: string[];
    /** Written to the child's stdin before it is closed; null writes nothing. */
    stdin: string | null;
}

export interface ICliDialectSpec {
    /** `env` overrides `name` (tests and odd installs). */
    binary: { env: string; name: string };
    /** The user's own MCP config for this dialect, read by the executor on an item run; null when the dialect needs no such list. */
    userMcpConfig: { homeEnv: string; homeDir: string; file: string } | null;
    agentRun(input: ICliAgentRunInput): ICliSpawn;
    terminal(input: ICliTerminalInput): string[];
}

export const CLI_DIALECTS: Record<CliDialect, ICliDialectSpec>;
export function cliBinaryFor(cli: AgentCli, env: Record<string, string | undefined>): string;
export function atlasMcpConfigJson(url: string, token: string): string;
```

Values the bodies must produce (copied from `packages/runner/src/agent-run.ts` `spawnCli` and `terminal.ts` `spawn`, which match `packages/api/src/services/agent-runner.ts` `spawnCli` and `cli-session-host.ts` flag for flag):

| | claude | copilot |
|---|---|---|
| `binary` | `{ env: 'ATLAS_CLAUDE_BINARY', name: 'claude' }` | `{ env: 'ATLAS_COPILOT_BINARY', name: 'copilot' }` |
| `userMcpConfig` | `null` | `{ homeEnv: 'COPILOT_HOME', homeDir: '.copilot', file: 'mcp-config.json' }` |
| MCP config value `M` | `configFile ?? configJson` | `configFile ? '@' + configFile : configJson` |
| effort args `E` | `cli === 'ollama' ? [] : ['--effort', effort]` | `['--effort', effort]` |
| `agentRun().args` | `--print --verbose` + (itemAttached: `--setting-sources project,local --strict-mcp-config`) + `--mcp-config M --model <model>` + `E` + `--output-format stream-json --allowedTools <T> --disallowedTools Task,WebFetch,WebSearch` | `-p <trigger> --agent atlas-<runId> --model <model>` + `E` + `--allow-all-tools --additional-mcp-config M` + (itemAttached: `--deny-tool <s>` for each of `github-mcp-server` then `userMcpServers`, de-duplicated, order kept) + `--autopilot --max-autopilot-continues 30 --add-dir <cwd> --no-color` |
| `agentRun().stdin` | `/atlas-<slug>` | `null` |
| `terminal()` | `[resume ? '--resume' : '--session-id', cliSessionId]` + (mcp: `--mcp-config <configFile>`) + `--model <model> --allowedTools <TT> --disallowedTools Task,WebFetch,WebSearch` | `[resume ? '--resume' : '--session-id', cliSessionId, '--model', <model>, '--allow-all-tools']` + (mcp: `--additional-mcp-config @<configFile>`) |

- `<T>` = `mcp__atlas,mcp__playwright,Bash,Read,Write,Edit,Glob,Grep` when `itemAttached`, else `mcp__atlas,mcp__playwright,mcp__claude_ai_Atlassian,Bash,Read,Write,Edit,Glob,Grep`.
- `<TT>` = `mcp__atlas,mcp__playwright,mcp__claude_ai_Atlassian,Bash,Read,Write,Edit,Glob,Grep`.
- `<trigger>` = `` `Execute the atlas-${slug} agent — read .atlas/constitution.md, .atlas/current-task.md, .atlas/outcome.md, and the relevant template, then complete the work.` ``
- `atlasMcpConfigJson(url, token)` = `JSON.stringify({ mcpServers: { atlas: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } })`.
- `cliBinaryFor(cli, env)` = `env[spec.binary.env] ?? spec.binary.name` for `spec = CLI_DIALECTS[CLI_DIALECT[cli]]`. `??`, not `||`: both current call sites treat an empty override as set.

Move the long WHY comments that explain these flags from `agent-runner.ts` (`claudeIsolationArgs`, `allowedToolsFor`, `copilotDenyToolArgs`, and the block above `const args =`) into `dialects.ts` beside the flag they explain. They are the only record of why each flag exists.

- [ ] **Step 1: Write the failing tests** in `dialects.test.ts`:

```ts
const base = { cli: 'claude', model: 'm', effort: 'high', slug: 'coder', runId: 'r1', cwd: '/w', itemAttached: true,
    mcp: { url: 'http://x/mcp', configJson: '{"j":1}', configFile: '/s/mcp.json' }, userMcpServers: [] } as const;

it('a) claude item run, MCP from a file', () => {
    expect(CLI_DIALECTS.claude.agentRun(base)).toEqual({
        args: ['--print', '--verbose', '--setting-sources', 'project,local', '--strict-mcp-config', '--mcp-config', '/s/mcp.json',
            '--model', 'm', '--effort', 'high', '--output-format', 'stream-json',
            '--allowedTools', 'mcp__atlas,mcp__playwright,Bash,Read,Write,Edit,Glob,Grep', '--disallowedTools', 'Task,WebFetch,WebSearch'],
        stdin: '/atlas-coder',
    });
});
it('b) claude run with no item: owner settings kept, Atlassian allowed, MCP inline', () => {
    const { args } = CLI_DIALECTS.claude.agentRun({ ...base, itemAttached: false, mcp: { ...base.mcp, configFile: null } });
    expect(args.slice(0, 4)).toEqual(['--print', '--verbose', '--mcp-config', '{"j":1}']);
    expect(args).not.toContain('--strict-mcp-config');
    expect(args[args.indexOf('--allowedTools') + 1]).toContain('mcp__claude_ai_Atlassian');
});
it('c) ollama passes no --effort', () => {
    expect(CLI_DIALECTS.claude.agentRun({ ...base, cli: 'ollama' }).args).not.toContain('--effort');
});
it('d) copilot item run denies the built-in server and each user server once', () => {
    expect(CLI_DIALECTS.copilot.agentRun({ ...base, cli: 'copilot', userMcpServers: ['jira', 'github-mcp-server'] })).toEqual({
        args: ['-p', 'Execute the atlas-coder agent — read .atlas/constitution.md, .atlas/current-task.md, .atlas/outcome.md, and the relevant template, then complete the work.',
            '--agent', 'atlas-r1', '--model', 'm', '--effort', 'high', '--allow-all-tools', '--additional-mcp-config', '@/s/mcp.json',
            '--deny-tool', 'github-mcp-server', '--deny-tool', 'jira',
            '--autopilot', '--max-autopilot-continues', '30', '--add-dir', '/w', '--no-color'],
        stdin: null,
    });
});
it('e) copilot run with no item denies nothing and passes inline JSON bare', () => {
    const { args } = CLI_DIALECTS.copilot.agentRun({ ...base, cli: 'copilot', itemAttached: false, userMcpServers: ['jira'], mcp: { ...base.mcp, configFile: null } });
    expect(args).not.toContain('--deny-tool');
    expect(args[args.indexOf('--additional-mcp-config') + 1]).toBe('{"j":1}');
});
it('f) claude terminal: start with MCP, resume without', () => {
    expect(CLI_DIALECTS.claude.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp: { url: 'http://x/mcp', configFile: '/s/c.json' } })).toEqual(
        ['--session-id', 'u', '--mcp-config', '/s/c.json', '--model', 'm',
            '--allowedTools', 'mcp__atlas,mcp__playwright,mcp__claude_ai_Atlassian,Bash,Read,Write,Edit,Glob,Grep', '--disallowedTools', 'Task,WebFetch,WebSearch']);
    expect(CLI_DIALECTS.claude.terminal({ model: 'm', cliSessionId: 'u', resume: true, mcp: null }).slice(0, 4)).toEqual(['--resume', 'u', '--model', 'm']);
});
it('g) copilot terminal: start with MCP, resume without', () => {
    expect(CLI_DIALECTS.copilot.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp: { url: 'http://x/mcp', configFile: '/s/c.json' } })).toEqual(
        ['--session-id', 'u', '--model', 'm', '--allow-all-tools', '--additional-mcp-config', '@/s/c.json']);
    expect(CLI_DIALECTS.copilot.terminal({ model: 'm', cliSessionId: 'u', resume: true, mcp: null })).toEqual(['--resume', 'u', '--model', 'm', '--allow-all-tools']);
});
it('h) binaries: ollama is the claude binary; an override wins, even an empty one', () => {
    expect(cliBinaryFor('ollama', {})).toBe('claude');
    expect(cliBinaryFor('copilot', { ATLAS_COPILOT_BINARY: '/x/copilot.cmd' })).toBe('/x/copilot.cmd');
    expect(cliBinaryFor('claude', { ATLAS_CLAUDE_BINARY: '' })).toBe('');
});
it('i) every dialect CLI_DIALECT can name has a spec', () => {
    for (const cli of AGENT_CLIS) expect(CLI_DIALECTS[CLI_DIALECT[cli]]).toBeDefined();
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/shared exec vitest run src/cli/dialects.test.ts`. Expected: FAIL, `Cannot find module './dialects.js'`.
- [ ] **Step 3:** Write `dialects.ts` from the Interfaces block and the table. Add the `index.ts` export. Make the two type edits (Shared changes 3 and 4).
- [ ] **Step 4:** Run the same command, then `pnpm -r typecheck`. Expected: PASS, and no package fails to typecheck (the two type edits are identities).
- [ ] **Step 5:** Commit: `refactor(shared): one spawn spec per CLI dialect`.

---

### Task 2: The runner builds from the spec

**Files:**
- Modify: `packages/runner/src/probe.ts` (`cliBinary`), `packages/runner/src/agent-run.ts` (`copilotDenyArgs`, `spawnCli`), `packages/runner/src/terminal.ts` (`type Cli`, `readTranscript`, `spawn`, the two tool constants), `packages/runner/src/configure.ts` (`registerMcp`)
- Test (unchanged, must stay green): `packages/runner/src/agent-run.test.ts`, `terminal.test.ts`, `terminal-pty.test.ts`, `probe.test.ts`, `configure.test.ts`, `oneshot.test.ts`
- Docs: `packages/runner/AGENTS.md` (one line under the file list: argv comes from `CLI_DIALECTS` in `@atlas/shared`; per-dialect disk paths are the `Record<CliDialect, …>` tables in `terminal.ts` and `configure.ts`)

**Interfaces:**
- Consumes: `CLI_DIALECTS`, `CLI_DIALECT`, `cliBinaryFor`, `atlasMcpConfigJson`, `ICliDialectSpec`, `AgentCli`, `CliDialect` from `@atlas/shared`.
- Produces:
  - `cliBinary(cli: AgentCli): string` in `probe.ts`: body is `cliBinaryFor(cli, process.env)`.
  - `userMcpServers(spec: ICliDialectSpec): string[]` in `agent-run.ts`, exported, replacing `copilotDenyArgs`. Returns `[]` when `spec.userMcpConfig` is null; otherwise the keys of `mcpServers` in `join(process.env[homeEnv]?.trim() || join(homedir(), homeDir), file)` without `atlas`; `[]` when the file is missing or not JSON.
  - `TRANSCRIPT_FILES: Record<CliDialect, (cliSessionId: string, cwd: string | null) => string[]>` in `terminal.ts`, not exported. `claude` and `copilot` return exactly the candidate lists the ternary in `readTranscript` builds today.
  - `MCP_CONFIG_FILE: Record<CliDialect, (home: string) => string | null>` in `configure.ts`, not exported. `claude` and `copilot` return the two paths `registerMcp` builds today; `null` will mean "this dialect needs no registration" (unused until 4b).

- [ ] **Step 1:** `probe.ts`: `cliBinary` as above. Nothing else in the file changes.
- [ ] **Step 2:** `agent-run.ts`: replace `copilotDenyArgs` with `userMcpServers`.
- [ ] **Step 3:** `agent-run.ts` `spawnCli`: keep writing `mcp-config.json` into `scratch` exactly as now, but take its content from `atlasMcpConfigJson(`${ctx.proxyUrl}/mcp`, payload.run_token)`. Replace the `dialect`, `effortArgs`, `tools` and `args` locals with one call:

```ts
const spec = CLI_DIALECTS[CLI_DIALECT[agent.cli]];
const { args, stdin } = spec.agentRun({
    cli: agent.cli, model: agent.model, effort: agent.effort ?? 'medium', slug: agent.slug, runId: payload.run_id, cwd,
    itemAttached: payload.item_attached,
    mcp: { url: `${ctx.proxyUrl}/mcp`, configJson, configFile: mcpConfig },
    userMcpServers: payload.item_attached ? userMcpServers(spec) : [],
});
```

  Replace `if (dialect === 'claude') child.stdin.write(…)` with `if (stdin !== null) child.stdin.write(stdin);`. In the `error` handler, the `"binary"` value becomes `spec.binary.name`. The Ollama env overlay and everything about streaming stay untouched.
- [ ] **Step 4:** `terminal.ts`: delete `type Cli`, `ALLOWED_TOOLS`, `DISALLOWED_TOOLS`. `readTranscript(cli: AgentCli, …)` reads `TRANSCRIPT_FILES[CLI_DIALECT[cli]](cliSessionId, cwd)`. In `spawn`, replace the `dialect` local and the two `args.push` lines with `const args = CLI_DIALECTS[CLI_DIALECT[p.cli]].terminal({ model: p.model, cliSessionId: p.cli_session_id, resume: p.action === 'resume', mcp: { url: `${ctx.proxyUrl}/mcp`, configFile: config } });` and write `config` from `atlasMcpConfigJson`.
- [ ] **Step 5:** `configure.ts` `registerMcp`: loop over `Object.keys(MCP_CONFIG_FILE) as CliDialect[]` instead of `['claude', 'copilot'] as const`; skip a dialect whose file is `null`. The log lines keep their wording.
- [ ] **Step 6:** Run: `pnpm -F @atlas/runner typecheck && pnpm -F @atlas/runner test`. Expected: all pass with **no test file edited**. `agent-run.test.ts` asserts the full Claude and Copilot argv and the deny list; `terminal.test.ts` asserts both PTY argvs; `configure.test.ts` asserts both files.
- [ ] **Step 7:** Update `packages/runner/AGENTS.md`.
- [ ] **Step 8:** Commit: `refactor(runner): build CLI argv from the shared dialect spec`.

---

### Task 3: The in-process executor and terminal host build from the spec

**Files:**
- Modify: `packages/api/src/services/agent-runner.ts` (delete `atlasMcpConfig`, `claudeIsolationArgs`, `allowedToolsFor`, `COPILOT_BUILTIN_MCP_SERVERS`, `copilotHome`, `copilotDenyToolArgs`; rewrite the argv block and the stdin write in `spawnCli`), `packages/api/src/services/cli-session-host.ts` (`resolveCliBinary`, the argv builder near `--session-id`, `DEFAULT_ALLOWED_TOOLS`, `DEFAULT_DISALLOWED_TOOLS`), `packages/api/src/main.ts` (the comment near line 206 that names the deleted helpers)
- Test: `packages/api/src/services/agent-runner-spawn.test.ts`, `packages/api/src/services/cli-session-host.test.ts`, `packages/api/src/services/agent-runner-child-process.test.ts`
- Docs: `.agents/architecture.md` (the paragraph near line 125 that names `claudeIsolationArgs` / `copilotDenyToolArgs`: point it at `CLI_DIALECTS` in `packages/shared/src/cli/dialects.ts`), `.agents/api-surface.md` (services index row for `agent-runner.ts`, near line 762: argv comes from the shared dialect spec)

**Interfaces:**
- Consumes: Task 1's exports.
- Produces: `userMcpServers(spec: ICliDialectSpec): string[]` exported from `agent-runner.ts`, same contract as the runner's (Task 2). It is a second copy on purpose: the API may not import the runner, and shared may not read files.

- [ ] **Step 1: Move the tests.** In `agent-runner-spawn.test.ts`:
  - `describe('claudeIsolationArgs')` and `describe('allowedToolsFor')`: delete. Task 1 tests a and b assert the same argv. Before deleting, check each `it` against a/b; if one asserts something a/b do not (for example the exact inline JSON carrying the token), add that assertion to `dialects.test.ts` as `atlasMcpConfigJson('http://x/mcp', 't')` equals the old expected string.
  - `describe('copilotDenyToolArgs')`: rename to `describe('userMcpServers')` and call `userMcpServers(CLI_DIALECTS.copilot)`. Each `it` keeps its fixture; the expectation changes from `['--deny-tool', 'github-mcp-server', '--deny-tool', 'jira']` to the list of user servers (`['jira']`), because the built-in and the flag now come from the spec (Task 1 test d). "leaves freedom scouts alone" is deleted (Task 1 test e owns it). Add:

```ts
it('returns nothing for a dialect with no user MCP config', () => {
    expect(userMcpServers(CLI_DIALECTS.claude)).toEqual([]);
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/agent-runner-spawn.test.ts`. Expected: FAIL, `userMcpServers` is not exported.
- [ ] **Step 3:** `agent-runner.ts` `spawnCli`: replace `bin`, `effortArgs`, `copilotTrigger`, `slashCommand` and the `args` ternary with one `CLI_DIALECTS[dialect].agentRun({...})` call. Inputs: `effort` as computed today, `itemAttached: issueId !== null`, `mcp: { url: ATLAS_MCP_URL, configJson: atlasMcpConfigJson(ATLAS_MCP_URL, runToken), configFile: null }`, `userMcpServers: issueId !== null ? userMcpServers(spec) : []`. `bin` becomes `spec.binary.name` (not `cliBinaryFor`: see "Found, not fixed"). The stdin block becomes `if (stdin !== null) child.stdin?.write(stdin);`. Delete the six helpers listed under Files.
- [ ] **Step 4:** `cli-session-host.ts`: `resolveCliBinary(cli)` returns `cliBinaryFor(cli, process.env)`. The argv builder keeps its `sessionId` guard and returns `CLI_DIALECTS[CLI_DIALECT[params.cli]].terminal({ model: params.model, cliSessionId: params.sessionId, resume: params.resume, mcp: null })`. Delete the two tool constants.
- [ ] **Step 5:** Run: `pnpm -F @atlas/api exec vitest run src/services/agent-runner-spawn.test.ts src/services/cli-session-host.test.ts src/services/agent-runner-child-process.test.ts src/routes/cli-availability.test.ts`. Expected: PASS. `cli-session-host.test.ts` asserts the in-process argv for both dialects and must pass unedited.
- [ ] **Step 6:** `pnpm -F @atlas/api typecheck && pnpm -F @atlas/api lint && pnpm lint:knip`. Expected: clean (knip confirms nothing still exports a deleted helper).
- [ ] **Step 7:** Update the two docs and the `main.ts` comment.
- [ ] **Step 8:** Commit: `refactor(api): in-process executor and terminal host use the shared dialect spec`.

---

### Task 4: The server-side reading adapter

**Files:**
- Create: `packages/api/src/services/cli-dialects.ts`, `packages/api/src/services/cli-dialects.test.ts`, `packages/api/src/services/copilot-cost-parser.ts`
- Modify: `packages/api/src/services/agent-runner.ts` (move `COPILOT_USD_PER_CREDIT`, the two regexes, `parseShortFormCount` and `parseCopilotCostFromOutput` to `copilot-cost-parser.ts`; delete `parseCostFromOutput`; re-export both names so `main.ts` and `parse-cost.test.ts` keep their imports; the two `activeRunCopilotAgent` spreads), `packages/api/src/services/agent-runner-remote.ts` (the `activeRunCopilotAgent` spread), `packages/api/src/services/run-trace-parser.ts` (export the per-dialect functions; delete the two dispatchers), `packages/api/src/services/agent-tests-evaluate-run.ts` (import path), `packages/api/src/services/cli-transcript-ingest.ts` (`resolveTranscriptPath`, the usage ternary, `ingestSubagents`)
- Test: `packages/api/src/services/run-trace-parser.test.ts`, `agent-run-trace.integration.test.ts`, `parse-cost.test.ts`, `cli-transcript-ingest.test.ts`, `agent-runner-remote.test.ts` (import paths only)
- Docs: `.agents/api-surface.md` services index: add `cli-dialects.ts` ("per-dialect cost, trace, final text, terminal transcript path and usage; `API_DIALECTS` is exhaustive over `CliDialect`") and `copilot-cost-parser.ts`

**Interfaces (Produces), all in `cli-dialects.ts`:**

```ts
export interface IApiDialect {
    parseCost(output: string): CostFields | null;
    parseTrace(output: string, startedAt: string | null): RunTraceSummary;
    extractTranscript(output: string): RunTranscript;
    /** The run's final answer with real newlines, lifted out of a JSON stream; null when the raw output is already the text to scan. */
    finalText(output: string): string | null;
    /** The agent body is staged under the user's home for the run (`activeRunCopilotAgent`). */
    stagesHomeAgentFile: boolean;
    /** In-process terminals only (`ATLAS_EXECUTION=local`); on a runner the runner reads the file. */
    sessionTranscriptPath(row: { cliSessionId: string; worktreePath: string | null }): { path: string | null; skipReason?: string };
    parseSessionUsage(content: string, fallbackModel: string): ReturnType<typeof parseClaudePtyUsage>;
}
export const API_DIALECTS: Record<CliDialect, IApiDialect>;
export function parseCostFromOutput(output: string, cli: AgentCli): CostFields | null;
export function parseRunTrace(outputText: string | null | undefined, cli: AgentCli | null | undefined, startedAt?: string | null): RunTraceSummary | null;
export function extractRunTranscript(outputText: string | null | undefined, cli: AgentCli | null | undefined): RunTranscript;
```

| member | claude | copilot |
|---|---|---|
| `parseCost` | `parseClaudeCostFromOutput` | `parseCopilotCostFromOutput` |
| `parseTrace` | `parseClaude` (export it as `parseClaudeTrace`) | `parseCopilot` (export as `parseCopilotTrace`) |
| `extractTranscript` | the Claude half of today's `extractRunTranscript` (extract as `extractClaudeTranscript` in `run-trace-parser.ts`) | the Copilot half (`extractCopilotTranscript`) |
| `finalText` | `extractClaudeResultText` | `extractClaudeResultText` — the same function on purpose: `parseRunOutcome` tries it on every run today, and Copilot's text output simply never matches. WHY comment says so. |
| `stagesHomeAgentFile` | `false` | `true` |
| `sessionTranscriptPath` | the Claude branch of `resolveTranscriptPath` | the Copilot branch |
| `parseSessionUsage` | `parseClaudePtyUsage` | `(content) => parseCopilotEventsUsage(content)` |

The three dispatchers keep their exact current behaviour:
- `parseCostFromOutput`: Ollama → Claude parse with `total_cost_usd: 0`; otherwise `API_DIALECTS[CLI_DIALECT[cli]].parseCost(output)`.
- `parseRunTrace`: empty output → `null`; `cli === 'claude' || cli === 'copilot'` → that dialect's `parseTrace`; anything else (Ollama, null) → the Claude guess labelled `unknown`, as now (Decision 5). Write it as a lookup, not an `else`: `const known = cli === 'ollama' || !cli ? null : API_DIALECTS[CLI_DIALECT[cli]];`.
- `extractRunTranscript`: empty output → three nulls; otherwise `API_DIALECTS[CLI_DIALECT[cli ?? 'claude']].extractTranscript(outputText)`.

`cli-dialects.ts` must not import `agent-runner.ts` or `cli-transcript-ingest.ts` (both import it). If `encodeClaudeProjectDir` / `claudeRecordedCwd` are defined in `cli-transcript-ingest.ts`, move them into `cli-dialects.ts` with the path functions.

`parseRunOutcome` is **not** changed in this plan; `finalText` is defined now so 4b can use it without widening this interface.

- [ ] **Step 1: Write the failing tests** in `cli-dialects.test.ts`:

```ts
it('a) every dialect has a full adapter', () => {
    for (const cli of AGENT_CLIS) {
        const d = API_DIALECTS[CLI_DIALECT[cli]];
        for (const k of ['parseCost', 'parseTrace', 'extractTranscript', 'finalText', 'sessionTranscriptPath', 'parseSessionUsage'] as const) expect(typeof d[k]).toBe('function');
    }
});
it('b) ollama cost is the Claude token counts at $0', () => {
    const out = '{"type":"result","subtype":"success","total_cost_usd":1.5,"usage":{"input_tokens":10,"output_tokens":20}}';
    expect(parseCostFromOutput(out, 'ollama')).toMatchObject({ total_cost_usd: 0, input_tokens: 10, output_tokens: 20 });
    expect(parseCostFromOutput(out, 'claude')).toMatchObject({ total_cost_usd: 1.5 });
});
it('c) a run with no cli snapshot, and an ollama run, are guessed as Claude and labelled unknown', () => {
    const out = '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}}';
    expect(parseRunTrace(out, null)?.source).toBe('unknown');
    expect(parseRunTrace(out, 'ollama')?.source).toBe('unknown');
    expect(parseRunTrace(out, 'claude')?.source).toBe('claude');
    expect(parseRunTrace('', 'claude')).toBeNull();
});
it('d) only copilot stages a home agent file', () => {
    expect(API_DIALECTS.copilot.stagesHomeAgentFile).toBe(true);
    expect(API_DIALECTS.claude.stagesHomeAgentFile).toBe(false);
});
it('e) a copilot terminal transcript is found by the session id alone; a claude one needs the worktree', () => {
    expect(API_DIALECTS.copilot.sessionTranscriptPath({ cliSessionId: 'u', worktreePath: null }).path).toMatch(/session-state[\\/]u[\\/]events\.jsonl$/);
    expect(API_DIALECTS.claude.sessionTranscriptPath({ cliSessionId: 'u', worktreePath: null })).toEqual({ path: null, skipReason: 'no worktree_path on row' });
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/cli-dialects.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Create `copilot-cost-parser.ts` (move, no edits) and `cli-dialects.ts` (table above). In `run-trace-parser.ts` export `parseClaudeTrace`, `parseCopilotTrace`, `extractClaudeTranscript`, `extractCopilotTranscript` and delete `parseRunTrace` / `extractRunTranscript`; the types `RunTraceSummary` and `RunTranscript` stay exported from there.
- [ ] **Step 4:** Point the callers at the adapter:
  - `agent-runner.ts`: import `parseCostFromOutput`, `parseRunTrace` from `./cli-dialects.js`; `export { parseCostFromOutput } from './cli-dialects.js'; export { parseCopilotCostFromOutput } from './copilot-cost-parser.js';`. Both `agent.cli === 'copilot' ? { activeRunCopilotAgent: … } : {}` spreads (here and in `agent-runner-remote.ts`) test `API_DIALECTS[CLI_DIALECT[agent.cli]].stagesHomeAgentFile` instead.
  - `agent-tests-evaluate-run.ts`: import `extractRunTranscript` from `./cli-dialects.js`.
  - `cli-transcript-ingest.ts`: `resolveTranscriptPath` keeps its `claude_session_id` null guard and then returns `API_DIALECTS[row.cli].sessionTranscriptPath(…)`; the usage ternary becomes `API_DIALECTS[cli].parseSessionUsage(content, fallbackModel)`; `ingestSubagents` dispatches through an in-file `const SUBAGENT_INGEST: Record<CliDialect, (args: SubagentIngestArgs) => Promise<void>>` whose two entries are today's two branches (they write to the DB, so they stay in this file). The `claudeParentTranscriptPath` / `copilotJsonl` arguments become `transcriptPath: resolved.path` and `content`, passed to both.
- [ ] **Step 5:** In the five existing test files, change only the import path of a moved name (`parseRunTrace`, `extractRunTranscript` → `./cli-dialects.js`). No assertion changes.
- [ ] **Step 6:** Run: `pnpm -F @atlas/api exec vitest run src/services/cli-dialects.test.ts src/services/run-trace-parser.test.ts src/services/parse-cost.test.ts src/services/claude-cost-parser.test.ts src/services/copilot-events-usage.test.ts src/services/cli-transcript-ingest.test.ts src/services/agent-runner-remote.test.ts src/services/agent-run-trace.integration.test.ts src/services/run-outcome-parser.test.ts`. Expected: PASS.
- [ ] **Step 7:** `pnpm -F @atlas/api typecheck && pnpm -F @atlas/api lint && pnpm lint:knip`. Expected: clean.
- [ ] **Step 8:** Update `.agents/api-surface.md`.
- [ ] **Step 9:** Commit: `refactor(api): per-dialect cost, trace and transcript reading behind API_DIALECTS`.

---

### Task 5: Close the last fall-through branches and prove there are none

**Files:**
- Modify: `packages/api/src/services/runner-exec.ts` (the `dialects` cast in `runnerFit`), `packages/api/src/services/agent-memory.ts` (comment only), `packages/web/src/components/RunEventViewer.tsx`, `packages/web/src/pages/AgentRunDetail.tsx` (the `source=` prop near line 721), `packages/web/src/pages/TerminalHistory.tsx` (the `source=` prop near line 174)
- Test: `packages/web/src/components/RunEventViewer.test.tsx`, `packages/api/src/services/runner-exec.test.ts` (unchanged, must stay green)
- Docs: `AGENTS.md` (the "CLI values" bullet: add "a new dialect is added by filling `CLI_DIALECTS` (`packages/shared/src/cli/dialects.ts`) and `API_DIALECTS` (`packages/api/src/services/cli-dialects.ts`); never add an `else` that a dialect can fall into"), `.agents/architecture.md` (the CLI/dialect section near line 124: one paragraph naming the two adapters and the three runner tables), `packages/shared/src/cli/index.ts` is **not** edited (its header comment is already right)

**Interfaces (Produces):**
- `RunEventViewer.tsx`: `export const RUN_EVENT_SOURCE: Record<CliDialect, { run: RunEventSource; pty: RunEventSource }>` = `{ claude: { run: 'agent-stream-json', pty: 'claude-pty' }, copilot: { run: 'copilot', pty: 'copilot' } }`. Inside the file, two more tables keyed by `RunEventSource` replace the three `source === 'copilot'` tests: `PREVIEW: Record<RunEventSource, (obj: Record<string, unknown>) => string>` and `DEFAULT_VIEW: Record<RunEventSource, 'text' | 'timeline'>` (`copilot: 'text'`, the other two `'timeline'`).
- `runner-exec.ts`: the list is typed `Array<CliDialect | 'ollama'>` with no cast; `caps[d]` then fails to compile if `IRunnerCapabilities` lacks a key for a dialect.

- [ ] **Step 1: Write the failing test** in `RunEventViewer.test.tsx`:

```ts
it('maps every dialect to a run source and a terminal source', () => {
    expect(RUN_EVENT_SOURCE.claude).toEqual({ run: 'agent-stream-json', pty: 'claude-pty' });
    expect(RUN_EVENT_SOURCE.copilot).toEqual({ run: 'copilot', pty: 'copilot' });
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/web exec vitest run src/components/RunEventViewer.test.tsx -t "maps every dialect"`. Expected: FAIL, `RUN_EVENT_SOURCE` is not exported.
- [ ] **Step 3:** Implement the three tables. `AgentRunDetail.tsx`: `source={RUN_EVENT_SOURCE[CLI_DIALECT[agent?.cli ?? 'claude']].run}`. `TerminalHistory.tsx`: `source={RUN_EVENT_SOURCE[transcriptQuery.data.source].pty}`.
- [ ] **Step 4:** `runner-exec.ts`: remove the `as Array<'claude' | 'copilot' | 'ollama'>` cast and annotate the element type as above.
- [ ] **Step 5:** `agent-memory.ts`: above the `isClaudeDialect(agent.cli) ? … : 'sonnet'` line, add the WHY: a one-shot (`prompt.oneshot`) always runs Claude Code, so an agent on any other dialect regenerates its memory with Claude's `sonnet`. No code change.
- [ ] **Step 6:** Run: `pnpm -F @atlas/web exec vitest run src/components/RunEventViewer.test.tsx src/pages/AgentRunDetail.test.tsx src/pages/TerminalHistory.test.tsx` and `pnpm -F @atlas/api exec vitest run src/services/runner-exec.test.ts`. Expected: PASS.
- [ ] **Step 7: The exhaustiveness proof.** Run:

```bash
grep -rnE "(===|!==) *'(claude|copilot)'|isClaudeDialect\(" packages/api/src packages/runner/src packages/web/src packages/shared/src --include='*.ts' --include='*.tsx' | grep -v '\.test\.'
```

Expected: exactly these lines and no others (line numbers will differ):

```
packages/api/src/services/cli-dialects.ts        cli === 'claude' || cli === 'copilot'   (parseRunTrace: positive test, the rest is the documented "unknown" guess)
packages/api/src/services/agent-memory.ts        isClaudeDialect(agent.cli) ? …           (one-shots always run Claude Code; Step 5 comment)
packages/web/src/pages/analytics/_TerminalSessionsCard.tsx   cli === 'copilot' && (       (a Copilot-only note; no else)
packages/shared/src/cli/index.ts                 isClaudeDialect definition and the asAgentCli doc comment
```

  If the first line was written as the lookup in Task 4 it will not appear at all; that is also a pass. Any other hit is a branch a new dialect can fall into: replace it with a `Record<CliDialect, …>` lookup before committing. Then run the second check, which must print nothing:

```bash
grep -rnE "\? *'copilot' *: *'claude'|\? *'claude' *: *'copilot'" packages/api/src packages/runner/src packages/web/src --include='*.ts' --include='*.tsx' | grep -v '\.test\.'
```

- [ ] **Step 8: The compile-time proof.** Temporarily change `CliDialect` in `packages/shared/src/types/index.ts` to `'claude' | 'copilot' | 'x'` (that one edit, nothing else) and run `pnpm -r typecheck`. Expected: errors in exactly these places, each "Property 'x' is missing": `CLI_DIALECTS` (shared), `TRANSCRIPT_FILES` (runner `terminal.ts`), `MCP_CONFIG_FILE` (runner `configure.ts`), `API_DIALECTS` and `SUBAGENT_INGEST` (api), `RUN_EVENT_SOURCE` (web). Paste the error list into the commit body, then **revert the edit** (`git checkout packages/shared/src/types/index.ts`) and confirm `git status --short packages/shared` prints nothing.
- [ ] **Step 9:** `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint && pnpm -F @atlas/web build && pnpm -F @atlas/web bundle:check`. Expected: clean, and the bundle report shows no budget exceeded (`cli/dialects.ts` is not imported by web code, so the shell bundle must not grow; if it grew, a web file imported `CLI_DIALECTS`: remove that import).
- [ ] **Step 10:** Update `AGENTS.md` and `.agents/architecture.md`.
- [ ] **Step 11:** Commit: `refactor: no dialect branch a new CLI can fall into`.

---

## Wave gate

On the branch after Task 5: `pnpm -r typecheck && pnpm -r lint && pnpm lint:knip`, then `pnpm -F @atlas/runner test` and `pnpm -F @atlas/shared test` (both small). The full release-readiness gates (`.agents/release-readiness.md`), including the runner e2e, run once before the PR is opened: they are this refactor's real proof, because they drive the fake Claude and Copilot CLIs through the unchanged argv.
