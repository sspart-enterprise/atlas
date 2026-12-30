// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** A GitHub identity this machine may work as (ADR 0066): where its secret is, never the secret. */
export type IGitIdentity = { name: string; type: 'app'; folder: string } | { name: string; type: 'gh'; login: string };

/** One configured runner: `~/.atlas-runner/<name>/config.json`, mode 0600. */
export interface IRunnerConfig {
    url: string;
    name: string;
    runner_id: string;
    token: string;
    workspace: string;
    /** The local MCP + API proxy port; 0 picks a free one. */
    proxy_port: number;
    git_identities?: IGitIdentity[];
}

/** `ATLAS_RUNNER_HOME` moves the config root (tests; several users on one machine). */
export function runnerHome(): string {
    return process.env['ATLAS_RUNNER_HOME']?.trim() || join(homedir(), '.atlas-runner');
}

export function runnerDir(name: string): string {
    return join(runnerHome(), name);
}

export function loadConfig(name: string): IRunnerConfig {
    const file = join(runnerDir(name), 'config.json');
    if (!existsSync(file)) {
        throw new Error(`Runner "${name}" is not configured. Run: atlas-runner configure --url <server> --name ${name} --workspace <folder>`);
    }
    return JSON.parse(readFileSync(file, 'utf8')) as IRunnerConfig;
}

export function saveConfig(config: IRunnerConfig): string {
    const dir = runnerDir(config.name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'config.json');
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    // writeFileSync keeps an existing file's mode; the token must not be readable by others.
    chmodSync(file, 0o600);
    return file;
}

/** The identities saved for a runner name; none when it was never configured. */
export function savedIdentities(name: string): IGitIdentity[] {
    return existsSync(join(runnerDir(name), 'config.json')) ? (loadConfig(name).git_identities ?? []) : [];
}
