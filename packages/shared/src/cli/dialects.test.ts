// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, it, expect } from 'vitest';
import { AGENT_CLIS, CLI_DIALECT } from './index.js';
import { CLI_DIALECTS, atlasMcpConfigJson, cliBinaryFor, type ICliAgentRunInput } from './dialects.js';

const base: ICliAgentRunInput = {
    cli: 'claude',
    model: 'm',
    effort: 'high',
    slug: 'coder',
    runId: 'r1',
    cwd: '/w',
    itemAttached: true,
    mcp: { url: 'http://x/mcp', configJson: '{"j":1}', configFile: '/s/mcp.json' },
    userMcpServers: [],
};

describe('CLI_DIALECTS', () => {
    it('a) claude item run, MCP from a file', () => {
        expect(CLI_DIALECTS.claude.agentRun(base)).toEqual({
            args: ['--print', '--verbose', '--setting-sources', 'project,local', '--strict-mcp-config', '--mcp-config', '/s/mcp.json',
                '--model', 'm', '--effort', 'high', '--output-format', 'stream-json',
                '--allowedTools', 'mcp__atlas,mcp__playwright,Bash,Read,Write,Edit,Glob,Grep', '--disallowedTools', 'Task,WebFetch,WebSearch'],
            stdin: '/atlas-coder',
        });
    });

    it('b) claude run with no item: owner settings kept, Atlassian allowed, MCP inline', () => {
        const { args } = CLI_DIALECTS.claude.agentRun({ ...base, itemAttached: false, mcp: { ...base.mcp, configFile: null } });
        expect(args.slice(0, 4)).toEqual(['--print', '--verbose', '--mcp-config', '{"j":1}']);
        expect(args).not.toContain('--strict-mcp-config');
        expect(args[args.indexOf('--allowedTools') + 1]).toContain('mcp__claude_ai_Atlassian');
    });

    it('c) ollama passes no --effort', () => {
        expect(CLI_DIALECTS.claude.agentRun({ ...base, cli: 'ollama' }).args).not.toContain('--effort');
    });

    it('d) copilot item run denies the built-in server and each user server once', () => {
        expect(CLI_DIALECTS.copilot.agentRun({ ...base, cli: 'copilot', userMcpServers: ['jira', 'github-mcp-server'] })).toEqual({
            args: ['-p', 'Execute the atlas-coder agent — read .atlas/constitution.md, .atlas/current-task.md, .atlas/outcome.md, and the relevant template, then complete the work. Your final summary (task_complete) must be the `atlas-outcome` block that .atlas/outcome.md describes.',
                '--agent', 'atlas-r1', '--model', 'm', '--effort', 'high', '--allow-all-tools', '--additional-mcp-config', '@/s/mcp.json',
                '--deny-tool', 'github-mcp-server', '--deny-tool', 'jira',
                '--autopilot', '--max-autopilot-continues', '30', '--add-dir', '/w', '--no-color'],
            stdin: null,
        });
    });

    it('copilot `auto` passes no --effort, which it rejects', () => {
        expect(CLI_DIALECTS.copilot.agentRun({ ...base, cli: 'copilot', model: 'auto', userMcpServers: [] }).args).not.toContain('--effort');
    });

    it('e) copilot run with no item denies nothing and passes inline JSON bare', () => {
        const { args } = CLI_DIALECTS.copilot.agentRun({ ...base, cli: 'copilot', itemAttached: false, userMcpServers: ['jira'], mcp: { ...base.mcp, configFile: null } });
        expect(args).not.toContain('--deny-tool');
        expect(args[args.indexOf('--additional-mcp-config') + 1]).toBe('{"j":1}');
    });

    it('f) claude terminal: start with MCP, resume without', () => {
        expect(CLI_DIALECTS.claude.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp: { url: 'http://x/mcp', configFile: '/s/c.json' } })).toEqual(
            ['--session-id', 'u', '--mcp-config', '/s/c.json', '--model', 'm',
                '--allowedTools', 'mcp__atlas,mcp__playwright,mcp__claude_ai_Atlassian,Bash,Read,Write,Edit,Glob,Grep', '--disallowedTools', 'Task,WebFetch,WebSearch']);
        expect(CLI_DIALECTS.claude.terminal({ model: 'm', cliSessionId: 'u', resume: true, mcp: null }).slice(0, 4)).toEqual(['--resume', 'u', '--model', 'm']);
    });

    it('g) copilot terminal: start with MCP, resume without', () => {
        expect(CLI_DIALECTS.copilot.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp: { url: 'http://x/mcp', configFile: '/s/c.json' } })).toEqual(
            ['--session-id', 'u', '--model', 'm', '--allow-all-tools', '--additional-mcp-config', '@/s/c.json']);
        expect(CLI_DIALECTS.copilot.terminal({ model: 'm', cliSessionId: 'u', resume: true, mcp: null })).toEqual(['--resume', 'u', '--model', 'm', '--allow-all-tools']);
    });

    it('h) binaries: ollama is the claude binary; an override wins, even an empty one', () => {
        expect(cliBinaryFor('ollama', {})).toBe('claude');
        expect(cliBinaryFor('copilot', { ATLAS_COPILOT_BINARY: '/x/copilot.cmd' })).toBe('/x/copilot.cmd');
        expect(cliBinaryFor('claude', { ATLAS_CLAUDE_BINARY: '' })).toBe('');
    });

    it('i) every dialect CLI_DIALECT can name has a spec', () => {
        for (const cli of AGENT_CLIS) expect(CLI_DIALECTS[CLI_DIALECT[cli]]).toBeDefined();
    });

    it('k) an in-process copilot item run with no user MCP config still denies the built-in GitHub server', () => {
        const { args } = CLI_DIALECTS.copilot.agentRun({ ...base, cli: 'copilot', userMcpServers: [], mcp: { ...base.mcp, configFile: null } });
        expect(args.filter((a, i) => args[i - 1] === '--deny-tool')).toEqual(['github-mcp-server']);
    });

    it('j) the Atlas MCP entry carries the token as a bearer header', () => {
        expect(JSON.parse(atlasMcpConfigJson('http://x/mcp', 't0k'))).toEqual({
            mcpServers: { atlas: { type: 'http', url: 'http://x/mcp', headers: { Authorization: 'Bearer t0k' } } },
        });
    });
});

describe('CLI_DIALECTS.codex', () => {
    it('a) codex item run', () => {
        expect(CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex' })).toEqual({
            args: ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'danger-full-access', '--ignore-user-config',
                '--model', 'm', '-c', 'model_reasoning_effort=high', '-c', 'approval_policy=never', '-c', 'web_search=disabled',
                '-c', 'mcp_servers.atlas.url=http://x/mcp', '-c', 'mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN', '-'],
            stdin: 'Follow the instructions in .claude/commands/atlas-coder.md exactly. Read .atlas/constitution.md, .atlas/current-task.md and .atlas/outcome.md first, then complete the work.',
        });
    });

    it('b) effort none passes no effort flag', () => {
        expect(CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex', effort: 'none' }).args.join(' ')).not.toContain('model_reasoning_effort');
    });

    it('c) effort max passes through, and never as --effort', () => {
        const { args } = CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex', effort: 'max' });
        expect(args).toContain('model_reasoning_effort=max');
        expect(args).not.toContain('--effort');
    });

    it('d) a run with no item keeps the user config', () => {
        expect(CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex', itemAttached: false }).args).not.toContain('--ignore-user-config');
    });

    it('e) the run token is never in argv', () => {
        const input = { ...base, cli: 'codex' as const, mcp: { url: 'http://x/mcp', configJson: atlasMcpConfigJson('http://x/mcp', 'SECRET'), configFile: null } };
        expect(CLI_DIALECTS.codex.agentRun(input).args.join(' ')).not.toContain('SECRET');
    });

    it('f) terminal: start, resume, and in-process (no MCP)', () => {
        const mcp = { url: 'http://x/mcp', configFile: '/s/c.json' };
        expect(CLI_DIALECTS.codex.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp })).toEqual(
            ['--model', 'm', '-c', 'web_search=disabled', '-c', 'mcp_servers.atlas.url=http://x/mcp', '-c', 'mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN']);
        expect(CLI_DIALECTS.codex.terminal({ model: 'm', cliSessionId: 'u', resume: true, mcp }).slice(0, 6)).toEqual(['resume', '--last', '--model', 'm', '-c', 'web_search=disabled']);
        expect(CLI_DIALECTS.codex.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp: null })).toEqual(['--model', 'm', '-c', 'web_search=disabled']);
    });

    it('g) no argument contains a space or a quote (Windows cmd.exe passes them unchanged)', () => {
        for (const a of CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex' }).args) expect(a).not.toMatch(/[\s"]/);
    });

    it('h) exec never gets -a: approvals go through -c (exec has no --ask-for-approval)', () => {
        const { args } = CLI_DIALECTS.codex.agentRun({ ...base, cli: 'codex' });
        expect(args).not.toContain('-a');
        expect(args).not.toContain('--ask-for-approval');
    });
});

describe('CLI_DIALECTS.gemini (W10 Task 9, Gemini fix round)', () => {
    const gem = { ...base, cli: 'gemini' as const };

    it('a) item run: headless, yolo, stream-json, skip-trust, Atlas MCP only, nothing on stdin', () => {
        expect(CLI_DIALECTS.gemini.agentRun(gem)).toEqual({
            args: ['-p', 'Follow the instructions in .claude/commands/atlas-coder.md exactly. Read .atlas/constitution.md, .atlas/current-task.md and .atlas/outcome.md first, then complete the work.',
                '-m', 'm', '--approval-mode', 'yolo', '--output-format', 'stream-json', '--skip-trust',
                '--allowed-mcp-server-names', 'atlas', '--extensions', 'none'],
            stdin: null,
        });
        expect(CLI_DIALECTS.gemini.binary).toEqual({ env: 'ATLAS_GEMINI_BINARY', name: 'gemini' });
        expect(CLI_DIALECTS.gemini.userMcpConfig).toBeNull();
    });

    it('b) a run with no item keeps the user servers and extensions', () => {
        const { args } = CLI_DIALECTS.gemini.agentRun({ ...gem, itemAttached: false });
        expect(args).not.toContain('--allowed-mcp-server-names');
        expect(args).not.toContain('--extensions');
        expect(args.at(-1)).toBe('--skip-trust');
    });

    it('d) terminal: --session-id on start, --resume on resume, never an effort flag', () => {
        const mcp = { url: 'http://x/mcp', configFile: '/s/c.json' };
        expect(CLI_DIALECTS.gemini.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp })).toEqual(['--session-id', 'u', '-m', 'm']);
        expect(CLI_DIALECTS.gemini.terminal({ model: 'm', cliSessionId: 'u', resume: true, mcp: null })).toEqual(['--resume', 'u', '-m', 'm']);
    });

    it('F24) the run token is never in argv', () => {
        const input = { ...gem, mcp: { url: 'http://x/mcp', configJson: atlasMcpConfigJson('http://x/mcp', 'SECRET'), configFile: null } };
        expect(CLI_DIALECTS.gemini.agentRun(input).args.join(' ')).not.toContain('SECRET');
    });
});

describe('CLI_DIALECTS.opencode (W10 Task 14b, ADR 0048)', () => {
    const oc = { ...base, cli: 'opencode' as const };
    const prompt = 'Follow the instructions in .claude/commands/atlas-coder.md exactly. Read .atlas/constitution.md, .atlas/current-task.md and .atlas/outcome.md first, then complete the work.';

    it('a) run: json events, provider/model, --auto, the pointer prompt last, nothing on stdin, no effort', () => {
        expect(CLI_DIALECTS.opencode.agentRun(oc)).toEqual({
            args: ['run', '--format', 'json', '-m', 'm', '--auto', '--print-logs', '--log-level', 'ERROR', prompt],
            stdin: null,
        });
        expect(CLI_DIALECTS.opencode.agentRun({ ...oc, itemAttached: false })).toEqual(CLI_DIALECTS.opencode.agentRun(oc));
        expect(CLI_DIALECTS.opencode.binary).toEqual({ env: 'ATLAS_OPENCODE_BINARY', name: 'opencode' });
        expect(CLI_DIALECTS.opencode.userMcpConfig).toBeNull();
    });

    it('b) Atlas MCP rides OPENCODE_CONFIG_CONTENT with {env:} references only', () => {
        const content = JSON.parse(CLI_DIALECTS.opencode.mcpEnv?.['OPENCODE_CONFIG_CONTENT'] ?? '{}');
        expect(content).toEqual({
            mcp: { atlas: { type: 'remote', url: '{env:ATLAS_MCP_URL}', headers: { Authorization: 'Bearer {env:ATLAS_RUN_TOKEN}' } } },
        });
        expect(Object.keys(CLI_DIALECTS.opencode.mcpEnv ?? {})).toEqual(['OPENCODE_CONFIG_CONTENT']);
        for (const d of ['claude', 'copilot', 'codex', 'gemini'] as const) expect(CLI_DIALECTS[d].mcpEnv).toBeUndefined();
    });

    it('c) terminal: the model on start, --continue on resume (no assignable session id)', () => {
        const mcp = { url: 'http://x/mcp', configFile: '/s/c.json' };
        expect(CLI_DIALECTS.opencode.terminal({ model: 'm', cliSessionId: 'u', resume: false, mcp })).toEqual(['-m', 'm']);
        expect(CLI_DIALECTS.opencode.terminal({ model: 'm', cliSessionId: 'u', resume: true, mcp: null })).toEqual(['--continue', '-m', 'm']);
    });

    it('F24) the run token is never in argv', () => {
        const input = { ...oc, mcp: { url: 'http://x/mcp', configJson: atlasMcpConfigJson('http://x/mcp', 'SECRET'), configFile: null } };
        expect(CLI_DIALECTS.opencode.agentRun(input).args.join(' ')).not.toContain('SECRET');
    });

    it('cliBinaryFor honours ATLAS_OPENCODE_BINARY', () => {
        expect(cliBinaryFor('opencode', {})).toBe('opencode');
        expect(cliBinaryFor('opencode', { ATLAS_OPENCODE_BINARY: '/x/oc' })).toBe('/x/oc');
    });
});
