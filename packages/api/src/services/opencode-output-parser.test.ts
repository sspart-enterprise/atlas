// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractOpenCodeFinalText, extractOpenCodeTranscript, openCodeSearchText, parseOpenCodeCost, parseOpenCodeTrace } from './opencode-output-parser.js';
import { API_DIALECTS, parseCostFromOutput, parseRunTrace } from './cli-dialects.js';
import { parseRunOutcome } from './run-outcome-parser.js';

// The ADR 0048 spike's real `opencode run --format json` stream (opencode-ai 1.19.5,
// ollama/qwen2.5:7b), paths sanitised to /work/repo.
const RUN = readFileSync(new URL('./__fixtures__/opencode-run.jsonl', import.meta.url), 'utf8');
const lines = (...events: object[]) => events.map((e) => JSON.stringify(e)).join('\n');
const text = (t: string, timestamp?: number) => ({ type: 'text', ...(timestamp ? { timestamp } : {}), part: { type: 'text', text: t } });
const tool = (name: string, status: string, input: object = {}, timestamp?: number) => ({
    type: 'tool_use',
    ...(timestamp ? { timestamp } : {}),
    part: { type: 'tool', tool: name, state: { status, input } },
});
const finish = (tokens: object) => ({ type: 'step_finish', part: { reason: 'stop', tokens, cost: 0.5 } });

describe('parseOpenCodeCost', () => {
    it('a) the captured run: tokens summed over both steps; cost stays null (Decision 25)', () => {
        expect(parseOpenCodeCost(RUN)).toEqual({
            input_tokens: 4092,
            output_tokens: 241,
            cache_creation_tokens: 0,
            cache_read_tokens: 8,
            total_cost_usd: null,
            credits: null,
        });
    });

    it('b) reasoning is billed as output; cache write is cache creation; the CLI cost is ignored', () => {
        const cost = parseOpenCodeCost(lines(finish({ input: 10, output: 5, reasoning: 3, cache: { read: 7, write: 2 } }), finish({ input: 1 })));
        expect(cost).toEqual({ input_tokens: 11, output_tokens: 8, cache_creation_tokens: 2, cache_read_tokens: 7, total_cost_usd: null, credits: null });
    });

    it('c) a run with no step_finish (could not start, cut short) has no cost', () => {
        expect(parseOpenCodeCost(lines({ type: 'error', error: { name: 'APIError', data: { message: 'model not found' } } }))).toBeNull();
        expect(parseOpenCodeCost(RUN.split('\n').slice(0, 4).join('\n') + '\n{"type":"step_fin')).toBeNull();
    });

    it('is reached through API_DIALECTS and parseCostFromOutput', () => {
        expect(parseCostFromOutput(RUN, 'opencode')?.input_tokens).toBe(4092);
        expect(API_DIALECTS.opencode.sessionTranscriptPath({ cliSessionId: 'u', worktreePath: '/w' })).toEqual({
            path: null,
            skipReason: 'opencode keeps sessions in a database, not a file',
        });
        expect(API_DIALECTS.opencode.parseSessionUsage('x', 'm')).toBeNull();
        expect(API_DIALECTS.opencode.stagesHomeAgentFile).toBe(false);
    });
});

describe('parseOpenCodeTrace', () => {
    it('d) the captured run: two steps, three tool calls, the MCP tool renamed, hello.txt touched', () => {
        const t = parseOpenCodeTrace(RUN, null);
        expect(t).toMatchObject({
            source: 'opencode',
            turns: 2,
            tool_calls: 3,
            tools: { mcp__atlas__getItem: 1, write: 1, bash: 1 },
            tool_sequence: ['mcp__atlas__getItem', 'write', 'bash'],
            files_touched: ['/work/repo/hello.txt'],
            errors: 0,
            thinking_blocks: null,
            subagent_turns: null,
            truncated: false,
        });
        // step_start 1794542039135 → first tool_use 1794542039140.
        expect(t.ttft_ms).toBe(5);
        expect(parseRunTrace(RUN, 'opencode')?.source).toBe('opencode');
    });

    it('e) a failed tool call and an error event count as errors; edit counts as a file; a missing name is unknown', () => {
        const t = parseOpenCodeTrace(
            lines(
                { type: 'step_start', timestamp: 100 },
                tool('write', 'error', { filePath: '/hello.txt' }, 130),
                tool('edit', 'completed', { filePath: 'b.ts' }),
                { type: 'tool_use', part: { state: { status: 'completed' } } },
                { type: 'error', error: { name: 'UnknownError', data: { message: 'Unexpected server error.' } } },
            ),
            null,
        );
        expect(t.errors).toBe(2);
        expect(t.files_touched).toEqual(['/hello.txt', 'b.ts']);
        expect(t.tools).toEqual({ write: 1, edit: 1, unknown: 1 });
        expect(t.ttft_ms).toBe(30);
        expect(parseOpenCodeTrace(lines(tool('bash', 'completed')), null).ttft_ms).toBeNull();
    });

    it('caps the tool sequence and files, marking truncated', () => {
        const many = Array.from({ length: 600 }, (_, i) => tool('write', 'completed', { filePath: `f${i}` }));
        const t = parseOpenCodeTrace(lines(...many), null);
        expect(t.truncated).toBe(true);
        expect(t.tool_sequence.length).toBeLessThan(600);
        expect(t.files_touched?.length).toBeLessThan(600);
    });
});

describe('final text, transcript, outcome and search', () => {
    it('f) the final text is the text after the last tool call and feeds parseRunOutcome; none is null', () => {
        const out = lines(text('Working.'), tool('bash', 'completed', { command: 'ls' }), text('All set.\n\n```atlas-outcome\noutcome: done\nsummary: |\n  Did it.\n```'));
        const reply = extractOpenCodeFinalText(out);
        expect(reply).toContain('All set.');
        expect(reply).not.toContain('Working.');
        expect(parseRunOutcome(out, API_DIALECTS.opencode.finalText(out))?.kind).toBe('done');
        const none = lines({ type: 'step_start' }, tool('bash', 'completed'), finish({}));
        expect(extractOpenCodeFinalText(none)).toBeNull();
        expect(extractOpenCodeTranscript(none).reply).toBeNull();
    });

    it('g) the transcript lists every call with its input and the bash commands', () => {
        const t = extractOpenCodeTranscript(RUN);
        expect(t.commands).toEqual(['ls']);
        expect(t.tool_calls?.map((c) => c.name)).toEqual(['mcp__atlas__getItem', 'write', 'bash']);
        expect(t.tool_calls?.[1]?.input).toEqual({ content: 'hi', filePath: '/work/repo/hello.txt' });
        expect(t.reply).toContain('It seems like the tool responded');
    });

    it('g2) the transcript keeps at most 500 calls and 500 bash commands', () => {
        const t = extractOpenCodeTranscript(lines(...Array.from({ length: 510 }, (_, i) => tool('bash', 'completed', { command: `echo ${i}` }))));
        expect(t.tool_calls).toHaveLength(500);
        expect(t.commands).toHaveLength(500);
        expect(t.commands?.at(-1)).toBe('echo 499');
    });

    it('h) search text has replies, tool names, commands, paths and error messages, never tool output; plain lines too', () => {
        const s = openCodeSearchText(RUN + '\n' + lines({ type: 'error', error: { data: { message: "model 'ghost:1b' not found" } } }) + '\n[stderr] a warning line');
        for (const want of ['mcp__atlas__getItem', 'write', 'bash', 'ls', '/work/repo/hello.txt', "model 'ghost:1b' not found", '[stderr] a warning line', 'It seems like']) {
            expect(s).toContain(want);
        }
        expect(s).not.toContain('Wrote file successfully.');
        expect(s).not.toContain('item ok');
    });
});
