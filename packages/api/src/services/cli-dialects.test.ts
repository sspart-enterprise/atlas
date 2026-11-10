import { describe, it, expect } from 'vitest';
import { AGENT_CLIS, CLI_DIALECT } from '@atlas/shared';
import { API_DIALECTS, parseCostFromOutput, parseRunTrace } from './cli-dialects.js';

describe('API_DIALECTS', () => {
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
});
