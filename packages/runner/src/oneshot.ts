import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { IPromptOneshotPayload, IPromptOneshotResult } from '@atlas/shared';

const TIMEOUT_MS = 300_000;

/**
 * Spec §7.4 `prompt.oneshot`: one `claude --print` with the prompt on stdin
 * (agent memory regeneration, the agent-test judge). The server parses the
 * answer; with AI off nothing is asked and the server falls back exactly as
 * it does when AI is off there.
 */
export function promptOneshot(p: IPromptOneshotPayload, aiEnabled: boolean, signal: AbortSignal): Promise<IPromptOneshotResult> {
    if (!aiEnabled) return Promise.resolve({ simulated: true });
    const args = ['--print', '--model', p.model, '--output-format', p.format, ...(p.format === 'stream-json' ? ['--verbose'] : [])];
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...(p.cli === 'ollama'
            ? {
                  ANTHROPIC_BASE_URL: process.env['ATLAS_OLLAMA_BASE_URL'] || 'http://localhost:11434',
                  ANTHROPIC_AUTH_TOKEN: 'ollama',
                  ANTHROPIC_API_KEY: '',
              }
            : {}),
    };
    return new Promise((resolve, reject) => {
        const child = spawn(process.env['ATLAS_CLAUDE_BINARY'] ?? 'claude', args, {
            cwd: tmpdir(),
            env,
            shell: process.platform === 'win32',
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            signal,
        });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
        child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
        child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
        child.on('error', (err) => {
            clearTimeout(timer);
            reject(new Error(`could not spawn claude: ${err.message}`));
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0 && stdout.trim()) resolve({ simulated: false, text: stdout });
            else reject(new Error(`claude exited ${code ?? 'without a code'}${stderr.trim() ? `: ${stderr.trim().slice(-400)}` : ''}`));
        });
        child.stdin.end(p.prompt);
    });
}
