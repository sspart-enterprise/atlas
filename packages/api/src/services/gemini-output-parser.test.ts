// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractGeminiFinalText, extractGeminiTranscript, geminiSearchText, parseGeminiCost, parseGeminiTrace } from './gemini-output-parser.js';
import { geminiPrices } from './gemini-model-pricing.js';
import { parseRunOutcome } from './run-outcome-parser.js';

// Synthetic stream in the documented 0.68.0 shape (ADR 0047), sanitised like the P11 capture will be:
// paths under /work/repo, zero session id. Replace with the real capture when pilot P11 runs.
const RUN = readFileSync(new URL('./__fixtures__/gemini-stream.jsonl', import.meta.url), 'utf8');
const lines = (...events: object[]) => events.map((e) => JSON.stringify(e)).join('\n');
const say = (content: string, timestamp?: string) => ({ type: 'message', role: 'assistant', content, delta: true, ...(timestamp ? { timestamp } : {}) });

describe('parseGeminiCost', () => {
    it('a) input = input − cached, cache_read = cached, output = output + thinking; priced at the init model row', () => {
        const cost = parseGeminiCost(
            lines({ type: 'init', model: 'gemini-2.5-pro' }, { type: 'result', status: 'success', stats: { input_tokens: 1000, cached: 400, output_tokens: 250, total_tokens: 1300 } }),
        );
        // thinking = 1300 − 1000 − 250 = 50, billed as output.
        expect(cost).toEqual({ input_tokens: 600, cache_read_tokens: 400, output_tokens: 300, cache_creation_tokens: null, total_cost_usd: expect.any(Number), credits: null });
        expect(cost?.total_cost_usd).toBeCloseTo(0.0038, 10);
    });

    it('prices each model when stats.models breaks usage down', () => {
        const cost = parseGeminiCost(
            lines(
                { type: 'init', model: 'gemini-2.5-pro' },
                {
                    type: 'result',
                    stats: {
                        input_tokens: 9,
                        models: {
                            'gemini-2.5-pro': { input_tokens: 1_000_000, cached: 0, output_tokens: 0, total_tokens: 1_000_000 },
                            'gemini-3.1-flash-lite': { input_tokens: 1_000_000, cached: 0, output_tokens: 1_000_000, total_tokens: 2_000_000 },
                        },
                    },
                },
            ),
        );
        expect(cost).toMatchObject({ input_tokens: 2_000_000, output_tokens: 1_000_000 });
        expect(cost?.total_cost_usd).toBeCloseTo(1.25 + 0.1 + 0.4, 10);
    });

    it('an unknown model costs the dearest row; missing or bad numbers count 0', () => {
        const cost = parseGeminiCost(lines({ type: 'init', model: 'mystery-model' }, { type: 'result', stats: { input_tokens: 1_000_000, output_tokens: 'x' } }));
        expect(cost?.total_cost_usd).toBeCloseTo(1.25, 10);
        expect(parseGeminiCost(lines({ type: 'init' }, { type: 'result' }))).toMatchObject({ input_tokens: 0, total_cost_usd: 0 });
    });

    it('c) a run cut short (no result, a truncated last line) has no cost', () => {
        const cut = RUN.split('\n').slice(0, 8).join('\n') + '\n{"type":"result","stat';
        expect(parseGeminiCost(cut)).toBeNull();
        expect(parseGeminiTrace(cut, null).tool_calls).toBe(2);
    });

    it('b) the captured run: cost, reply, shell command, hello.txt touched', () => {
        expect(parseGeminiCost(RUN)?.total_cost_usd).toBeCloseTo(0.0038, 10);
        const t = extractGeminiTranscript(RUN);
        expect(t.reply).toBe('Wrote hello.txt; done.');
        expect(t.commands).toEqual(['ls']);
        expect(t.tool_calls.map((c) => c.name)).toEqual(['write_file', 'run_shell_command']);
        const trace = parseGeminiTrace(RUN, null);
        expect(trace).toMatchObject({ source: 'gemini', tool_calls: 2, files_touched: ['/work/repo/hello.txt'], errors: 0, turns: 2, ttft_ms: 1500 });
    });
});

describe('extractGeminiTranscript caps', () => {
    it('keeps at most 500 calls and 500 shell commands', () => {
        const many = lines(...Array.from({ length: 510 }, (_, i) => ({ type: 'tool_use', tool_name: 'run_shell_command', parameters: { command: `echo ${i}` } })));
        const t = extractGeminiTranscript(many);
        expect(t.tool_calls).toHaveLength(500);
        expect(t.commands).toHaveLength(500);
        expect(t.commands?.at(-1)).toBe('echo 499');
    });
});

describe('parseGeminiTrace', () => {
    it('d) streamed deltas are one turn; f) failed tool_result, error severity error and result error count, a warning does not', () => {
        const t = parseGeminiTrace(
            lines(
                say('a'),
                say('b'),
                { type: 'tool_use', tool_name: 'read_file', parameters: {} },
                { type: 'tool_result', status: 'error' },
                { type: 'error', severity: 'warning' },
                { type: 'error', severity: 'error' },
                say('c'),
                { type: 'result', status: 'error' },
            ),
            null,
        );
        expect(t.turns).toBe(2);
        expect(t.errors).toBe(3);
        expect(t.ttft_ms).toBeNull();
    });

    it('i) maps mcp_atlas_getItem to mcp__atlas__getItem; a missing name is unknown; replace edits count as files', () => {
        const t = parseGeminiTrace(
            lines(
                { type: 'tool_use', tool_name: 'mcp_atlas_getItem', parameters: {} },
                { type: 'tool_use', parameters: {} },
                { type: 'tool_use', tool_name: 'replace', parameters: { file_path: 'b.ts' } },
                { type: 'tool_use', tool_name: 'replace', parameters: { file_path: 'b.ts' } },
                { type: 'tool_use', tool_name: 'write_file', parameters: { file_path: 'a.ts' } },
            ),
            null,
        );
        expect(t.tools).toEqual({ mcp__atlas__getItem: 1, unknown: 1, replace: 2, write_file: 1 });
        expect(t.files_touched).toEqual(['a.ts', 'b.ts']);
    });

    it('caps the tool sequence and files, marking truncated', () => {
        const many = Array.from({ length: 600 }, (_, i) => ({ type: 'tool_use', tool_name: 'write_file', parameters: { file_path: `f${i}` } }));
        const t = parseGeminiTrace(lines(...many), null);
        expect(t.truncated).toBe(true);
        expect(t.tool_sequence.length).toBeLessThan(600);
        expect(t.files_touched.length).toBeLessThan(600);
    });
});

describe('final text, outcome and search', () => {
    it('e) the final text feeds parseRunOutcome to done; g) no assistant message is null', () => {
        const out = lines(say('Working.'), { type: 'tool_use', tool_name: 'ls', parameters: {} }, say('All set.\n\n```atlas-outcome\noutcome: done\nsummary: |\n  Did it.\n```'));
        const text = extractGeminiFinalText(out);
        expect(text).toContain('All set.');
        expect(text).not.toContain('Working.');
        expect(parseRunOutcome(out, text)?.kind).toBe('done');
        const none = lines({ type: 'init' }, { type: 'tool_use', tool_name: 'ls' }, { type: 'result' });
        expect(extractGeminiFinalText(none)).toBeNull();
        expect(extractGeminiTranscript(none).reply).toBeNull();
        expect(parseRunOutcome(none, extractGeminiFinalText(none))).toBeNull();
    });

    it('i) search text has the prompt, reply, tool names, command and file_path, never tool output; plain lines too', () => {
        const text = geminiSearchText(RUN + '\n[stderr] a warning line');
        for (const s of ['Write hello.txt, list the files', 'I will write the file.', 'Wrote hello.txt; done.', 'write_file', 'run_shell_command', 'ls', '/work/repo/hello.txt', '[stderr] a warning line']) {
            expect(text).toContain(s);
        }
        expect(text).not.toContain('README.md\nhello.txt');
    });

    it('i2) search text joins streamed reply deltas and skips one with no text', () => {
        const text = geminiSearchText(lines({ type: 'message', role: 'assistant', content: 'Hel' }, { type: 'message', role: 'assistant', content: { odd: true } }, { type: 'message', role: 'assistant', content: 'lo' }, { type: 'result', status: 'success' }));
        expect(text).toBe('Hello');
    });
});

describe('geminiPrices', () => {
    it('exact rows, family rows for flash and flash-lite names, the dearest (pro) for anything else', () => {
        expect(geminiPrices('gemini-2.5-pro')).toEqual({ input: 1.25, output: 10, cache_read: 0.125 });
        expect(geminiPrices('gemini-3.5-flash')).toEqual({ input: 0.5, output: 3, cache_read: 0.05 });
        expect(geminiPrices('gemini-3.1-flash-lite')).toEqual({ input: 0.1, output: 0.4, cache_read: 0.025 });
        expect(geminiPrices('gemini-3-flash-preview')).toBe(geminiPrices('gemini-3.5-flash'));
        expect(geminiPrices('gemini-3.8-flash')).toBe(geminiPrices('gemini-3.5-flash'));
        expect(geminiPrices('gemini-3.5-flash-lite')).toBe(geminiPrices('gemini-3.1-flash-lite'));
        expect(geminiPrices('gemini-3-pro-preview')).toBe(geminiPrices('gemini-2.5-pro'));
        expect(geminiPrices('auto-gemini-3')).toBe(geminiPrices('gemini-2.5-pro'));
    });
});
