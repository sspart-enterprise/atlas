// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, it, expect } from 'vitest';
import {
    AGENT_CLIS,
    CLI_DIALECT,
    CLI_LABEL,
    CLI_SHORT_LABEL,
    DEFAULT_MODEL_BY_CLI,
    isClaudeDialect,
    asAgentCli,
} from './index.js';
import { AgentCliSchema } from '../schemas/index.js';

describe('CLI registry', () => {
    it('lists exactly the CLIs the Zod enum accepts', () => {
        expect([...AGENT_CLIS]).toEqual([...AgentCliSchema.options]);
    });

    // Every one of these is `Record<AgentCli, …>`, so tsc already enforces
    // completeness. These assertions catch the other half: a key present but
    // empty, which compiles fine and renders as a blank label / broken spawn.
    it.each([
        ['CLI_DIALECT', CLI_DIALECT],
        ['CLI_LABEL', CLI_LABEL],
        ['CLI_SHORT_LABEL', CLI_SHORT_LABEL],
        ['DEFAULT_MODEL_BY_CLI', DEFAULT_MODEL_BY_CLI],
    ])('%s has a non-empty entry for every CLI', (_name, map) => {
        for (const cli of AGENT_CLIS) {
            expect(map[cli]).toBeTruthy();
        }
    });

    it('maps ollama onto the claude dialect — it runs the same binary', () => {
        expect(CLI_DIALECT.ollama).toBe('claude');
        expect(CLI_DIALECT.claude).toBe('claude');
        expect(CLI_DIALECT.copilot).toBe('copilot');
        expect(isClaudeDialect('ollama')).toBe(true);
        expect(isClaudeDialect('copilot')).toBe(false);
    });

    it('codex is its own dialect with a label and a default model', () => {
        // W10 appended gemini, then opencode (ADR 0048).
        expect(AGENT_CLIS).toEqual(['claude', 'copilot', 'ollama', 'codex', 'gemini', 'opencode']);
        expect(CLI_DIALECT.codex).toBe('codex');
        expect(CLI_LABEL.codex).toBe('OpenAI Codex');
        expect(CLI_SHORT_LABEL.codex).toBe('Codex');
        expect(DEFAULT_MODEL_BY_CLI.codex).toBe('gpt-5.3-codex');
        expect(asAgentCli('codex')).toBe('codex');
    });
});

describe('gemini (W10 Task 8)', () => {
    it('is its own dialect, with labels and a default model', () => {
        expect(AGENT_CLIS).toContain('gemini');
        expect(CLI_DIALECT.gemini).toBe('gemini');
        expect(CLI_LABEL.gemini).toBe('Gemini CLI');
        expect(CLI_SHORT_LABEL.gemini).toBe('Gemini');
        expect(DEFAULT_MODEL_BY_CLI.gemini).toBe('gemini-2.5-pro');
    });
});

describe('opencode (W10 Task 14a)', () => {
    it('is the last CLI, its own dialect, with labels and a provider-qualified default model', () => {
        expect(AGENT_CLIS.at(-1)).toBe('opencode');
        expect(CLI_DIALECT.opencode).toBe('opencode');
        expect(CLI_LABEL.opencode).toBe('OpenCode');
        expect(CLI_SHORT_LABEL.opencode).toBe('OpenCode');
        expect(DEFAULT_MODEL_BY_CLI.opencode).toBe('ollama/qwen2.5:7b');
        expect(asAgentCli('opencode')).toBe('opencode');
    });
});

describe('asAgentCli', () => {
    it('passes through every known CLI', () => {
        for (const cli of AGENT_CLIS) {
            expect(asAgentCli(cli)).toBe(cli);
        }
    });

    it('does NOT collapse ollama to claude — the old ternary narrowing did', () => {
        expect(asAgentCli('ollama')).toBe('ollama');
    });

    it('falls back to claude for unknown, empty, and non-string input', () => {
        // gemini became a real CLI in W10 (64404f24); pick a value that is still unknown.
        expect(asAgentCli('cursor')).toBe('claude');
        expect(asAgentCli('')).toBe('claude');
        expect(asAgentCli(undefined)).toBe('claude');
        expect(asAgentCli(null)).toBe('claude');
        expect(asAgentCli(7)).toBe('claude');
    });

    it('honours an explicit fallback', () => {
        expect(asAgentCli('nope', 'copilot')).toBe('copilot');
    });
});
