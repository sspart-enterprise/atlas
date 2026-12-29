// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { readProcessStats } from '../services/process-stats.js';
import { readStats } from '../services/perf-stats.js';

// W4 — dev-only perf snapshot endpoint.
//
// GET /api/_perf/routes → JSON array of {method, route, count, p50_ms,
// p95_ms, p99_ms, max_ms, last_status, last_seen_at}, slowest first.
//
// Org admins only (`org_admin` in authz-routes.ts). The data is
// per-process in-memory only, resets on server restart.
//
// Not intended for production observability — this is a lightweight
// dev-time waterfall the UI can render on a debug tab. Prod should
// scrape the `atlas:perf:request` structured log stream instead.

export async function perfRoutes(app: App) {
    app.get('/api/_perf/routes', async (_req, reply) => {
        return reply.send(readStats());
    });

    // Per-replica numbers for load and soak runs; org admins only. Each read resets the
    // event-loop histogram, so two pollers split the interval.
    app.get('/api/_perf/process', async (_req, reply) => {
        return reply.send(readProcessStats());
    });
}
