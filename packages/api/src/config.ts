// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import './load-env.js';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
type NodeEnv = 'development' | 'test' | 'production';

const LOG_LEVELS: LogLevel[] = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'];
const NODE_ENVS: NodeEnv[] = ['development', 'test', 'production'];

export interface AppConfig {
    databaseUrl: string;
    logLevel: LogLevel;
    nodeEnv: NodeEnv;
}

let cached: AppConfig | null = null;

export function loadConfig(): AppConfig {
    if (cached) return cached;
    const url = process.env['DATABASE_URL'];
    if (!url || !(url.startsWith('postgres://') || url.startsWith('postgresql://'))) {
        throw new Error(
            'DATABASE_URL is required and must use postgres:// or postgresql:// (see .env.example)',
        );
    }
    const rawLevel = (process.env['ATLAS_LOG_LEVEL'] ?? 'info') as LogLevel;
    const logLevel: LogLevel = LOG_LEVELS.includes(rawLevel) ? rawLevel : 'info';
    const rawEnv = (process.env['NODE_ENV'] ?? 'development') as NodeEnv;
    const nodeEnv: NodeEnv = NODE_ENVS.includes(rawEnv) ? rawEnv : 'development';
    cached = {
        databaseUrl: url,
        logLevel,
        nodeEnv,
    };
    return cached;
}

/** The API's own listen port. Prefer API_PORT so dev/prod/E2E never fight over a shared PORT var. */
export function apiPort(): number {
    return Number(process.env['API_PORT'] ?? process.env['PORT']) || 4001;
}

/**
 * The server's own folder for the clones it still makes itself (project repo
 * setup, terminals and agent tests until P4, and `ATLAS_EXECUTION=local` runs).
 * A runner's checkouts live in that runner's workspace.
 */
export function serverWorkspacePath(): string {
    return process.env['ATLAS_WORKSPACE_PATH']?.trim() || join(homedir(), '.atlas', 'workspace');
}

export function isTrial(): boolean {
    return process.env['ATLAS_TRIAL'] === 'true';
}

export const TRIAL_CONFIG_ERROR =
    'ATLAS_TRIAL=true is a throwaway demo mode. It needs simulated agents (ATLAS_AI_ENABLED unset or false), ATLAS_EXECUTION=local and an ATLAS_PUBLIC_URL on localhost or 127.0.0.1. For a real install use deploy/docker-compose.yml.';

function isLoopbackUrl(raw: string | undefined): boolean {
    try {
        const host = new URL(raw ?? '').hostname;
        return host === 'localhost' || host === '127.0.0.1';
    } catch {
        return false;
    }
}

/**
 * Trial mode must never run on a real install: it refuses real agents, runner
 * execution and any public URL that is not this machine. Reads the env vars
 * directly because importing runner-exec here would be an import cycle.
 */
export function assertTrialConfig(): void {
    if (!isTrial()) return;
    const simulated = process.env['ATLAS_AI_ENABLED'] !== 'true';
    const local = (process.env['ATLAS_EXECUTION'] ?? '').trim().toLowerCase() === 'local';
    if (!simulated || !local || !isLoopbackUrl(process.env['ATLAS_PUBLIC_URL'])) {
        throw new Error(TRIAL_CONFIG_ERROR);
    }
}

/** The release (root package.json): /api/health, the OpenAPI doc, About and the runner package. */
export const ATLAS_VERSION = (
    JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }
).version;
