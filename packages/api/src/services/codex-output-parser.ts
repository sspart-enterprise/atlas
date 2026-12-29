// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Reads `codex exec --json` output (one event per line) and Codex rollout
// files. Field names are codex 0.167.1's; the nesting comes from its
// published examples and is unverified against a live run (ADR 0038).
//
// Codex reports tokens only, never dollars, and many users pay through a
// ChatGPT plan, so `total_cost_usd` is always null (invariant X7): a Codex run
// counts as $0 toward a budget. `input_tokens` includes the cached part; it is
// split out so the columns mean what they mean for Claude.

import type { CostFields } from './claude-cost-parser.js';
import {
    CALLS_CAP,
    eachLine,
    emptyTrace,
    FILES_CAP,
    REPLY_CAP,
    SEQUENCE_CAP,
    type RunTraceSummary,
    type RunTranscript,
} from './run-trace-parser.js';

type Obj = Record<string, unknown>;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null ? (v as Obj) : {});

function tokens(usage: Obj, into: { input: number; cached: number; output: number }): void {
    into.input += num(usage['input_tokens']);
    into.cached += num(usage['cached_input_tokens']);
    into.output += num(usage['output_tokens']);
}

function costFields(t: { input: number; cached: number; output: number }): CostFields {
    return {
        input_tokens: Math.max(0, t.input - t.cached),
        cache_read_tokens: t.cached,
        output_tokens: t.output,
        cache_creation_tokens: null,
        total_cost_usd: null,
        credits: null,
    };
}

/** Every `item.completed` item, in order. `item.started` / `item.updated` repeat the same id. */
function eachCompletedItem(output: string, visit: (item: Obj) => void): void {
    eachLine(output, (event) => {
        if (event['type'] === 'item.completed') visit(obj(event['item']));
    });
}

/** The tool name a completed item counts as, or null when it is not a tool call. */
function toolName(item: Obj): string | null {
    switch (item['type']) {
        case 'command_execution':
        case 'file_change':
        case 'web_search':
        case 'collab_tool_call':
            return item['type'];
        case 'mcp_tool_call':
            return typeof item['server'] === 'string' && typeof item['tool'] === 'string' ? `mcp__${item['server']}__${item['tool']}` : 'mcp__unknown';
        default:
            return null;
    }
}

function toolInput(item: Obj): Obj {
    switch (item['type']) {
        case 'command_execution':
            return { command: item['command'] };
        case 'file_change':
            return { changes: item['changes'] };
        case 'web_search':
            return { query: item['query'] };
        case 'mcp_tool_call':
            return obj(item['arguments']);
        default:
            return {};
    }
}

/** Tokens summed over every turn; null for a run cut short before any `turn.completed`. */
export function parseCodexCost(output: string): CostFields | null {
    const t = { input: 0, cached: 0, output: 0 };
    let turns = 0;
    eachLine(output, (event) => {
        if (event['type'] !== 'turn.completed') return;
        turns += 1;
        tokens(obj(event['usage']), t);
    });
    return turns === 0 ? null : costFields(t);
}

export function parseCodexTrace(output: string, _startedAt: string | null): RunTraceSummary {
    const out = emptyTrace('codex');
    out.thinking_blocks = 0;
    out.errors = 0;
    const files = new Set<string>();
    let turnHadError = false;
    eachLine(output, (event) => {
        if (event['type'] === 'turn.started') turnHadError = false;
        // An unauthenticated run prints only `turn.failed`; when an `error` came first, it repeats that error.
        if (event['type'] === 'error' || (event['type'] === 'turn.failed' && !turnHadError)) {
            (out.errors as number) += 1;
            turnHadError = event['type'] === 'error';
            return;
        }
        if (event['type'] !== 'item.completed') return;
        const item = obj(event['item']);
        if (item['type'] === 'agent_message') out.turns += 1;
        if (item['type'] === 'reasoning') (out.thinking_blocks as number) += 1;
        // A declined or killed command has no exit code; its status still says it failed.
        const failed = item['status'] === 'failed' || item['status'] === 'declined';
        if (failed || (item['type'] === 'command_execution' && num(item['exit_code']) !== 0)) (out.errors as number) += 1;
        if (item['type'] === 'file_change' && Array.isArray(item['changes'])) {
            for (const change of item['changes']) {
                const path = obj(change)['path'];
                if (typeof path !== 'string' || files.has(path)) continue;
                if (files.size < FILES_CAP) files.add(path);
                else out.truncated = true;
            }
        }
        const name = toolName(item);
        if (name === null) return;
        out.tool_calls += 1;
        out.tools[name] = (out.tools[name] ?? 0) + 1;
        if (out.tool_sequence.length < SEQUENCE_CAP) out.tool_sequence.push(name);
        else out.truncated = true;
    });
    out.files_touched = [...files].sort();
    return out;
}

/** The text of the last completed `agent_message` item. */
export function extractCodexFinalText(output: string): string | null {
    let text: string | null = null;
    eachCompletedItem(output, (item) => {
        if (item['type'] === 'agent_message' && typeof item['text'] === 'string') text = item['text'];
    });
    return text;
}

export function extractCodexTranscript(output: string): RunTranscript {
    const commands: string[] = [];
    const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
    eachCompletedItem(output, (item) => {
        const name = toolName(item);
        if (name === null) return;
        if (calls.length < CALLS_CAP) calls.push({ name, input: toolInput(item) });
        if (typeof item['command'] === 'string' && commands.length < CALLS_CAP) commands.push(item['command']);
    });
    const reply = extractCodexFinalText(output);
    return { reply: reply === null ? null : reply.slice(0, REPLY_CAP), commands, tool_calls: calls };
}

/** The last `token_count` with numbers in a rollout file (terminal sessions); null when there is none. */
export function parseCodexRolloutUsage(content: string): CostFields | null {
    let last: Obj | null = null;
    eachLine(content, (event) => {
        const payload = obj(event['payload']);
        if (event['type'] !== 'event_msg' || payload['type'] !== 'token_count') return;
        const total = obj(payload['info'])['total_token_usage'];
        if (typeof total === 'object' && total !== null) last = total as Obj;
    });
    if (last === null) return null;
    const t = { input: 0, cached: 0, output: 0 };
    tokens(last, t);
    return costFields(t);
}

const commandText = (v: unknown): unknown => (Array.isArray(v) ? v.filter((p) => typeof p === 'string').join(' ') : v);

function callArguments(raw: unknown): Obj {
    try {
        return typeof raw === 'string' ? obj(JSON.parse(raw)) : {};
    } catch {
        return {};
    }
}

/**
 * A terminal session's rollout: what the person and the agent said, and the
 * tools it called. Only `response_item` is read; `event_msg` repeats the same
 * messages. Shape unverified against a live run (Wave 4b R3).
 */
function rolloutSearchText(p: Obj, push: (v: unknown) => void): void {
    if (p['type'] === 'message' && (p['role'] === 'user' || p['role'] === 'assistant')) {
        if (!Array.isArray(p['content'])) return;
        for (const block of p['content']) {
            const b = obj(block);
            if (b['type'] === 'input_text' || b['type'] === 'output_text') push(b['text']);
        }
        return;
    }
    if (p['type'] === 'function_call') {
        push(p['name']);
        push(commandText(callArguments(p['arguments'])['command']));
        return;
    }
    if (p['type'] === 'local_shell_call') {
        push(p['type']);
        push(commandText(obj(p['action'])['command']));
    }
}

/** The replies, tool names, commands and changed paths; reasoning and command output are left out. */
export function codexSearchText(output: string): string {
    const out: string[] = [];
    const push = (v: unknown) => {
        if (typeof v === 'string' && v.length > 0) out.push(v);
    };
    eachLine(
        output,
        (event) => {
            if (event['type'] === 'response_item') return rolloutSearchText(obj(event['payload']), push);
            if (event['type'] !== 'item.completed') return;
            const item = obj(event['item']);
            if (item['type'] === 'agent_message') push(item['text']);
            push(toolName(item));
            push(item['command']);
            if (Array.isArray(item['changes'])) for (const change of item['changes']) push(obj(change)['path']);
        },
        push,
    );
    return out.join('\n');
}
