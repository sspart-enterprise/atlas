// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { IPromptOneshotPayload, IPromptOneshotResult } from '@atlas/shared';
import { maskEnvText, withJobEnv } from './env-file.js';
import { cliBinary, shellSpawn } from './probe.js';

const TIMEOUT_MS = 300_000;

/**
 * `prompt.oneshot`: one `claude --print` with the prompt on stdin
 * (agent memory regeneration, the agent-test judge). The server parses the
 * answer; with AI off nothing is asked and the server falls back exactly as
 * it does when AI is off there.
 */
export function promptOneshot(p: IPromptOneshotPayload, aiEnabled: boolean, signal: AbortSignal): Promise<IPromptOneshotResult> {
    if (!aiEnabled) return Promise.resolve({ simulated: true });
    const args = ['--print', '--model', p.model, '--output-format', p.format, ...(p.format === 'stream-json' ? ['--verbose'] : [])];
    const env = withJobEnv(
        process.env,
        p.cli === 'ollama'
            ? {
                  ANTHROPIC_BASE_URL: process.env['ATLAS_OLLAMA_BASE_URL'] || 'http://localhost:11434',
                  ANTHROPIC_AUTH_TOKEN: 'ollama',
                  ANTHROPIC_API_KEY: '',
              }
            : {},
    );
    return new Promise((resolve, reject) => {
        const s = shellSpawn(cliBinary(p.cli), args);
        const child = spawn(s.file, s.args, {
            cwd: tmpdir(),
            env,
            windowsVerbatimArguments: s.verbatim,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            signal,
            timeout: TIMEOUT_MS,
        });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
        child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
        child.on('error', (err) => {
            reject(new Error(`could not spawn claude: ${err.message}`));
        });
        child.on('close', (code) => {
            if (code === 0 && stdout.trim()) resolve({ simulated: false, text: stdout });
            else reject(new Error(`claude exited ${code ?? 'without a code'}${stderr.trim() ? `: ${maskEnvText(stderr.trim()).slice(-400)}` : ''}`));
        });
        child.stdin.end(p.prompt);
    });
}
