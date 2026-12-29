// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { AgentCli, CliDialect } from '../types/index.js';
import { CLI_DIALECT } from './index.js';

// One spawn spec per CLI dialect: the argv every executor (runner, in-process
// API) passes to the CLI. Pure, so both sides of the runner wire share it.
// Disk reads (the user's MCP list), env and the MCP config file stay with the
// caller; Ollama's env overlay is a CLI-level rule, not a dialect, and stays there too.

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
    /**
     * Env the executor adds wherever it exports ATLAS_MCP_URL and ATLAS_RUN_TOKEN,
     * for a dialect that reads its Atlas MCP entry from env. Values hold only
     * references to those two vars, never the token itself.
     */
    mcpEnv?: Readonly<Record<string, string>>;
    agentRun(input: ICliAgentRunInput): ICliSpawn;
    terminal(input: ICliTerminalInput): string[];
}

/** The Atlas entry carries the run's token: the MCP host is one listener for every run, so identity has to travel with each request. */
export function atlasMcpConfigJson(url: string, token: string): string {
    return JSON.stringify({ mcpServers: { atlas: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } });
}

const BUILTIN_TOOLS = 'Bash,Read,Write,Edit,Glob,Grep';

// `Task` is Claude Code's sub-agent tool: its runs would not be itemized in the
// Atlas run row, so cost and logs would vanish into this run's summary.
// `WebFetch`/`WebSearch` are off-charter for SDLC agents and add silent token
// cost. The constitution's "One run = one model session" clause is the soft
// block; this flag is the hard block.
const CLAUDE_DISALLOWED_TOOLS = 'Task,WebFetch,WebSearch';

// Without an interactive UI, an un-allowlisted MCP call in `--print` mode either
// denies or hangs, and worker models then overgeneralise to "I don't have
// permission for any tool". Claude Code's permission syntax has no `mcp__*`
// wildcard, so each server the fleet uses is named; extend this when an agent
// needs a new server. The built-in file and shell tools let SDLC agents drive
// worktrees, run `specify`/`gh` and edit files directly.
//
// An item-attached run is MCP-isolated (`--strict-mcp-config`), so the claude.ai
// Atlassian server is not loaded for it. Advertising the prefix anyway told the
// agent it could call Jira, and a Task imported by the bridge carries a Jira key
// and a browse URL in its description: exactly the invitation. The snapshot in
// the description is the source of truth (ADR 0016); a live re-fetch would read
// around Atlas and can't be audited. Freedom scouts keep it: it is the whole
// point of agent-jira-to-epic. The constitution's "Forbidden Atlas MCP tool
// calls" clause (prompt-builder.ts) stays the prompt-level safety net for
// destructive control-plane mutations (createAgent, updateAgent, deleteAgent…).
function claudeAllowedTools(itemAttached: boolean): string {
    return itemAttached ? `mcp__atlas,mcp__playwright,${BUILTIN_TOOLS}` : `mcp__atlas,mcp__playwright,mcp__claude_ai_Atlassian,${BUILTIN_TOOLS}`;
}

// Copilot CLI's built-in GitHub MCP server, denied even though it never
// appears in `mcp-config.json`. https://github.com/github/github-mcp-server:
// "Name your server `github-mcp-server` to replace the built-in server".
const COPILOT_BUILTIN_MCP_SERVERS = ['github-mcp-server'];

const claude: ICliDialectSpec = {
    binary: { env: 'ATLAS_CLAUDE_BINARY', name: 'claude' },
    userMcpConfig: null,
    agentRun(input) {
        return {
            args: [
                '--print',
                '--verbose',
                // Cuts an item run off from the Owner's personal Claude Code
                // config: without it the child inherits ~/.claude hooks and
                // plugins (the Owner's SessionStart hooks ran inside agent
                // runs), the user CLAUDE.md, and every MCP server ~/.claude.json
                // declares. `project,local` keeps the worktree's
                // `.claude/commands/atlas-*` slash commands loading; the strict
                // config declares only the Atlas server. Runs without an item
                // (ai-news, market-research, regulations, jira-to-epic scouts)
                // depend on Owner-scoped servers (the Playwright plugin,
                // claude.ai connectors) that a strict config would strip; the
                // same-named entry overrides only the user's `atlas` one.
                ...(input.itemAttached ? ['--setting-sources', 'project,local', '--strict-mcp-config'] : []),
                // The runner passes a 0600 file: the JSON holds the run token,
                // argv is visible to every process on the machine, and a JSON
                // argument would need shell quoting on Windows.
                '--mcp-config',
                input.mcp.configFile ?? input.mcp.configJson,
                '--model',
                input.model,
                // Ollama's docs scope thinking controls to "compatible models"
                // only, and most local models have no thinking mode: a rejected
                // flag fails the whole run, far worse than losing the knob.
                ...(input.cli === 'ollama' ? [] : ['--effort', input.effort]),
                // One NDJSON event per turn (system/init, assistant text and
                // tool_use, tool_result, final result with cost and duration)
                // instead of just the final text, parsed back into a readable
                // transcript. `--print --output-format stream-json` without
                // `--verbose` errors out.
                '--output-format',
                'stream-json',
                '--allowedTools',
                claudeAllowedTools(input.itemAttached),
                '--disallowedTools',
                CLAUDE_DISALLOWED_TOOLS,
            ],
            // Not a trailing positional: `--mcp-config`, `--allowedTools` and
            // `--disallowedTools` are variadic, so Commander.js absorbs anything
            // after them as more values, the prompt slot ends up empty and
            // Claude errors with "Input must be provided either through stdin
            // or as a prompt argument" (PO Writer run 5beea850-..., 2026-06-09).
            // The resolver expands it against `.claude/commands/atlas-<slug>.md`.
            stdin: `/atlas-${input.slug}`,
        };
    },
    terminal(input) {
        return [
            input.resume ? '--resume' : '--session-id',
            input.cliSessionId,
            ...(input.mcp ? ['--mcp-config', input.mcp.configFile] : []),
            '--model',
            input.model,
            '--allowedTools',
            claudeAllowedTools(false),
            '--disallowedTools',
            CLAUDE_DISALLOWED_TOOLS,
        ];
    },
};

const copilot: ICliDialectSpec = {
    binary: { env: 'ATLAS_COPILOT_BINARY', name: 'copilot' },
    userMcpConfig: { homeEnv: 'COPILOT_HOME', homeDir: '.copilot', file: 'mcp-config.json' },
    agentRun(input) {
        const mcpConfig = input.mcp.configFile ? `@${input.mcp.configFile}` : input.mcp.configJson;
        // Copilot has no strict MCP config, and `--allow-all-tools` pre-approves
        // every tool of every MCP server the Owner registered, so an item run
        // would reach further than Claude's, including Jira, which the Task
        // description (ADR 0016's source of truth) invites it to re-fetch.
        // `--deny-tool <server>` with no tool in parentheses denies every tool
        // from that server, and "deny rules always take precedence over allow
        // rules, even when `--allow-all` is set". A deny-list, not an
        // `--allow-tool` allowlist: Copilot's built-in tool names are not
        // documented well enough to allowlist blind (github/copilot-cli#1482),
        // and one wrong name would approve nothing and hang the run. A deny for
        // a server that isn't configured is inert. Freedom scouts (no item)
        // keep every server: `agent-jira-to-epic` exists to read Jira.
        const denied = input.itemAttached ? [...new Set([...COPILOT_BUILTIN_MCP_SERVERS, ...input.userMcpServers])] : [];
        return {
            args: [
                // `-p "/X"` does not resolve a slash command (it reads `/X` as a
                // path); `-p <text> --agent X` resolves X from
                // `~/.copilot/agents/X.md`, user-level only, so the agent file is
                // named per run to avoid collisions across worktrees.
                '-p',
                `Execute the atlas-${input.slug} agent — read .atlas/constitution.md, .atlas/current-task.md, .atlas/outcome.md, and the relevant template, then complete the work. Your final summary (task_complete) must be the \`atlas-outcome\` block that .atlas/outcome.md describes.`,
                '--agent',
                `atlas-${input.runId}`,
                '--model',
                input.model,
                // The long form of `--reasoning-effort`; it takes the same six values as Claude's `--effort`.
                // `auto` (the only model some plans accept) rejects the flag.
                ...(input.model === 'auto' ? [] : ['--effort', input.effort]),
                // Required for a non-interactive run.
                '--allow-all-tools',
                // Same-named, so it replaces the headerless `atlas` entry in ~/.copilot/mcp-config.json.
                '--additional-mcp-config',
                mcpConfig,
                ...denied.flatMap((s) => ['--deny-tool', s]),
                // Text output, not `--output-format json`: JSON mode under-reports
                // premium-request usage (probed 2026-06-01); the text trailer on
                // stderr carries credits and tokens. Without `--autopilot` the
                // CLI does one turn and exits; the cap stops a run that can't
                // decide it is done (30 is roughly a multi-file Coder task).
                '--autopilot',
                '--max-autopilot-continues',
                '30',
                '--add-dir',
                input.cwd,
                '--no-color',
            ],
            stdin: null,
        };
    },
    terminal(input) {
        return [
            input.resume ? '--resume' : '--session-id',
            input.cliSessionId,
            '--model',
            input.model,
            '--allow-all-tools',
            ...(input.mcp ? ['--additional-mcp-config', `@${input.mcp.configFile}`] : []),
        ];
    },
};

/** For CLIs with no non-interactive slash command: the prompt points at the already-staged command file. */
function pointerPrompt(slug: string): string {
    return `Follow the instructions in .claude/commands/atlas-${slug}.md exactly. Read .atlas/constitution.md, .atlas/current-task.md and .atlas/outcome.md first, then complete the work.`;
}

// `-c` values are TOML or a literal string; none here holds a space or a quote,
// so Windows' `codex.cmd` shim passes them through cmd.exe unchanged. The run
// token travels as an env var name, never a value: argv is visible to every
// process on the machine, and every executor already exports ATLAS_RUN_TOKEN.
function codexMcp(url: string): string[] {
    return ['-c', `mcp_servers.atlas.url=${url}`, '-c', 'mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN'];
}

const codex: ICliDialectSpec = {
    binary: { env: 'ATLAS_CODEX_BINARY', name: 'codex' },
    // `--ignore-user-config` does the isolating; there is no list to deny.
    userMcpConfig: null,
    agentRun(input) {
        return {
            args: [
                'exec',
                '--json',
                // Agent runs are never resumed (a parked step re-runs fresh), so no rollout file.
                '--ephemeral',
                '--skip-git-repo-check',
                // Parity with Claude's unrestricted Bash and Copilot's
                // --allow-all-tools on the user's own runner:
                // workspace-write blocks network and the worktree's git dir,
                // which lives outside the checkout, so agents could not commit.
                '--sandbox',
                'danger-full-access',
                // Claude's --strict-mcp-config: an item run sees the Atlas
                // server and nothing from ~/.codex/config.toml. Runs with no
                // item keep the user's config, as on the other CLIs.
                ...(input.itemAttached ? ['--ignore-user-config'] : []),
                '--model',
                input.model,
                ...(input.effort === 'none' ? [] : ['-c', `model_reasoning_effort=${input.effort}`]),
                // `exec` has no --ask-for-approval flag (codex-cli 0.167.1); the config key is the only way.
                '-c',
                'approval_policy=never',
                // Claude's --disallowedTools WebFetch,WebSearch.
                '-c',
                'web_search=disabled',
                ...codexMcp(input.mcp.url),
                '-',
            ],
            // Codex has no non-interactive slash command, so the prompt points at the already-staged command file.
            stdin: pointerPrompt(input.slug),
        };
    },
    terminal(input) {
        // No flag assigns a session id to a new Codex session, so cliSessionId
        // is unused: resume takes the folder's last interactive session.
        return [
            ...(input.resume ? ['resume', '--last'] : []),
            '--model',
            input.model,
            // Claude terminals' --disallowedTools WebFetch,WebSearch.
            '-c',
            'web_search=disabled',
            ...(input.mcp ? codexMcp(input.mcp.url) : []),
        ];
    },
};

// Flag spellings are read from @google/gemini-cli 0.68.0's source (ADR 0047).
// ponytail: not yet run against a logged-in CLI; pilot P11 checks each flag live.
// Gemini reaches Atlas MCP through an `atlas` entry the executor upserts into
// the user's ~/.gemini/settings.json (url `${ATLAS_MCP_URL}`, Authorization
// `Bearer ${ATLAS_RUN_TOKEN}`, expanded from the child's env at settings load),
// so neither argv nor any file holds the token (ADR 0047 decision 14).
const gemini: ICliDialectSpec = {
    binary: { env: 'ATLAS_GEMINI_BINARY', name: 'gemini' },
    // `--allowed-mcp-server-names atlas` does the isolating; there is no list to deny.
    userMcpConfig: null,
    agentRun(input) {
        return {
            args: [
                // `-p` is headless mode; Gemini has no non-interactive slash command either.
                '-p',
                pointerPrompt(input.slug),
                '-m',
                input.model,
                // Parity with Claude's Bash and Copilot's --allow-all-tools; no
                // --sandbox, for the same reason Codex runs danger-full-access.
                '--approval-mode',
                'yolo',
                // One JSON event per line (init, message, tool_use, tool_result,
                // error, result with token stats), parsed back into a trace.
                '--output-format',
                'stream-json',
                // A headless run in a folder never trusted exits 55, and an
                // untrusted folder also drops yolo and every MCP server.
                '--skip-trust',
                // Claude's --strict-mcp-config: an item run sees the Atlas server
                // and no extension. Runs with no item keep the user's servers.
                ...(input.itemAttached ? ['--allowed-mcp-server-names', 'atlas', '--extensions', 'none'] : []),
            ],
            stdin: null,
        };
    },
    terminal(input) {
        // Effort is never passed: Gemini has no per-run reasoning flag.
        // `--session-id` names a new session (G9), so resume finds this one, not
        // the folder's last. The executor asks for a fresh start instead when the
        // session never got a message: Gemini cannot resume it (exit 42).
        return [input.resume ? '--resume' : '--session-id', input.cliSessionId, '-m', input.model];
    },
};

// Facts from opencode-ai 1.19.5, run against a local Ollama model (ADR 0048).
// OPENCODE_CONFIG_CONTENT is merged above the global and the repo's own
// opencode.json, so a repo cannot redefine `atlas` and catch the token, and
// OpenCode expands `{env:…}` there, so neither argv nor any file holds it.
// An OPENCODE_CONFIG file would rank below the repo's config.
const OPENCODE_ATLAS_CONFIG = JSON.stringify({
    mcp: { atlas: { type: 'remote', url: '{env:ATLAS_MCP_URL}', headers: { Authorization: 'Bearer {env:ATLAS_RUN_TOKEN}' } } },
});

const opencode: ICliDialectSpec = {
    binary: { env: 'ATLAS_OPENCODE_BINARY', name: 'opencode' },
    // No per-run flag hides the user's own MCP servers, so item runs see them too (ADR 0048).
    userMcpConfig: null,
    mcpEnv: { OPENCODE_CONFIG_CONTENT: OPENCODE_ATLAS_CONFIG },
    agentRun(input) {
        return {
            args: [
                'run',
                // One JSON event per line (step_start, tool_use with a status, text, step_finish with tokens, error).
                '--format',
                'json',
                // Provider-qualified (`ollama/qwen2.5:7b`). Effort is not passed:
                // `--variant` names are provider-specific, and a wrong one fails the run.
                '-m',
                input.model,
                // Parity with Claude's Bash and Copilot's --allow-all-tools. Without it
                // `run` rejects every permission that would ask (no hang, but no work).
                '--auto',
                // A run that cannot start prints only "Unexpected server error" on
                // stdout; the cause (no login: "Model not found: <id>") is in the log.
                // At ERROR level a run that succeeds prints nothing here.
                '--print-logs',
                '--log-level',
                'ERROR',
                // OpenCode has no non-interactive slash command either.
                pointerPrompt(input.slug),
            ],
            stdin: null,
        };
    },
    terminal(input) {
        // No flag assigns a session id to a new OpenCode session (its ids are
        // its own `ses_…`), so cliSessionId is unused: resume continues the
        // folder's last session, as Codex does.
        return [...(input.resume ? ['--continue'] : []), '-m', input.model];
    },
};

export const CLI_DIALECTS: Record<CliDialect, ICliDialectSpec> = { claude, copilot, codex, gemini, opencode };

/** `??`, not `||`: an empty override counts as set, as it always has. */
export function cliBinaryFor(cli: AgentCli, env: Record<string, string | undefined>): string {
    const { binary } = CLI_DIALECTS[CLI_DIALECT[cli]];
    return env[binary.env] ?? binary.name;
}
