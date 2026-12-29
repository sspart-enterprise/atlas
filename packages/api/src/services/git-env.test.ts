// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
/**
 * git-env.test.ts
 *
 * Branch coverage for gitInvokeEnv: the single conditional branch is
 * `gitConfigPath !== null ? { GIT_CONFIG_GLOBAL: path } : {}`.
 */

import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitBash, gitInvokeEnv, hostEnv } from './git-env.js';

describe('gitInvokeEnv', () => {
    it('returns GCM-silencing env vars without GIT_CONFIG_GLOBAL when path is null', () => {
        const env = gitInvokeEnv(null);
        expect(env['GIT_TERMINAL_PROMPT']).toBe('0');
        expect(env['GIT_CONFIG_NOSYSTEM']).toBe('1');
        expect(env['GCM_INTERACTIVE']).toBe('Never');
        expect(env['GCM_GUI_PROMPT']).toBe('false');
        expect(env['GCM_MODAL_PROMPT']).toBe('false');
        expect(env['GIT_CONFIG_GLOBAL']).toBeUndefined();
    });

    it('adds GIT_CONFIG_GLOBAL when a config path is provided', () => {
        const path = '/tmp/atlas-git-test.config';
        const env = gitInvokeEnv(path);
        expect(env['GIT_CONFIG_GLOBAL']).toBe(path);
        // GCM silencers are still set.
        expect(env['GIT_TERMINAL_PROMPT']).toBe('0');
        expect(env['GIT_CONFIG_NOSYSTEM']).toBe('1');
    });

    afterEach(() => vi.unstubAllEnvs());

    it("drops a parent Claude Code session's identity so a spawned claude is its own session", () => {
        // Atlas started from a Claude Code terminal inherits these; a child
        // claude that sees them skips writing its own transcript.
        vi.stubEnv('CLAUDECODE', '1');
        vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'parent');
        vi.stubEnv('CLAUDE_CODE_CHILD_SESSION', '1');
        vi.stubEnv('CLAUDE_CONFIG_DIR', '/home/me/.claude-work');
        const env = gitInvokeEnv(null);
        expect(env['CLAUDECODE']).toBeUndefined();
        expect(env['CLAUDE_CODE_SESSION_ID']).toBeUndefined();
        expect(env['CLAUDE_CODE_CHILD_SESSION']).toBeUndefined();
        // Owner configuration is not session identity — it stays.
        expect(env['CLAUDE_CONFIG_DIR']).toBe('/home/me/.claude-work');
    });

    it("keeps the API server's secrets out of every child, and CLI auth and PATH in", () => {
        for (const k of ['ATLAS_MASTER_KEY', 'ATLAS_ASSISTANT_LIVE_KEY', 'DATABASE_URL', 'TEST_DATABASE_URL', 'POSTGRES_PASSWORD', 'PGPASSWORD']) vi.stubEnv(k, 'secret');
        vi.stubEnv('ANTHROPIC_API_KEY', 'cli-key');
        vi.stubEnv('ATLAS_EXECUTION', 'local');
        const env = hostEnv();
        expect(Object.values(env)).not.toContain('secret');
        expect(env['ANTHROPIC_API_KEY']).toBe('cli-key');
        expect(env['ATLAS_EXECUTION']).toBe('local');
        expect(env['PATH']).toBe(process.env['PATH']);
        expect(gitInvokeEnv(null)['DATABASE_URL']).toBeUndefined();
    });
});

describe.skipIf(process.platform === 'win32')('gitBash', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-git-bash-'));
    const realPlatform = process.platform;
    const path = process.env['PATH'];
    afterEach(() => {
        Object.defineProperty(process, 'platform', { value: realPlatform });
        process.env['PATH'] = path;
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('is plain bash off Windows', () => {
        expect(gitBash()).toBe('bash');
    });

    it('on Windows is the bash Git ships, else the one on PATH', () => {
        const exe = join(dir, 'install', 'bin', 'bash.exe');
        mkdirSync(join(dir, 'install', 'bin'), { recursive: true });
        writeFileSync(exe, '');
        writeFileSync(join(dir, 'git'), `#!/bin/sh\necho '${join(dir, 'install', 'mingw64', 'libexec', 'git-core')}'\n`);
        chmodSync(join(dir, 'git'), 0o755);
        Object.defineProperty(process, 'platform', { value: 'win32' });
        process.env['PATH'] = `${dir}:${path}`;
        expect(gitBash()).toBe(exe);
        rmSync(exe);
        expect(gitBash()).toBe('bash');
        process.env['PATH'] = join(dir, 'nowhere');
        expect(gitBash()).toBe('bash');
    });
});
