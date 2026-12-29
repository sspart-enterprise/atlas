// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Reads `gemini -p … --output-format stream-json` output: one event per line,
// `init`, `message`, `tool_use`, `tool_result`, `error` and a final `result`.
// Field names, tool names and the MCP naming rule are read from
// @google/gemini-cli 0.68.0's source (its StreamJsonFormatter and
// nonInteractiveCli); ADR 0047 lists them.
// ponytail: not yet checked against a live run; pilot P11 captures one and
// becomes this parser's fixture.
//
// Gemini reports tokens, never dollars, so the cost is tokens × the list
// price in `gemini-model-pricing.ts` (ADR 0047). A run cut short before its
// `result` line has no tokens and stays null (invariant X7).

import type { CostFields } from './claude-cost-parser.js';
import { geminiPrices } from './gemini-model-pricing.js';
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

const SHELL_TOOL = 'run_shell_command';
// Both take `file_path`: `write_file` creates or overwrites, `replace` edits in place.
const FILE_WRITE_TOOLS = new Set(['write_file', 'replace']);

/** Gemini names an MCP tool `mcp_<server>_<tool>` (a server name holds no `_`); Atlas counts it as Claude's `mcp__<server>__<tool>`. */
function toolName(raw: unknown): string {
    if (typeof raw !== 'string' || raw.length === 0) return 'unknown';
    const m = /^mcp_([^_]+)_(.+)$/.exec(raw);
    return m ? `mcp__${m[1]}__${m[2]}` : raw;
}

const isAssistant = (event: Obj): boolean => event['type'] === 'message' && event['role'] === 'assistant';

/**
 * Tokens from the last `result.stats`, priced per model when the stats break
 * usage down (the router can switch models mid-run), else at `init.model`.
 * `input_tokens` there includes the cached part; it is split out so the
 * columns mean what they mean for Claude.
 */
export function parseGeminiCost(output: string): CostFields | null {
    let model = '';
    let stats: Obj | null = null;
    eachLine(output, (event) => {
        if (event['type'] === 'init' && typeof event['model'] === 'string') model = event['model'];
        if (event['type'] === 'result') stats = obj(event['stats']);
    });
    if (stats === null) return null;
    const result: Obj = stats;
    const perModel = Object.entries(obj(result['models']));
    const rows: Array<[string, Obj]> = perModel.length > 0 ? perModel.map(([m, s]) => [m, obj(s)]) : [[model, result]];
    let input = 0;
    let cached = 0;
    let out = 0;
    let usd = 0;
    for (const [name, s] of rows) {
        const prompt = num(s['input_tokens']);
        const c = num(s['cached']);
        // `output_tokens` is the candidates only; thinking is billed as output
        // and shows up only in `total_tokens`.
        // ponytail: the remainder could also hold tool-use prompt tokens (input-priced); P11 checks the split.
        const o = num(s['output_tokens']) + Math.max(0, num(s['total_tokens']) - prompt - num(s['output_tokens']));
        const p = geminiPrices(name);
        input += Math.max(0, prompt - c);
        cached += c;
        out += o;
        usd += (Math.max(0, prompt - c) * p.input + c * p.cache_read + o * p.output) / 1_000_000;
    }
    return {
        input_tokens: input,
        cache_read_tokens: cached,
        output_tokens: out,
        cache_creation_tokens: null,
        total_cost_usd: usd,
        credits: null,
    };
}

export function parseGeminiTrace(output: string, _startedAt: string | null): RunTraceSummary {
    const out = emptyTrace('gemini');
    out.errors = 0;
    const files = new Set<string>();
    let inTurn = false;
    let initAt: number | null = null;
    let firstAt: number | null = null;
    eachLine(output, (event) => {
        const type = event['type'];
        const at = typeof event['timestamp'] === 'string' ? Date.parse(event['timestamp']) : Number.NaN;
        if (type === 'init' && Number.isFinite(at)) initAt = at;
        if (isAssistant(event)) {
            // Streamed deltas of one reply arrive as many events; a run of them is one turn.
            if (!inTurn) out.turns += 1;
            inTurn = true;
            if (firstAt === null && Number.isFinite(at)) firstAt = at;
            return;
        }
        inTurn = false;
        if (
            (type === 'tool_result' && event['status'] === 'error') ||
            (type === 'error' && event['severity'] === 'error') ||
            (type === 'result' && event['status'] === 'error')
        ) {
            (out.errors as number) += 1;
        }
        if (type !== 'tool_use') return;
        const name = toolName(event['tool_name']);
        out.tool_calls += 1;
        out.tools[name] = (out.tools[name] ?? 0) + 1;
        if (out.tool_sequence.length < SEQUENCE_CAP) out.tool_sequence.push(name);
        else out.truncated = true;
        const path = obj(event['parameters'])['file_path'];
        if (FILE_WRITE_TOOLS.has(name) && typeof path === 'string' && !files.has(path)) {
            // ponytail: paths stay as the model wrote them (`init` carries no cwd to relativise against).
            if (files.size < FILES_CAP) files.add(path);
            else out.truncated = true;
        }
    });
    out.files_touched = [...files].sort();
    if (initAt !== null && firstAt !== null) out.ttft_ms = Math.max(0, (firstAt as number) - (initAt as number));
    return out;
}

/** The assistant text after the last tool event, joined; null when there is none. */
export function extractGeminiFinalText(output: string): string | null {
    let parts: string[] = [];
    eachLine(output, (event) => {
        if (event['type'] === 'tool_use' || event['type'] === 'tool_result') parts = [];
        else if (isAssistant(event) && typeof event['content'] === 'string') parts.push(event['content']);
    });
    const text = parts.join('');
    return text.length > 0 ? text : null;
}

export function extractGeminiTranscript(output: string): RunTranscript {
    const commands: string[] = [];
    const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
    eachLine(output, (event) => {
        if (event['type'] !== 'tool_use') return;
        const params = obj(event['parameters']);
        if (calls.length < CALLS_CAP) calls.push({ name: toolName(event['tool_name']), input: params });
        if (event['tool_name'] === SHELL_TOOL && typeof params['command'] === 'string' && commands.length < CALLS_CAP) commands.push(params['command']);
    });
    const reply = extractGeminiFinalText(output);
    return { reply: reply === null ? null : reply.slice(0, REPLY_CAP), commands, tool_calls: calls };
}

/** The prompt, the replies, tool names, commands and touched paths; tool output is left out. */
export function geminiSearchText(output: string): string {
    const out: string[] = [];
    const push = (v: unknown) => {
        if (typeof v === 'string' && v.length > 0) out.push(v);
    };
    let reply: string[] = [];
    const flush = () => {
        push(reply.join(''));
        reply = [];
    };
    eachLine(
        output,
        (event) => {
            if (isAssistant(event)) {
                if (typeof event['content'] === 'string') reply.push(event['content']);
                return;
            }
            flush();
            if (event['type'] === 'message') push(event['content']);
            if (event['type'] !== 'tool_use') return;
            const params = obj(event['parameters']);
            push(toolName(event['tool_name']));
            push(params['command']);
            push(params['file_path']);
        },
        push,
    );
    flush();
    return out.join('\n');
}
