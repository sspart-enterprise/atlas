// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { mainPoolStats, type IPoolStats } from '../db/kysely-client.js';
import { runOutputRegistry } from './agent-runner.js';
import { lockPoolStats } from './cluster-lock.js';
import { replicaId } from './replica.js';
import { busStats } from './replica-bus.js';
import { gatewayCounts } from './runner-rpc.js';
import { streams } from './sse-streams.js';
import { viewerCount } from './terminal-relay.js';

export interface IProcessStats {
    replica_id: string;
    rss_bytes: number;
    heap_used_bytes: number;
    event_loop: { p50_ms: number; p99_ms: number; max_ms: number };
    db: IPoolStats;
    locks: IPoolStats;
    bus: { queue: number; notifies: number; connected: boolean };
    runner_sockets: number;
    pending_jobs: number;
    sse_streams: number;
    terminal_viewers: number;
    run_output_entries: number;
}

// One monitor per replica, enabled at import; each read resets it, so a sample covers the time since the previous read.
const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();

const ms = (ns: number): number => Math.round(ns / 1e4) / 100;

/** The field list is an allowlist: numbers and the random replica id only, never pid, host, versions, env or paths. */
export function readProcessStats(): IProcessStats {
    const mem = process.memoryUsage();
    // An empty histogram reports NaN percentiles and a huge min; no samples means 0.
    const has = loop.count > 0;
    const event_loop = has
        ? { p50_ms: ms(loop.percentile(50)), p99_ms: ms(loop.percentile(99)), max_ms: ms(loop.max) }
        : { p50_ms: 0, p99_ms: 0, max_ms: 0 };
    loop.reset();
    const gw = gatewayCounts();
    return {
        replica_id: replicaId(),
        rss_bytes: mem.rss,
        heap_used_bytes: mem.heapUsed,
        event_loop,
        db: mainPoolStats(),
        locks: lockPoolStats(),
        bus: busStats(),
        runner_sockets: gw.sockets,
        pending_jobs: gw.pending,
        sse_streams: streams.size,
        terminal_viewers: viewerCount(),
        run_output_entries: runOutputRegistry.size,
    };
}
