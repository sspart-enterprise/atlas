// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    extractCodexFinalText,
    extractCodexTranscript,
    parseCodexCost,
    parseCodexRolloutUsage,
    codexSearchText,
    parseCodexTrace,
} from './codex-output-parser.js';
import { parseRunOutcome } from './run-outcome-parser.js';
import { FILES_CAP, SEQUENCE_CAP } from './run-trace-parser.js';

// Both fixtures are hand-written from codex 0.167.1's field names and its
// published examples (Task 1 report, F1 and F5): unverified against a live run.
const FIX = readFileSync(new URL('./__fixtures__/codex-exec.jsonl', import.meta.url), 'utf8');
const ROLLOUT_FIX = readFileSync(new URL('./__fixtures__/codex-rollout.jsonl', import.meta.url), 'utf8');

const S = (...events: object[]): string => events.map((e) => JSON.stringify(e)).join('\n');

describe('codex-output-parser', () => {
    it('a) cost: tokens summed over turns, cached part moved out of input, no dollars', () => {
        const out = S(
            { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 7, reasoning_output_tokens: 0 } },
            { type: 'turn.completed', usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 3, reasoning_output_tokens: 1 } },
        );
        expect(parseCodexCost(out)).toEqual({ input_tokens: 70, cache_read_tokens: 80, output_tokens: 10, cache_creation_tokens: null, total_cost_usd: null, credits: null });
    });
    it('a2) optional counters default to 0 and an unknown counter is ignored', () => {
        const out = S({ type: 'turn.completed', usage: { input_tokens: 9, output_tokens: 2, cache_write_input_tokens: 4 } }, { type: 'turn.completed' });
        expect(parseCodexCost(out)).toMatchObject({ input_tokens: 9, cache_read_tokens: 0, output_tokens: 2, cache_creation_tokens: null });
    });
    it('b) the documented usage example', () => {
        expect(parseCodexCost(S({ type: 'turn.completed', usage: { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: 122, reasoning_output_tokens: 0 } })))
            .toMatchObject({ input_tokens: 315, cache_read_tokens: 24448, output_tokens: 122 });
    });
    it('c) the fixture run parses: a cost, a reply, at least one command and one file', () => {
        expect(parseCodexCost(FIX)?.output_tokens).toBeGreaterThan(0);
        const t = parseCodexTrace(FIX, null);
        expect(t).toMatchObject({ source: 'codex', subagent_turns: null, ttft_ms: null, turns: 1, thinking_blocks: 1, errors: 0, tool_calls: 3 });
        expect(t.tools['command_execution']).toBeGreaterThan(0);
        expect(t.tool_sequence).toEqual(['command_execution', 'file_change', 'mcp__atlas__get_item']);
        // Codex reports the path as written; the stream carries no cwd to relativise against.
        expect(t.files_touched?.some((f) => f.endsWith('hello.txt'))).toBe(true);
        const tr = extractCodexTranscript(FIX);
        expect(tr.commands?.some((c) => c.includes('ls'))).toBe(true);
        expect(tr.reply).toBe('done');
        expect(tr.tool_calls).toContainEqual({ name: 'mcp__atlas__get_item', input: { id: 'x' } });
    });
    it('d0) the transcript keeps at most 500 calls and 500 commands', () => {
        const many = S(...Array.from({ length: 510 }, (_, i) => ({ type: 'item.completed', item: { id: `i${i}`, type: 'command_execution', command: `echo ${i}`, exit_code: 0, status: 'completed' } })));
        const tr = extractCodexTranscript(many);
        expect(tr.tool_calls).toHaveLength(500);
        expect(tr.commands).toHaveLength(500);
        expect(tr.commands?.at(-1)).toBe('echo 499');
    });
    it('d) a run cut short has no cost but keeps its trace', () => {
        const out = S({ type: 'thread.started', thread_id: 't' }, { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls', exit_code: 0, status: 'completed' } }) + '\n{"type":"item.comp';
        expect(parseCodexCost(out)).toBeNull();
        expect(parseCodexTrace(out, null).tool_calls).toBe(1);
    });
    it('e) MCP calls are named the way Claude names them; failures count as errors', () => {
        const out = S(
            { type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call', server: 'atlas', tool: 'getItem', status: 'failed' } },
            { type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: 'false', exit_code: 1, status: 'failed' } },
            { type: 'error', message: 'stream error' },
        );
        const t = parseCodexTrace(out, null);
        expect(t.tool_sequence).toEqual(['mcp__atlas__getItem', 'command_execution']);
        expect(t.errors).toBe(3);
    });
    it('e2) a failed or declined item with no exit code counts as an error; an MCP call with no names is mcp__unknown', () => {
        const out = S(
            { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'rm -rf /', exit_code: null, status: 'declined' } },
            { type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: 'x', exit_code: null, status: 'failed' } },
            { type: 'item.completed', item: { id: 'i3', type: 'collab_tool_call', status: 'failed' } },
            { type: 'item.completed', item: { id: 'i4', type: 'command_execution', command: 'ls', exit_code: 0, status: 'completed' } },
            { type: 'item.completed', item: { id: 'i5', type: 'mcp_tool_call', status: 'completed' } },
        );
        const t = parseCodexTrace(out, null);
        expect(t.errors).toBe(3);
        expect(t.tool_sequence).toEqual(['command_execution', 'command_execution', 'collab_tool_call', 'command_execution', 'mcp__unknown']);
        expect(extractCodexTranscript(out).tool_calls.at(-1)?.name).toBe('mcp__unknown');
    });
    it('e3) turn.failed counts as an error only when no error event came before it in that turn', () => {
        // The fake CLI's `auth` mode prints exactly this.
        const authOnly = S({ type: 'turn.failed', error: { message: 'not logged in' } });
        expect(parseCodexTrace(authOnly, null).errors).toBe(1);
        const repeated = S(
            { type: 'turn.started' },
            { type: 'error', message: 'stream error' },
            { type: 'turn.failed', error: { message: 'stream error' } },
            { type: 'turn.started' },
            { type: 'turn.failed', error: { message: 'again' } },
        );
        expect(parseCodexTrace(repeated, null).errors).toBe(2);
    });
    it('f) the outcome block survives JSON escaping', () => {
        const text = 'Done. Path "C:\\\\x".\n\n```atlas-outcome\noutcome: done\nsummary: Said "hi" \\ ok.\n```';
        const out = S({ type: 'item.completed', item: { id: 'i9', type: 'agent_message', text } }, { type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 } });
        expect(extractCodexFinalText(out)).toBe(text);
        // The raw stream has no real newlines.
        expect(parseRunOutcome(out)).toBeNull();
        expect(parseRunOutcome(out, extractCodexFinalText(out))).toMatchObject({ kind: 'done', summary: 'Said "hi" \\ ok.' });
    });
    it('g) the last agent message wins, and stderr lines are ignored', () => {
        const out = S({ type: 'item.completed', item: { id: 'a', type: 'agent_message', text: 'first' } }) + '\n[stderr] warning\n' + S({ type: 'item.completed', item: { id: 'b', type: 'agent_message', text: 'second' } });
        expect(extractCodexFinalText(out)).toBe('second');
    });
    it('h) no agent message at all: no final text, so the outcome is null', () => {
        const out = S({ type: 'turn.failed', error: { message: 'not logged in' } });
        expect(extractCodexFinalText(out)).toBeNull();
        expect(parseRunOutcome(out, extractCodexFinalText(out))).toBeNull();
    });
    it('i) rollout usage: the last token_count that has numbers, or null', () => {
        expect(parseCodexRolloutUsage(ROLLOUT_FIX)).toEqual({ input_tokens: 315, cache_read_tokens: 24448, output_tokens: 122, cache_creation_tokens: null, total_cost_usd: null, credits: null });
        expect(parseCodexRolloutUsage('{"type":"session_meta","payload":{}}')).toBeNull();
    });
    it('j) rollout search text: user and assistant messages and tool calls; no system prompt, tool output or duplicate events', () => {
        // Rollout shape unverified against a live run (Wave 4b R3): response_item payloads follow codex's published layout.
        const out = S(
            { type: 'session_meta', payload: { id: '0', cwd: '/work/repo', instructions: 'METAINSTR' } },
            { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'DEVPROMPT' }] } },
            { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'why is the build red' }] } },
            { type: 'event_msg', payload: { type: 'user_message', message: 'why is the build red' } },
            { type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'REASONING' }] } },
            { type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'pnpm test'] }), call_id: 'c1' } },
            { type: 'response_item', payload: { type: 'function_call', name: 'apply_patch', arguments: '{not json', call_id: 'c2' } },
            { type: 'response_item', payload: { type: 'local_shell_call', action: { type: 'exec', command: ['git', 'status'] }, call_id: 'c3' } },
            { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'TOOLOUTPUT' } },
            { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The lint step fails' }] } },
            { type: 'turn_context', payload: { cwd: '/work/repo', model: 'MODELCTX' } },
        );
        const text = codexSearchText(out);
        for (const s of ['why is the build red', 'shell', 'bash -lc pnpm test', 'apply_patch', 'local_shell_call', 'git status', 'The lint step fails']) expect(text).toContain(s);
        for (const s of ['METAINSTR', 'DEVPROMPT', 'REASONING', 'TOOLOUTPUT', 'MODELCTX']) expect(text).not.toContain(s);
        expect(text.split('why is the build red')).toHaveLength(2);
    });
    it('k) a trace counts each path once, skips a path that is not text, and marks truncated past the caps', () => {
        const change = (path: unknown) => ({ path, kind: 'update' });
        const many = Array.from({ length: FILES_CAP + 1 }, (_, n) => change(`f${n}.ts`));
        const out = S(
            { type: 'item.completed', item: { id: 'c1', type: 'file_change', status: 'completed', changes: [change('a.ts'), change('a.ts'), change(7)] } },
        );
        expect(parseCodexTrace(out, null)).toMatchObject({ files_touched: ['a.ts'], truncated: false });
        const big = S({ type: 'item.completed', item: { id: 'c2', type: 'file_change', status: 'completed', changes: many } });
        expect(parseCodexTrace(big, null)).toMatchObject({ truncated: true });
        expect(parseCodexTrace(big, null).files_touched).toHaveLength(FILES_CAP);
        const calls = S(
            ...Array.from({ length: SEQUENCE_CAP + 1 }, (_, n) => ({ type: 'item.completed', item: { id: `w${n}`, type: 'web_search', query: 'q' } })),
        );
        const t = parseCodexTrace(calls, null);
        expect(t).toMatchObject({ tool_calls: SEQUENCE_CAP + 1, truncated: true });
        expect(t.tool_sequence).toHaveLength(SEQUENCE_CAP);
    });
    it('l) the transcript records a web search query; a collab call has no input', () => {
        const out = S(
            { type: 'item.completed', item: { id: 'w', type: 'web_search', query: 'vitest coverage' } },
            { type: 'item.completed', item: { id: 'c', type: 'collab_tool_call', status: 'completed' } },
        );
        expect(extractCodexTranscript(out).tool_calls).toEqual([
            { name: 'web_search', input: { query: 'vitest coverage' } },
            { name: 'collab_tool_call', input: {} },
        ]);
    });
    it('m) rollout search text skips a message with no content array and a call whose arguments are not a string', () => {
        const out = S(
            { type: 'response_item', payload: { type: 'message', role: 'user', content: 'plain' } },
            { type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: { command: ['SECRETARG'] } } },
        );
        expect(codexSearchText(out)).toBe('shell');
    });
    it('n) rollout search text keeps the text blocks of a message and skips the others', () => {
        const out = S({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Renamed it' }, { type: 'input_image', image_url: 'data:SECRETIMG' }] } });
        expect(codexSearchText(out)).toBe('Renamed it');
    });
});
