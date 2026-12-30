// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { startRunner } from './client.js';
import { resolve } from 'node:path';
import { loadConfig, saveConfig, savedIdentities } from './config.js';
import { configureRunner, withIdentities } from './configure.js';
import { withJobEnv } from './env-file.js';
import { checkIdentity } from './git-identity.js';
import { probeCapabilities } from './probe.js';
import { runWizard, type IShResult } from './wizard.js';

const USAGE = `atlas-runner — runs Atlas jobs on this machine with your own git, gh and AI CLI logins.

  atlas-runner configure --url <server> --name <name> --workspace <folder> [--proxy-port <port>] [--bot <folder>] [--gh <login>]
  atlas-runner run --name <name>
  atlas-runner identity list --name <name>
  atlas-runner identity add --name <name> --bot <folder> | --gh <login> [--as <identity>]
  atlas-runner identity remove --name <name> --as <identity>

A git identity is a GitHub App bot (the folder with its app-config.json and .pem key) or one of
this machine's gh logins. Choose which one your work uses in Atlas, per project. Keys stay here.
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
        gitIdentities: () => savedIdentities(config.name),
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

async function identity(action: string | undefined, name: string, flags: { bot?: string[] | undefined; gh?: string[] | undefined; as?: string | undefined }): Promise<void> {
    const config = loadConfig(name);
    const saved = config.git_identities ?? [];
    const say = (line: string) => process.stdout.write(`${line}\n`);
    const recheck = 'If the runner is on, press Re-check on its page in Atlas.';
    if (action === 'list') {
        for (const i of saved) say(`${i.name}  ${i.type === 'app' ? `bot, ${i.folder}` : `gh login ${i.login}`}`);
        if (saved.length === 0) say('No git identities: jobs use this machine\'s own git and gh login.');
    } else if (action === 'add') {
        const inputs = identityInputs(flags);
        if (inputs.length !== 1) throw new Error(USAGE);
        const added = await checkIdentity(inputs[0] as (typeof inputs)[number], flags.as);
        saveConfig({ ...config, git_identities: withIdentities(saved, [added]) });
        say(`Git identity "${added.name}" is ready. ${recheck}`);
    } else if (action === 'remove' && flags.as) {
        if (!saved.some((i) => i.name === flags.as)) throw new Error(`Runner "${name}" has no git identity "${flags.as}".`);
        saveConfig({ ...config, git_identities: saved.filter((i) => i.name !== flags.as) });
        say(`Git identity "${flags.as}" is removed. ${recheck}`);
    } else throw new Error(USAGE);
}

function identityInputs(flags: { bot?: string[] | undefined; gh?: string[] | undefined }): Array<{ folder: string } | { login: string }> {
    return [...(flags.bot ?? []).map((f) => ({ folder: resolve(f) })), ...(flags.gh ?? []).map((login) => ({ login }))];
}

async function main(): Promise<void> {
    const [command, ...args] = process.argv.slice(2);
    const [action, rest] = command === 'identity' ? [args[0], args.slice(1)] : [undefined, args];
    const { values } = parseArgs({
        args: rest,
        options: {
            url: { type: 'string' },
            name: { type: 'string' },
            workspace: { type: 'string' },
            'proxy-port': { type: 'string' },
            bot: { type: 'string', multiple: true },
            gh: { type: 'string', multiple: true },
            as: { type: 'string' },
        },
    });
    if (command === 'configure') {
        // Checked before the browser step, so a wrong folder does not cost an approval.
        const gitIdentities = await Promise.all(identityInputs(values).map((i) => checkIdentity(i)));
        const proxyPort = values['proxy-port'] ? { proxyPort: Number(values['proxy-port']) } : {};
        if (!values.url || !values.name || !values.workspace) {
            if (!process.stdin.isTTY) throw new Error(USAGE);
            await runWizard(
                { url: values.url, name: values.name, workspace: values.workspace, ...proxyPort, gitIdentities },
                { ask, log: (l) => process.stdout.write(`${l}\n`), sh, probe: () => probeCapabilities(false), configure: configureRunner, start: runRunner, identity: checkIdentity },
            );
            return;
        }
        await configureRunner({ url: values.url, name: values.name, workspace: values.workspace, ...proxyPort, gitIdentities });
        return;
    }
    if (command === 'identity') {
        if (!values.name) throw new Error(USAGE);
        await identity(action, values.name, values);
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
