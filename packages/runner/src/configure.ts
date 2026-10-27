import { hostname } from 'node:os';
import { resolve } from 'node:path';
import type { IRunnerDeviceCode, IRunnerDeviceToken } from '@atlas/shared';
import { saveConfig, type IRunnerConfig } from './config.js';

export interface IConfigureOptions {
    url: string;
    name: string;
    workspace: string;
    proxyPort?: number;
    log?: (line: string) => void;
    /** Poll interval override (tests). */
    intervalMs?: number;
}

async function post<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
}

/**
 * `atlas-runner configure` (spec §7.2): a device-code flow, so no secret is
 * ever copied by hand. The user approves the code in a browser where they are
 * already signed in; the runner then receives its long-lived token.
 */
export async function configureRunner(opts: IConfigureOptions): Promise<IRunnerConfig> {
    const log = opts.log ?? ((line: string) => process.stdout.write(`${line}\n`));
    const base = opts.url.replace(/\/+$/, '');
    const code = await post<IRunnerDeviceCode>(`${base}/api/runners/device-code`, { name: opts.name, hostname: hostname(), os: process.platform });
    log(`Open ${code.verification_url} and enter code  ${code.user_code}`);
    const deadline = Date.now() + code.expires_in * 1000;
    const interval = opts.intervalMs ?? code.interval * 1000;
    while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, interval));
        const answer = await post<IRunnerDeviceToken>(`${base}/api/runners/device-code/token`, { device_code: code.device_code });
        if (answer.status === 'pending') continue;
        if (answer.status !== 'approved') throw new Error(answer.status === 'denied' ? 'The connection was denied in the browser.' : 'The code expired. Run configure again.');
        const config: IRunnerConfig = {
            url: base,
            name: answer.name,
            runner_id: answer.runner_id,
            token: answer.token,
            workspace: resolve(opts.workspace),
            proxy_port: opts.proxyPort ?? 4500,
        };
        const file = saveConfig(config);
        log(`Runner "${config.name}" is connected to your account. Config: ${file}`);
        log(`Start it with: atlas-runner run --name ${config.name}`);
        return config;
    }
    throw new Error('The code expired. Run configure again.');
}
