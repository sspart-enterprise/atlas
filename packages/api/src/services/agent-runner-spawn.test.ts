// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { CLI_DIALECTS } from '@atlas/shared';
import { agentRunEnv, userMcpServers } from './agent-runner.js';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Copilot has no strict-MCP-config flag and Atlas spawns it with
// --allow-all-tools, so an item-attached Copilot run used to reach every MCP
// server the Owner had registered — further than an item-attached Claude run,
// which strict-config confines to the Atlas server. Deny rules beat
// --allow-all-tools, so the spec denies each server this lists by name.
describe('userMcpServers', () => {
    const saved = process.env['COPILOT_HOME'];
    let home: string;

    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), 'atlas-copilot-home-'));
        process.env['COPILOT_HOME'] = home;
    });

    afterEach(() => {
        if (saved === undefined) delete process.env['COPILOT_HOME'];
        else process.env['COPILOT_HOME'] = saved;
        rmSync(home, { recursive: true, force: true });
    });

    function writeConfig(body: string) {
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, 'mcp-config.json'), body, 'utf8');
    }

    it('lists every server the Owner registered', () => {
        writeConfig(JSON.stringify({ mcpServers: { atlassian: {}, playwright: {} } }));
        expect(userMcpServers(CLI_DIALECTS.copilot).sort()).toEqual(['atlassian', 'playwright']);
    });

    it("keeps Atlas's own server reachable", () => {
        writeConfig(JSON.stringify({ mcpServers: { atlas: {}, atlassian: {} } }));
        expect(userMcpServers(CLI_DIALECTS.copilot)).not.toContain('atlas');
        expect(userMcpServers(CLI_DIALECTS.copilot)).toContain('atlassian');
    });

    it('lists nothing when there is no config at all', () => {
        expect(userMcpServers(CLI_DIALECTS.copilot)).toEqual([]);
    });

    it('does not throw on a malformed or empty config', () => {
        writeConfig('{ not json');
        expect(userMcpServers(CLI_DIALECTS.copilot)).toEqual([]);
        writeConfig(JSON.stringify({}));
        expect(userMcpServers(CLI_DIALECTS.copilot)).toEqual([]);
    });

    it('reads COPILOT_HOME rather than assuming ~/.copilot', () => {
        // Nothing written to `home` yet, so a stray read of the real ~/.copilot
        // would be the only way a server could appear here.
        expect(userMcpServers(CLI_DIALECTS.copilot)).toEqual([]);
        writeConfig(JSON.stringify({ mcpServers: { relocated: {} } }));
        expect(userMcpServers(CLI_DIALECTS.copilot)).toEqual(['relocated']);
    });

    it('returns nothing for a dialect with no user MCP config', () => {
        expect(userMcpServers(CLI_DIALECTS.claude)).toEqual([]);
    });
});

describe('agentRunEnv', () => {
    const saved = { API_PORT: process.env['API_PORT'], PORT: process.env['PORT'] };
    afterEach(() => {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    it('exposes ATLAS_API_URL on the API port so .atlas/scripts validators can query the API', () => {
        process.env['API_PORT'] = '4101';
        expect(agentRunEnv('claude', 'claude-opus-4-7', null, null)['ATLAS_API_URL']).toBe('http://127.0.0.1:4101');
    });

    it('falls back to PORT, then 4001', () => {
        delete process.env['API_PORT'];
        process.env['PORT'] = '5001';
        expect(agentRunEnv('copilot', 'gpt-5.4', null, null)['ATLAS_API_URL']).toBe('http://127.0.0.1:5001');
        delete process.env['PORT'];
        expect(agentRunEnv('copilot', 'gpt-5.4', null, null)['ATLAS_API_URL']).toBe('http://127.0.0.1:4001');
    });

    it('keeps the git credential env and layers the ollama overlay last', () => {
        const env = agentRunEnv('ollama', 'qwen3.5', '/tmp/gitconfig', 'gh-token');
        expect(env['GIT_CONFIG_GLOBAL']).toBe('/tmp/gitconfig');
        expect(env['GH_TOKEN']).toBe('gh-token');
        expect(env['ANTHROPIC_API_KEY']).toBe('');
        expect(env['ATLAS_API_URL']).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    });
});
