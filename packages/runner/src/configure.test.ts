import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IRunnerDeviceToken } from '@atlas/shared';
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
        const config = await configureRunner({ url: `${base}//`, name: 'laptop', workspace: 'rel-ws', intervalMs: 5, log: (l) => lines.push(l) });
        expect(config).toEqual({ url: base, name: 'laptop', runner_id: 'r-1', token: 'atrn_secret', workspace: resolve('rel-ws'), proxy_port: 4500 });
        expect(lines[0]).toBe(`Open ${base}/runners/connect and enter code  ABCD-1234`);
        expect(lines.at(-1)).toBe('Start it with: atlas-runner run --name laptop');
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

    it('fails on a denial, an expiry, a server error and a code that runs out', async () => {
        const opts = { url: base, name: 'n', workspace: root, intervalMs: 1, log: () => undefined };
        answers = [{ status: 'denied' }];
        await expect(configureRunner(opts)).rejects.toThrow('The connection was denied in the browser.');
        answers = [{ status: 'expired' }];
        await expect(configureRunner(opts)).rejects.toThrow('The code expired. Run configure again.');
        answers = [500];
        await expect(configureRunner(opts)).rejects.toThrow(/answered 500: \{"error":"nope"\}/);
        expiresIn = 0.05;
        await expect(configureRunner({ ...opts, intervalMs: 20 })).rejects.toThrow('The code expired. Run configure again.');
        // With no interval override, the server's interval (seconds) is used.
        expiresIn = 0;
        await expect(configureRunner({ url: base, name: 'n', workspace: root, log: () => undefined })).rejects.toThrow('The code expired');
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
});
