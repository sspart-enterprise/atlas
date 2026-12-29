// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The Wave 9 hypotheses, written down before measuring. Each `claim` quotes
// its source; a failed threshold is a finding, never a silent edit: changing a
// limit needs a one-line reason in the results' `notes` and the readiness doc.
// `metric` is a dotted path into `summary.json`'s `metrics`; `*` means every
// replica (or every element) must pass.

export interface IThreshold {
    id: string;
    claim: string;
    metric: string;
    op: '<=' | '>=' | '==';
    limit: number;
}

const T5 = 'One NOTIFY per `agent_output` line is the live-output ceiling (ADR 0041:77)';
const T7 = 'The bus send chain is unbounded (ADR 0041:77, `replica-bus.ts:75`)';
const T10 = 'Replicas stay responsive';
const T11 = 'Nothing is lost';
const S2 = 'Soak: in-memory registries drain (AGENTS.md:114 replica-state rule)';
const S3 = 'Soak: "No `runner_jobs` or `cli_sessions` rows left non-terminal; no run stuck" (spec)';
const S4 = 'Soak: "Zero lost SSE events per client sequence" (spec)';

export const THRESHOLDS: readonly IThreshold[] = [
    { id: 'T1', claim: '"Each replica holds up to 19 Postgres connections (main 10, lock 8, bus 1)" (ADR 0041:80)', metric: 'replicas.*.conns_max', op: '<=', limit: 19 },
    { id: 'T2', claim: 'Main pool `max: 10` is enough (spec suspect, `db/kysely-client.ts:13`)', metric: 'replicas.*.db_waiting_p95', op: '==', limit: 0 },
    { id: 'T3', claim: 'API stays interactive under load (`perf-stats.ts:47` slow threshold 250 ms)', metric: 'api_ms.p95', op: '<=', limit: 250 },
    { id: 'T3', claim: 'API stays interactive under load (`perf-stats.ts:47` slow threshold 250 ms)', metric: 'api_ms.p99', op: '<=', limit: 1000 },
    { id: 'T4', claim: 'Dispatch "can queue behind git operations… cannot deadlock" on the shared lock pool of 8 (ADR 0041:25, :90)', metric: 'dispatch_ms.p95', op: '<=', limit: 5000 },
    { id: 'T4', claim: 'Dispatch "can queue behind git operations… cannot deadlock" on the shared lock pool of 8 (ADR 0041:25, :90)', metric: 'dispatch_ms.p99', op: '<=', limit: 15_000 },
    { id: 'T4', claim: 'Dispatch "can queue behind git operations… cannot deadlock" on the shared lock pool of 8 (ADR 0041:25, :90)', metric: 'soak.db_end.runs_stuck', op: '==', limit: 0 },
    { id: 'T5', claim: T5, metric: 'sse_same_ms.p95', op: '<=', limit: 200 },
    { id: 'T5', claim: T5, metric: 'sse_cross_ms.p95', op: '<=', limit: 500 },
    { id: 'T5', claim: T5, metric: 'sse_cross_ms.p99', op: '<=', limit: 2000 },
    { id: 'T6', claim: 'One NOTIFY per PTY frame (ADR 0041:28 decision 9)', metric: 'term_cross_ms.p95', op: '<=', limit: 250 },
    { id: 'T7', claim: T7, metric: 'replicas.*.bus_queue_max', op: '<=', limit: 1000 },
    { id: 'T7', claim: T7, metric: 'replicas.*.bus_queue_end', op: '==', limit: 0 },
    { id: 'T8', claim: "NOTIFY volume fits Postgres's queue", metric: 'cluster.notify_queue_usage_max', op: '<=', limit: 0.01 },
    { id: 'T9', claim: 'Active-active adds a replica without costing throughput (ADR 0041:20 decision 1)', metric: 'ratio.runs_per_min_2_over_1', op: '>=', limit: 0.9 },
    { id: 'T10', claim: T10, metric: 'replicas.*.el_p99_max_ms', op: '<=', limit: 100 },
    { id: 'T10', claim: T10, metric: 'replicas.*.el_max_ms', op: '<=', limit: 1000 },
    { id: 'T11', claim: T11, metric: 'runs_failed', op: '==', limit: 0 },
    // A park (waiting_for_owner) under load is a failure too (pre-flight F3).
    { id: 'T11', claim: T11, metric: 'runs_parked', op: '==', limit: 0 },
    { id: 'T11', claim: T11, metric: 'sse_lost', op: '==', limit: 0 },
    { id: 'T11', claim: T11, metric: 'notify_lost', op: '==', limit: 0 },
    { id: 'T11', claim: T11, metric: 'term_lost', op: '==', limit: 0 },
    { id: 'T12', claim: 'The run is valid', metric: 'harness.el_p99_ms', op: '<=', limit: 50 },
    { id: 'T13', claim: 'Headroom', metric: 'cluster.conns_over_max', op: '<=', limit: 0.8 },
    { id: 'S1', claim: 'Soak: "RSS stays within 10% after warm-up" (spec)', metric: 'soak.rss.*.ratio', op: '<=', limit: 1.1 },
    { id: 'S2', claim: S2, metric: 'soak.leaks.*.pending_jobs', op: '==', limit: 0 },
    { id: 'S2', claim: S2, metric: 'soak.leaks.*.run_output_entries', op: '==', limit: 0 },
    { id: 'S2', claim: S2, metric: 'soak.leaks.*.bus_queue', op: '==', limit: 0 },
    { id: 'S2', claim: S2, metric: 'soak.leaks.*.sse_streams', op: '==', limit: 0 },
    { id: 'S2', claim: S2, metric: 'soak.leaks.*.terminal_viewers', op: '==', limit: 0 },
    { id: 'S3', claim: S3, metric: 'soak.db_end.runner_jobs_open', op: '==', limit: 0 },
    { id: 'S3', claim: S3, metric: 'soak.db_end.cli_sessions_open', op: '==', limit: 0 },
    { id: 'S3', claim: S3, metric: 'soak.db_end.runs_stuck', op: '==', limit: 0 },
    { id: 'S3', claim: S3, metric: 'soak.db_end.agent_runs_open', op: '==', limit: 0 },
    { id: 'S4', claim: S4, metric: 'sse_lost', op: '==', limit: 0 },
    { id: 'S4', claim: S4, metric: 'runner_reconnects', op: '==', limit: 0 },
];
