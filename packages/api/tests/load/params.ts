// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The load harness's knobs, read only by the harness (never by the server).
// Every value comes from a LOAD_* variable; `LOAD_SOAK=1` switches the
// defaults to the 2-hour soak. Refuses, before anything connects, a database
// another suite or the owner uses.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const API_DIR = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_DB = 'postgres://atlas:atlas@localhost:5500/atlas_test_load';

export interface ILoadParams {
    replicas: Array<1 | 2>;
    tasks: number;
    sse: number;
    terminals: number;
    agentMs: number;
    lines: number;
    jobMs: number;
    keysPerSec: number;
    apiRps: number;
    fanoutMs: number;
    burst: number;
    burstEveryMin: number;
    durationMin: number;
    warmupMin: number;
    sampleMs: number;
    soak: boolean;
    dbUrl: string;
    outDir: string;
    baseline: string | null;
}

/** An integer ≥ 1 (or ≥ 0 with `zeroOk`, where 0 switches that driver off). */
function int(env: NodeJS.ProcessEnv, name: string, fallback: number, zeroOk = false): number {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < (zeroOk ? 0 : 1)) throw new Error(`${name} must be an integer ${zeroOk ? '≥ 0' : '≥ 1'}, got "${raw}"`);
    return n;
}

function replicaList(env: NodeJS.ProcessEnv, soak: boolean): Array<1 | 2> {
    const raw = env['LOAD_REPLICAS'] ?? (soak ? '2' : '1,2');
    const list = raw.split(',').map((s) => s.trim());
    if (list.length === 0 || list.some((s) => s !== '1' && s !== '2')) throw new Error(`LOAD_REPLICAS must list 1 and/or 2, got "${raw}"`);
    return list.map((s) => (s === '1' ? 1 : 2));
}

/** The database name pg would open for `url`: a `?db=` / `?dbname=` query wins over the path, as in pg-connection-string. Null when it is not a URL. */
function dbNameOf(url: string): string | null {
    try {
        const u = new URL(url);
        return u.searchParams.get('db') ?? u.searchParams.get('dbname') ?? decodeURIComponent(u.pathname.replace(/^\//, ''));
    } catch {
        return null;
    }
}

/** Only a dedicated load database: its name holds both `_test` and `load`, and no other suite's URL names the same database. */
function loadDbUrl(env: NodeJS.ProcessEnv): string {
    const url = env['LOAD_DB_URL'] ?? DEFAULT_DB;
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        throw new Error(`LOAD_DB_URL is not a URL: "${url}"`);
    }
    if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') throw new Error(`LOAD_DB_URL must be a postgres:// URL, got "${u.protocol}"`);
    // pg-connection-string lets the query override the path's database and the host: refuse it rather than guess which one pg opens.
    if (['db', 'dbname', 'host'].some((k) => u.searchParams.has(k))) throw new Error('LOAD_DB_URL must name its host and database in the URL itself, not in the query');
    const name = dbNameOf(url) ?? '';
    if (!name.includes('_test') || !name.includes('load')) throw new Error(`LOAD_DB_URL database "${name}" must contain both "_test" and "load" (use atlas_test_load)`);
    for (const other of ['TEST_DATABASE_URL', 'RUNNER_E2E_DATABASE_URL']) {
        const raw = env[other];
        // By name, not by URL: localhost, 127.0.0.1 and another user can all reach the same server.
        if (raw && (raw === url || dbNameOf(raw) === name)) throw new Error(`LOAD_DB_URL names the same database as ${other} ("${name}"): the load harness needs its own database`);
    }
    return url;
}

export function readLoadParams(env: NodeJS.ProcessEnv): ILoadParams {
    const soak = env['LOAD_SOAK'] === '1';
    const tasks = int(env, 'LOAD_TASKS', soak ? 25 : 50);
    const baselineDefault = resolve(API_DIR, 'tests/load/baseline.json');
    return {
        replicas: replicaList(env, soak),
        tasks,
        sse: int(env, 'LOAD_SSE', soak ? 50 : 100, true),
        terminals: int(env, 'LOAD_TERMINALS', soak ? 5 : 10, true),
        agentMs: int(env, 'LOAD_AGENT_MS', 2000),
        lines: int(env, 'LOAD_LINES', 20),
        jobMs: int(env, 'LOAD_JOB_MS', 50),
        keysPerSec: int(env, 'LOAD_KEYS_PER_SEC', soak ? 2 : 5),
        apiRps: int(env, 'LOAD_API_RPS', soak ? 10 : 20, true),
        fanoutMs: int(env, 'LOAD_FANOUT_MS', soak ? 2000 : 1000, true),
        burst: int(env, 'LOAD_BURST', soak ? 10 : tasks, true),
        burstEveryMin: int(env, 'LOAD_BURST_EVERY_MIN', soak ? 15 : 0, true),
        durationMin: int(env, 'LOAD_DURATION_MIN', soak ? 120 : 5),
        warmupMin: int(env, 'LOAD_WARMUP_MIN', soak ? 10 : 1, true),
        sampleMs: int(env, 'LOAD_SAMPLE_MS', soak ? 10_000 : 2000),
        soak,
        dbUrl: loadDbUrl(env),
        outDir: resolve(API_DIR, env['LOAD_OUT'] ?? 'test-results/load'),
        baseline: env['LOAD_BASELINE'] ? resolve(API_DIR, env['LOAD_BASELINE']) : existsSync(baselineDefault) ? baselineDefault : null,
    };
}
