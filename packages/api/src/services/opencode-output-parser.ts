// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Reads `opencode run --format json` output: one event per line, each with a
// numeric `timestamp`, a `sessionID` and a `part`. `step_start` / `step_finish`
// bracket one model call; `step_finish.part.tokens` carries its usage.
// `tool_use` arrives once per call, after it finished, with
// `part.state.status` `completed` or `error`. `text` is assistant text, and
// `error` is a run that could not start or whose model call failed. There is no
// `result` line: the process exits after the last step. Checked against
// opencode-ai 1.19.5 (ADR 0048; fixture `__fixtures__/opencode-run.jsonl`).
//
// Cost stays null (plan Decision 25). OpenCode prices runs from models.dev,
// which is wrong for subscription and local providers, so only tokens are kept.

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

const part = (event: Obj): Obj => obj(event['part']);
const state = (event: Obj): Obj => obj(part(event)['state']);
const input = (event: Obj): Obj => obj(state(event)['input']);

const SHELL_TOOL = 'bash';
// Both take `filePath`: `write` creates or overwrites, `edit` changes in place.
const FILE_WRITE_TOOLS = new Set(['write', 'edit']);

/**
 * OpenCode names an MCP tool `<server>_<tool>` (`atlas_getItem`), and its own
 * tools have no `_`. Atlas counts it as Claude's `mcp__<server>__<tool>`.
 */
// ponytail: a server whose name holds `_` splits at the first one; fix it when a customer names one that way.
function toolName(raw: unknown): string {
    if (typeof raw !== 'string' || raw.length === 0) return 'unknown';
    const m = /^([^_]+)_(.+)$/.exec(raw);
    return m ? `mcp__${m[1]}__${m[2]}` : raw;
}

const isText = (event: Obj): boolean => event['type'] === 'text' && typeof part(event)['text'] === 'string';

/**
 * Tokens summed over every `step_finish`. Their `input` already excludes
 * `cache.read`, and reasoning is billed as output, so the columns mean what
 * they mean for Claude.
 */
export function parseOpenCodeCost(output: string): CostFields | null {
    let steps = 0;
    let inputTokens = 0;
    let out = 0;
    let read = 0;
    let write = 0;
    eachLine(output, (event) => {
        if (event['type'] !== 'step_finish') return;
        const t = obj(part(event)['tokens']);
        const cache = obj(t['cache']);
        steps += 1;
        inputTokens += num(t['input']);
        out += num(t['output']) + num(t['reasoning']);
        read += num(cache['read']);
        write += num(cache['write']);
    });
    if (steps === 0) return null;
    return {
        input_tokens: inputTokens,
        output_tokens: out,
        cache_creation_tokens: write,
        cache_read_tokens: read,
        total_cost_usd: null,
        credits: null,
    };
}

export function parseOpenCodeTrace(output: string, _startedAt: string | null): RunTraceSummary {
    const out = emptyTrace('opencode');
    out.errors = 0;
    const files = new Set<string>();
    let startAt: number | null = null;
    let firstAt: number | null = null;
    eachLine(output, (event) => {
        const type = event['type'];
        const at = num(event['timestamp']) || null;
        if (startAt === null && at !== null) startAt = at;
        // One step is one model call: the closest thing to Claude's assistant message.
        if (type === 'step_start') out.turns += 1;
        if ((type === 'text' || type === 'tool_use') && firstAt === null && at !== null) firstAt = at;
        if (type === 'error') (out.errors as number) += 1;
        if (type !== 'tool_use') return;
        const name = toolName(part(event)['tool']);
        if (state(event)['status'] === 'error') (out.errors as number) += 1;
        out.tool_calls += 1;
        out.tools[name] = (out.tools[name] ?? 0) + 1;
        if (out.tool_sequence.length < SEQUENCE_CAP) out.tool_sequence.push(name);
        else out.truncated = true;
        const file = input(event)['filePath'];
        if (FILE_WRITE_TOOLS.has(name) && typeof file === 'string' && !files.has(file)) {
            // ponytail: paths stay as the model wrote them (no event carries the cwd to relativise against).
            if (files.size < FILES_CAP) files.add(file);
            else out.truncated = true;
        }
    });
    out.files_touched = [...files].sort();
    if (startAt !== null && firstAt !== null) out.ttft_ms = Math.max(0, (firstAt as number) - (startAt as number));
    return out;
}

/** The assistant text after the last tool call, joined; null when there is none. */
export function extractOpenCodeFinalText(output: string): string | null {
    let parts: string[] = [];
    eachLine(output, (event) => {
        if (event['type'] === 'tool_use') parts = [];
        else if (isText(event)) parts.push(part(event)['text'] as string);
    });
    const text = parts.join('');
    return text.length > 0 ? text : null;
}

export function extractOpenCodeTranscript(output: string): RunTranscript {
    const commands: string[] = [];
    const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
    eachLine(output, (event) => {
        if (event['type'] !== 'tool_use') return;
        const args = input(event);
        if (calls.length < CALLS_CAP) calls.push({ name: toolName(part(event)['tool']), input: args });
        if (part(event)['tool'] === SHELL_TOOL && typeof args['command'] === 'string' && commands.length < CALLS_CAP) commands.push(args['command']);
    });
    const reply = extractOpenCodeFinalText(output);
    return { reply: reply === null ? null : reply.slice(0, REPLY_CAP), commands, tool_calls: calls };
}

/** The replies, tool names, commands, touched paths and error messages; tool output is left out. */
export function openCodeSearchText(output: string): string {
    const out: string[] = [];
    const push = (v: unknown) => {
        if (typeof v === 'string' && v.length > 0) out.push(v);
    };
    eachLine(
        output,
        (event) => {
            if (isText(event)) return push(part(event)['text']);
            if (event['type'] === 'error') return push(obj(obj(event['error'])['data'])['message']);
            if (event['type'] !== 'tool_use') return;
            const args = input(event);
            push(toolName(part(event)['tool']));
            push(args['command']);
            push(args['filePath']);
        },
        push,
    );
    return out.join('\n');
}
