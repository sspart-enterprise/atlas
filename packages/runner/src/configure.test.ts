// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IRunnerDeviceToken } from '@atlas/shared';
import { ENV_FILE_HEADER } from './env-file.js';
import { configureRunner, loadConfig, runnerHome } from './index.js';

// A stand-in Org server for the device-code flow.
const root = mkdtempSync(join(tmpdir(), 'atlas-runner-configure-'));
let server: Server;
let base = '';
let answers: Array<IRunnerDeviceToken | number> = [];
let expiresIn = 600;
const bodies: unknown[] = [];

beforeAll(async () => {
    process.env['ATLAS_RUNNER_HOME'] = join(root, 'home');
    server = createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
            bodies.push({ url: req.url, body: JSON.parse(raw) as unknown });
            res.setHeader('content-type', 'application/json');
            if (req.url === '/api/runners/device-code') {
                res.end(JSON.stringify({ device_code: 'dev-1', user_code: 'ABCD-1234', verification_url: `${base}/runners/connect`, expires_in: expiresIn, interval: 5 }));
                return;
            }
            const next = answers.shift() ?? { status: 'pending' };
            if (typeof next === 'number') {
                res.statusCode = next;
                res.end('{"error":"nope"}');
                return;
            }
            res.end(JSON.stringify(next));
        });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
    answers = [];
    expiresIn = 600;
    bodies.length = 0;
});
afterAll(() => {
    server.close();
    delete process.env['ATLAS_RUNNER_HOME'];
    rmSync(root, { recursive: true, force: true });
});

describe('atlas-runner configure', () => {
    it('polls until the browser approves, then saves the config', async () => {
        answers = [{ status: 'pending' }, { status: 'approved', runner_id: 'r-1', token: 'atrn_secret', name: 'laptop' }];
        const lines: string[] = [];
        const config = await configureRunner({ url: `${base}//`, name: 'laptop', workspace: 'rel-ws', intervalMs: 5, clis: { claude: false, copilot: false }, log: (l) => lines.push(l) });
        expect(config).toEqual({ url: base, name: 'laptop', runner_id: 'r-1', token: 'atrn_secret', workspace: resolve('rel-ws'), proxy_port: expect.any(Number), git_identities: [] });
        expect(config.proxy_port).toBeGreaterThanOrEqual(4510);
        expect(lines[0]).toBe(`Open ${base}/runners/connect and enter code  ABCD-1234`);
        expect(lines.at(-2)).toMatch(/real AI CLIs .*ATLAS_AI_ENABLED=false/);
        expect(lines.at(-1)).toBe('Start it with: atlas-runner run --name laptop');
        expect(lines.find((l) => l.includes('is connected'))).toMatch(/^Runner "laptop" is connected\. Config: /);
        expect(bodies[0]).toMatchObject({ url: '/api/runners/device-code', body: { name: 'laptop', os: process.platform } });
        expect(bodies[1]).toEqual({ url: '/api/runners/device-code/token', body: { device_code: 'dev-1' } });
        expect(loadConfig('laptop').token).toBe('atrn_secret');
        expect(runnerHome()).toBe(join(root, 'home'));
        expect(JSON.parse(readFileSync(join(root, 'home', 'laptop', 'config.json'), 'utf8'))).toMatchObject({ runner_id: 'r-1' });
    });

    it('keeps a custom proxy port and logs to stdout by default', async () => {
        answers = [{ status: 'approved', runner_id: 'r-2', token: 't', name: 'desk' }];
        const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        try {
            expect((await configureRunner({ url: base, name: 'desk', workspace: root, proxyPort: 0, intervalMs: 1 })).proxy_port).toBe(0);
            expect(write).toHaveBeenCalledWith(expect.stringContaining('ABCD-1234'));
        } finally {
            write.mockRestore();
        }
    });

    it('with no --proxy-port, keeps its own free saved port, else picks a free one no other runner saved', async () => {
        const opts = { url: base, workspace: root, intervalMs: 1, clis: { claude: false, copilot: false }, log: () => undefined };
        answers = [{ status: 'approved', runner_id: 'r-a', token: 't', name: 'auto-a' }];
        const a = (await configureRunner({ ...opts, name: 'auto-a' })).proxy_port;
        expect(a).toBeGreaterThanOrEqual(4510);
        // Re-configuring keeps the port, so the CLIs' atlas entry stays valid.
        answers = [{ status: 'approved', runner_id: 'r-a', token: 't', name: 'auto-a' }];
        expect((await configureRunner({ ...opts, name: 'auto-a' })).proxy_port).toBe(a);
        // A second runner never takes a port the first one saved.
        answers = [{ status: 'approved', runner_id: 'r-b', token: 't', name: 'auto-b' }];
        const b = (await configureRunner({ ...opts, name: 'auto-b' })).proxy_port;
        expect(b).not.toBe(a);
        // Its own saved port held by another program: it moves.
        const holder = createNetServer();
        await new Promise<void>((r) => holder.listen(b, '127.0.0.1', () => r()));
        try {
            answers = [{ status: 'approved', runner_id: 'r-b', token: 't', name: 'auto-b' }];
            const moved = (await configureRunner({ ...opts, name: 'auto-b' })).proxy_port;
            expect(moved).not.toBe(b);
            expect(moved).not.toBe(a);
        } finally {
            await new Promise((r) => holder.close(r));
        }
    });

    it('fails on a denial, an expiry, a server error and a code that runs out', async () => {
        // No CLIs: the approved case below would write to the real ~/.claude.json.
        const opts = { url: base, name: 'n', workspace: root, intervalMs: 1, clis: { claude: false, copilot: false }, log: () => undefined };
        answers = [{ status: 'denied' }];
        await expect(configureRunner(opts)).rejects.toThrow('The connection was denied in the browser.');
        answers = [{ status: 'expired' }];
        await expect(configureRunner(opts)).rejects.toThrow('The code expired. Run configure again.');
        answers = [500];
        await expect(configureRunner(opts)).rejects.toThrow(/answered 500: \{"error":"nope"\}/);
        // A restarting server (502-504) is waited out.
        answers = [502, 503, { status: 'approved', runner_id: 'r-9', token: 't', name: 'n' }];
        await expect(configureRunner(opts)).resolves.toMatchObject({ runner_id: 'r-9' });
        expiresIn = 0.05;
        await expect(configureRunner({ ...opts, intervalMs: 20 })).rejects.toThrow('The code expired. Run configure again.');
        // With no interval override, the server's interval (seconds) is used.
        expiresIn = 0;
        await expect(configureRunner({ url: base, name: 'n', workspace: root, log: () => undefined })).rejects.toThrow('The code expired');
    });

    it('registers the atlas MCP server, pointing at its local proxy, for the CLIs it finds', async () => {
        const home = join(root, 'mcp-home');
        const claudeFile = join(home, '.claude.json');
        mkdirSync(home, { recursive: true });
        writeFileSync(claudeFile, JSON.stringify({ theme: 'dark', mcpServers: { other: { type: 'stdio', command: 'x' } } }));
        const lines: string[] = [];
        const opts = { url: base, name: 'mcp', workspace: root, proxyPort: 4610, intervalMs: 1, home, log: (l: string) => lines.push(l) };
        answers = [{ status: 'approved', runner_id: 'r-3', token: 't', name: 'mcp' }];
        await configureRunner({ ...opts, clis: { claude: true, copilot: true } });
        const entry = { type: 'http', url: 'http://127.0.0.1:4610/mcp' };
        // Other settings and servers in the user's file survive.
        expect(JSON.parse(readFileSync(claudeFile, 'utf8'))).toEqual({ theme: 'dark', mcpServers: { other: { type: 'stdio', command: 'x' }, atlas: entry } });
        expect(JSON.parse(readFileSync(join(home, '.copilot', 'mcp-config.json'), 'utf8'))).toEqual({ mcpServers: { atlas: entry } });
        expect(lines).toContain(`atlas MCP server registered for claude: ${claudeFile}`);
        expect(lines.at(-1)).toBe('Start it with: atlas-runner run --name mcp');

        // Re-running keeps an identical entry; a CLI that is not installed is skipped.
        lines.length = 0;
        answers = [{ status: 'approved', runner_id: 'r-3', token: 't', name: 'mcp' }];
        await configureRunner({ ...opts, clis: { claude: true, copilot: false } });
        expect(lines).toContain(`atlas MCP server already registered for claude: ${claudeFile}`);
        expect(lines).toContain('copilot not found; skipped its MCP registration.');
    });

    it('never overwrites an MCP config it cannot parse, honours CLAUDE_CONFIG_DIR / COPILOT_HOME, and skips a run-time port', async () => {
        const dir = join(root, 'mcp-env');
        mkdirSync(join(dir, 'claude'), { recursive: true });
        mkdirSync(join(dir, 'copilot'), { recursive: true });
        writeFileSync(join(dir, 'claude', '.claude.json'), '{ not json');
        writeFileSync(join(dir, 'copilot', 'mcp-config.json'), '[]');
        process.env['CLAUDE_CONFIG_DIR'] = join(dir, 'claude');
        process.env['COPILOT_HOME'] = join(dir, 'copilot');
        const lines: string[] = [];
        const opts = { url: base, name: 'env', workspace: root, proxyPort: 4500, intervalMs: 1, log: (l: string) => lines.push(l), clis: { claude: true, copilot: true } };
        try {
            answers = [{ status: 'approved', runner_id: 'r-4', token: 't', name: 'env' }];
            await configureRunner(opts);
            expect(readFileSync(join(dir, 'claude', '.claude.json'), 'utf8')).toBe('{ not json');
            expect(readFileSync(join(dir, 'copilot', 'mcp-config.json'), 'utf8')).toBe('[]');
            expect(lines).toContain(`Could not read ${join(dir, 'claude', '.claude.json')} as a JSON object; add the atlas MCP server (http://127.0.0.1:4500/mcp) by hand.`);

            // An empty file is a fresh config.
            writeFileSync(join(dir, 'copilot', 'mcp-config.json'), '');
            answers = [{ status: 'approved', runner_id: 'r-4', token: 't', name: 'env' }];
            await configureRunner(opts);
            expect(JSON.parse(readFileSync(join(dir, 'copilot', 'mcp-config.json'), 'utf8'))).toEqual({ mcpServers: { atlas: { type: 'http', url: 'http://127.0.0.1:4500/mcp' } } });

            lines.length = 0;
            answers = [{ status: 'approved', runner_id: 'r-4', token: 't', name: 'env' }];
            await configureRunner({ ...opts, proxyPort: 0 });
            expect(lines).toContain('MCP not registered: port 0 picks a free port each run. Configure with --proxy-port <port> to register the atlas MCP server.');
        } finally {
            delete process.env['CLAUDE_CONFIG_DIR'];
            delete process.env['COPILOT_HOME'];
        }
    });

    it('does not write a Codex config even when codex is installed', async () => {
        const home = join(root, 'codex-home');
        const lines: string[] = [];
        answers = [{ status: 'approved', runner_id: 'r-6', token: 't', name: 'r6' }];
        await configureRunner({ url: base, name: 'r6', workspace: root, proxyPort: 4612, intervalMs: 1, home, log: (l) => lines.push(l), clis: { claude: false, copilot: false, codex: true } });
        expect(existsSync(join(home, '.codex', 'config.toml'))).toBe(false);
        expect(lines.join('\n')).not.toMatch(/codex/i);
    });

    it('probes the machine for its CLIs when none are given', async () => {
        const home = join(root, 'probe-home');
        const lines: string[] = [];
        answers = [{ status: 'approved', runner_id: 'r-5', token: 't', name: 'probe' }];
        await configureRunner({ url: base, name: 'probe', workspace: root, proxyPort: 4611, intervalMs: 1, home, log: (l) => lines.push(l) });
        for (const cli of ['claude', 'copilot']) {
            expect(lines.some((l) => l.startsWith(`atlas MCP server registered for ${cli}`) || l === `${cli} not found; skipped its MCP registration.`)).toBe(true);
        }
    });

    it('defaults the config root to ~/.atlas-runner', () => {
        const saved = process.env['ATLAS_RUNNER_HOME'];
        process.env['ATLAS_RUNNER_HOME'] = '  ';
        try {
            expect(runnerHome().endsWith('.atlas-runner')).toBe(true);
        } finally {
            process.env['ATLAS_RUNNER_HOME'] = saved;
        }
    });

    it('creates an empty env file with the header at 0600, and never overwrites one (W11 Task 2)', async () => {
        const opts = (lines: string[]) => ({ url: base, name: 'env-file', workspace: root, intervalMs: 1, clis: { claude: false, copilot: false }, log: (l: string) => lines.push(l) });
        const envPath = join(process.env['ATLAS_RUNNER_HOME'] ?? '', 'env-file', 'env');
        const lines: string[] = [];
        answers = [{ status: 'approved', runner_id: 'r-9', token: 't', name: 'env-file' }];
        await configureRunner(opts(lines));
        expect(readFileSync(envPath, 'utf8')).toBe(ENV_FILE_HEADER);
        if (process.platform !== 'win32') expect(statSync(envPath).mode & 0o777).toBe(0o600);
        expect(lines).toContain(`Machine-only variables for this runner's jobs (JAVA_HOME, HTTPS_PROXY, …): ${envPath}`);

        writeFileSync(envPath, 'JAVA_HOME=/opt/jdk\n');
        answers = [{ status: 'approved', runner_id: 'r-9', token: 't', name: 'env-file' }];
        await configureRunner(opts([]));
        expect(readFileSync(envPath, 'utf8')).toBe('JAVA_HOME=/opt/jdk\n');
    });
});

