// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { startRunner } from './client.js';
import { loadConfig } from './config.js';
import { configureRunner } from './configure.js';
import { withJobEnv } from './env-file.js';
import { probeCapabilities } from './probe.js';
import { runWizard, type IShResult } from './wizard.js';

const USAGE = `atlas-runner — runs Atlas jobs on this machine with your own git, gh and AI CLI logins.

  atlas-runner configure --url <server> --name <name> --workspace <folder> [--proxy-port <port>]
  atlas-runner run --name <name>
`;

/** A fresh readline per question, so a child started with the terminal (gh auth login) owns stdin in between. */
async function ask(question: string): Promise<string> {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.on('SIGINT', () => {
        rl.close();
        process.exit(130);
    });
    try {
        return await rl.question(question);
    } finally {
        rl.close();
    }
}

function sh(cmd: string, args: string[], opts: { input?: string; interactive?: boolean } = {}): Promise<IShResult> {
    return new Promise((resolve) => {
        const child = spawn(cmd, args, { env: withJobEnv(process.env), stdio: opts.interactive ? 'inherit' : ['pipe', 'pipe', 'ignore'], windowsHide: true });
        let stdout = '';
        child.stdout?.on('data', (c: Buffer) => (stdout += c.toString()));
        child.stdin?.end(opts.input ?? '');
        child.on('error', () => resolve({ code: 127, stdout }));
        child.on('close', (code) => resolve({ code: code ?? 1, stdout }));
    });
}

async function runRunner(name: string): Promise<void> {
    const config = loadConfig(name);
    process.stdout.write('Atlas runner, by SSPART (https://sspart-enterprise.com)\n');
    const runner = await startRunner({
        url: config.url,
        token: config.token,
        name: config.name,
        workspace: config.workspace,
        proxyPort: config.proxy_port,
    });
    const stop = () => void runner.stop().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    // Not only before the first welcome: a runner revoked while online must exit too, not idle forever.
    const err = await runner.refused;
    process.stderr.write(`${err.message}\n`);
    await runner.stop();
    process.exit(1);
}

async function main(): Promise<void> {
    const [command, ...rest] = process.argv.slice(2);
    const { values } = parseArgs({
        args: rest,
        options: {
            url: { type: 'string' },
            name: { type: 'string' },
            workspace: { type: 'string' },
            'proxy-port': { type: 'string' },
        },
    });
    if (command === 'configure') {
        const proxyPort = values['proxy-port'] ? { proxyPort: Number(values['proxy-port']) } : {};
        if (!values.url || !values.name || !values.workspace) {
            if (!process.stdin.isTTY) throw new Error(USAGE);
            await runWizard(
                { url: values.url, name: values.name, workspace: values.workspace, ...proxyPort },
                { ask, log: (l) => process.stdout.write(`${l}\n`), sh, probe: () => probeCapabilities(false), configure: configureRunner, start: runRunner },
            );
            return;
        }
        await configureRunner({ url: values.url, name: values.name, workspace: values.workspace, ...proxyPort });
        return;
    }
    if (command === 'run') {
        if (!values.name) throw new Error(USAGE);
        await runRunner(values.name);
        return;
    }
    process.stdout.write(USAGE);
}

main().catch((err: unknown) => {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
});
