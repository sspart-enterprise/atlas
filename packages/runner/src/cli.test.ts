// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RUNNER_CLOSE } from '@atlas/shared';

// The shipped entry point (bin/atlas-runner.mjs → src/cli.ts) as a real process,
// against a stand-in Org server that approves the device code and then refuses
// the runner's socket (so `run` ends on its own).

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = mkdtempSync(join(tmpdir(), 'atlas-runner-cli-'));
let server: Server;
let base = '';

beforeAll(async () => {
    server = createServer((req, res) => {
        req.resume();
        req.on('end', () => {
            res.setHeader('content-type', 'application/json');
            if (req.url === '/api/runners/device-code') {
                res.end(JSON.stringify({ device_code: 'd', user_code: 'WXYZ-0000', verification_url: `${base}/runners/connect`, expires_in: 60, interval: 0 }));
            } else res.end(JSON.stringify({ status: 'approved', runner_id: 'r-cli', token: 'atrn_cli', name: 'cli-box' }));
        });
    });
    server.on('upgrade', (req, socket) => {
        const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        const reason = Buffer.from('Update your runner');
        const body = Buffer.concat([Buffer.from([RUNNER_CLOSE.refused >> 8, RUNNER_CLOSE.refused & 255]), reason]);
        socket.end(Buffer.concat([Buffer.from([0x88, body.length]), body]));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
});

function cli(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
        execFile(process.execPath, [join(pkgDir, 'bin', 'atlas-runner.mjs'), ...args], { cwd: pkgDir, env: { ...process.env, ATLAS_RUNNER_HOME: join(root, 'home') }, timeout: 60_000 }, (err, stdout, stderr) =>
            resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
        );
    });
}

describe('atlas-runner CLI', () => {
    it('prints usage, and refuses missing arguments or an unconfigured runner', async () => {
        const help = await cli();
        expect(help.code).toBe(0);
        expect(help.stdout).toContain('atlas-runner configure --url <server>');
        const partial = await cli('configure', '--url', base);
        expect(partial.code).toBe(1);
        expect(partial.stderr).toContain('atlas-runner run --name <name>');
        expect((await cli('run')).code).toBe(1);
        const ghost = await cli('run', '--name', 'ghost');
        expect(ghost.code).toBe(1);
        expect(ghost.stderr).toContain('Runner "ghost" is not configured');
    });

    it('configures through the device code, then run exits with the reason the server refused it', async () => {
        const configured = await cli('configure', '--url', base, '--name', 'cli-box', '--workspace', join(root, 'ws'), '--proxy-port', '0');
        expect(configured.code).toBe(0);
        expect(configured.stdout).toContain('enter code  WXYZ-0000');
        const config = JSON.parse(readFileSync(join(root, 'home', 'cli-box', 'config.json'), 'utf8')) as { token: string; proxy_port: number };
        expect(config).toMatchObject({ token: 'atrn_cli', proxy_port: 0 });

        // Its identities are kept in the same file, survive a re-configure, and are listed and removed by name.
        const file = join(root, 'home', 'cli-box', 'config.json');
        writeFileSync(file, JSON.stringify({ ...config, git_identities: [{ name: 'acme-bot', type: 'app', folder: '/bots/acme' }] }));
        await cli('configure', '--url', base, '--name', 'cli-box', '--workspace', join(root, 'ws'), '--proxy-port', '0');
        expect((await cli('identity', 'list', '--name', 'cli-box')).stdout).toBe('acme-bot  bot, /bots/acme\n');
        const bad = await cli('identity', 'add', '--name', 'cli-box', '--bot', join(root, 'nowhere'));
        expect(bad).toMatchObject({ code: 1, stderr: `the folder ${join(root, 'nowhere')} does not exist on this runner\n` });
        expect((await cli('identity', 'add', '--name', 'cli-box')).code).toBe(1);
        expect((await cli('identity', 'remove', '--name', 'cli-box', '--as', 'other')).code).toBe(1);
        expect((await cli('identity', 'remove', '--name', 'cli-box', '--as', 'acme-bot')).code).toBe(0);
        expect((await cli('identity', 'list', '--name', 'cli-box')).stdout).toContain('No git identities');

        const run = await cli('run', '--name', 'cli-box');
        expect(run.code).toBe(1);
        expect(run.stderr).toContain('Update your runner');
    });
});
