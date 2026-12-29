// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { CLI_DIALECT, type AgentCli, type CliDialect } from '@atlas/shared';
import { parseClaudeCostFromOutput, type CostFields } from './claude-cost-parser.js';
import { parseCopilotCostFromOutput } from './copilot-cost-parser.js';
import { extractOpenCodeFinalText, extractOpenCodeTranscript, openCodeSearchText, parseOpenCodeCost, parseOpenCodeTrace } from './opencode-output-parser.js';
import { extractGeminiFinalText, extractGeminiTranscript, geminiSearchText, parseGeminiCost, parseGeminiTrace } from './gemini-output-parser.js';
import {
    codexSearchText,
    extractCodexFinalText,
    extractCodexTranscript,
    parseCodexCost,
    parseCodexRolloutUsage,
    parseCodexTrace,
} from './codex-output-parser.js';
import {
    claudeSearchText,
    copilotSearchText,
    emptyTrace,
    extractClaudeTranscript,
    extractCopilotTranscript,
    parseClaudeTrace,
    parseCopilotTrace,
    type RunTraceSummary,
    type RunTranscript,
} from './run-trace-parser.js';
import { extractClaudeResultText } from './run-outcome-parser.js';
import { parseClaudePtyUsage } from './pty-transcript-usage.js';
import { parseCopilotEventsUsage } from './copilot-events-usage.js';

// How the server reads what a CLI wrote: cost, trace, final text and the
// terminal transcript on disk. Keyed by dialect (the output format), not by
// `cli`: Ollama runs the Claude binary and writes Claude's stream.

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
    /** What was said and done, uncapped: the source of the transcript search index. */
    searchText(raw: string): string;
}

/**
 * Pure string transform — Claude's filename rule for a project directory.
 * Replaces EVERY character that is not [a-zA-Z0-9-] with `-`. This was
 * discovered empirically: the previous "drop `:`, replace `\` / `/`" rule
 * was a guess that broke on any path containing `.` (e.g. user names like
 * `sspart`) or `_` (e.g. atlas's worktree dir `atlas__terminal__
 * <short>` which becomes `atlas--terminal--<short>` on disk). Claude
 * collapses none of the resulting dashes, so `C:\Users\X` becomes
 * `C--Users-X` (NOT `C-Users-X`).
 */
export function encodeClaudeProjectDir(absPath: string): string {
    return absPath.replace(/[^a-zA-Z0-9-]/g, '-');
}

/**
 * The cwd as Claude records it. Claude names the project dir after the
 * symlink-resolved cwd, so a worktree under a symlinked folder (every path
 * under macOS `/tmp`, which is `/private/tmp`) is filed somewhere the raw
 * path never encodes to. The worktree itself is often gone by ingest time
 * (Stop tears it down), so resolve the longest prefix that still exists and
 * re-attach the rest.
 */
export function claudeRecordedCwd(absPath: string): string {
    if (!path.isAbsolute(absPath)) return absPath;
    let head = absPath;
    const tail: string[] = [];
    while (true) {
        try {
            return path.join(realpathSync(head), ...tail);
        } catch {
            const parent = path.dirname(head);
            if (parent === head) return absPath;
            tail.unshift(path.basename(head));
            head = parent;
        }
    }
}

export const API_DIALECTS: Record<CliDialect, IApiDialect> = {
    claude: {
        parseCost: parseClaudeCostFromOutput,
        parseTrace: parseClaudeTrace,
        extractTranscript: extractClaudeTranscript,
        finalText: extractClaudeResultText,
        stagesHomeAgentFile: false,
        sessionTranscriptPath({ cliSessionId, worktreePath }) {
            if (!worktreePath) return { path: null, skipReason: 'no worktree_path on row' };
            const file = (cwd: string) =>
                path.join(homedir(), '.claude', 'projects', encodeClaudeProjectDir(cwd), `${cliSessionId}.jsonl`);
            const resolved = file(claudeRecordedCwd(worktreePath));
            return { path: existsSync(resolved) ? resolved : file(worktreePath) };
        },
        parseSessionUsage: parseClaudePtyUsage,
        searchText: claudeSearchText,
    },
    copilot: {
        parseCost: parseCopilotCostFromOutput,
        parseTrace: parseCopilotTrace,
        extractTranscript: extractCopilotTranscript,
        // The same function as Claude's on purpose: `parseRunOutcome` tries it
        // on every run today, and Copilot's text output simply never matches.
        finalText: extractClaudeResultText,
        stagesHomeAgentFile: true,
        // The dir is the uuid Atlas passed via `--session-id` (copilot honors
        // it), so no worktree is needed. `events.jsonl` is written lazily —
        // only after the user interacts — so a quick-exit session has none.
        sessionTranscriptPath: ({ cliSessionId }) => ({
            path: path.join(homedir(), '.copilot', 'session-state', cliSessionId, 'events.jsonl'),
        }),
        parseSessionUsage: (content) => parseCopilotEventsUsage(content),
        searchText: copilotSearchText,
    },
    codex: {
        parseCost: parseCodexCost,
        parseTrace: parseCodexTrace,
        extractTranscript: extractCodexTranscript,
        finalText: extractCodexFinalText,
        stagesHomeAgentFile: false,
        // Codex cannot be told a session id, so its rollout is found by folder,
        // and only a runner does that (Decision 10).
        sessionTranscriptPath: () => ({ path: null, skipReason: 'codex transcripts are read on a runner' }),
        parseSessionUsage: (content) => parseCodexRolloutUsage(content),
        searchText: codexSearchText,
    },
    gemini: {
        parseCost: parseGeminiCost,
        parseTrace: parseGeminiTrace,
        extractTranscript: extractGeminiTranscript,
        finalText: extractGeminiFinalText,
        stagesHomeAgentFile: false,
        // Gemini files a session under a per-project id from its own
        // registry, so the chat file is found on a runner or not at all.
        sessionTranscriptPath: () => ({ path: null, skipReason: 'gemini transcripts are read on a runner' }),
        // Terminal transcripts are not read yet (TRANSCRIPT_FILES.gemini is empty), so no usage either; pilot P11.
        parseSessionUsage: () => null,
        searchText: geminiSearchText,
    },
    opencode: {
        parseCost: parseOpenCodeCost,
        parseTrace: parseOpenCodeTrace,
        extractTranscript: extractOpenCodeTranscript,
        finalText: extractOpenCodeFinalText,
        stagesHomeAgentFile: false,
        // OpenCode keeps sessions in one SQLite database, not in a file per session (ADR 0048).
        sessionTranscriptPath: () => ({ path: null, skipReason: 'opencode keeps sessions in a database, not a file' }),
        parseSessionUsage: () => null,
        searchText: openCodeSearchText,
    },
};

// Ollama runs are free. They emit Claude stream-json, so the token counts are
// real and worth keeping, but `total_cost_usd` in that payload is whatever the
// CLI computed from Anthropic's price table against a model it never billed —
// meaningless here. Zero it out so Analytics shows Ollama at $0 rather than a
// phantom charge.
//
// Never throws: completeRun, errorRun and the orphan reaper all persist a run
// after this, and a transcript the parser chokes on must cost the run its
// numbers, not its status (a reaper batch that throws strands every step).
export function parseCostFromOutput(output: string, cli: AgentCli): CostFields | null {
    try {
        const parsed = API_DIALECTS[CLI_DIALECT[cli]].parseCost(output);
        return parsed && cli === 'ollama' ? { ...parsed, total_cost_usd: 0 } : parsed;
    } catch (err) {
        console.warn(`[cli-dialects] cost parse failed (${cli}): ${(err as Error).message}`);
        return null;
    }
}

/**
 * Summarise one dispatch's transcript.
 *
 * `null` when there is nothing to read — which is what every run before this
 * shipped returns, and why consumers must render it as "—" rather than zero.
 */
export function parseRunTrace(
    outputText: string | null | undefined,
    cli: AgentCli | null | undefined,
    startedAt?: string | null,
): RunTraceSummary | null {
    if (!outputText || outputText.trim().length === 0) return null;
    const at = startedAt ?? null;
    const known = cli === 'ollama' || !cli ? null : API_DIALECTS[CLI_DIALECT[cli]];
    if (known) return known.parseTrace(outputText, at);
    // An older run has no `cli` snapshot. Claude's shape is the one Atlas has
    // written for most of its life, and a transcript it cannot read comes back
    // as zeroes rather than a lie about a CLI it never ran. Ollama lands here
    // too and is labelled `unknown` (kept: fixing it changes stored data).
    const guess = parseClaudeTrace(outputText, at);
    return guess.turns === 0 && guess.tool_calls === 0 ? emptyTrace('unknown') : { ...guess, source: 'unknown' };
}

export function extractRunTranscript(
    outputText: string | null | undefined,
    cli: AgentCli | null | undefined,
): RunTranscript {
    if (!outputText || outputText.trim().length === 0) return { reply: null, commands: null, tool_calls: null };
    return API_DIALECTS[CLI_DIALECT[cli ?? 'claude']].extractTranscript(outputText);
}

/** Far below Postgres's 1 MB `tsvector` limit, and well past what any query needs. */
export const SEARCH_TEXT_CAP = 200_000;

/** The searchable extract of a stored (already masked) transcript; `''` when there is none. */
export function extractSearchText(raw: string | null | undefined, cli: AgentCli | null | undefined): string {
    if (!raw || raw.trim().length === 0) return '';
    // A JSON-escaped \u0000 decodes to a NUL, which Postgres text refuses.
    return API_DIALECTS[CLI_DIALECT[cli ?? 'claude']].searchText(raw).replaceAll('\0', '').slice(0, SEARCH_TEXT_CAP);
}
