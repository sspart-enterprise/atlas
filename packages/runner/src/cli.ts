import { parseArgs } from 'node:util';
import { startRunner } from './client.js';
import { loadConfig } from './config.js';
import { configureRunner } from './configure.js';

const USAGE = `atlas-runner — runs Atlas jobs on this machine with your own git, gh and AI CLI logins.

  atlas-runner configure --url <server> --name <name> --workspace <folder> [--proxy-port <port>]
  atlas-runner run --name <name>
`;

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
        if (!values.url || !values.name || !values.workspace) throw new Error(USAGE);
        await configureRunner({
            url: values.url,
            name: values.name,
            workspace: values.workspace,
            ...(values['proxy-port'] ? { proxyPort: Number(values['proxy-port']) } : {}),
        });
        return;
    }
    if (command === 'run') {
        if (!values.name) throw new Error(USAGE);
        const config = loadConfig(values.name);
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
    process.stdout.write(USAGE);
}

main().catch((err: unknown) => {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
});
