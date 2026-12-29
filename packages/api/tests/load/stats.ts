// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Bounded latency histograms, the soak RSS verdict, threshold evaluation and
// baseline drift. Pure: no I/O.
import type { IThreshold } from './thresholds.js';

export interface IHistSummary {
    count: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
}

const LOG_STEP = Math.log(1.02);
const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Log buckets on `1 + ms`, so a 2-hour soak stays a few hundred entries. A
 * bucket reports its upper edge (capped at the exact max): ≤ 2% error for
 * ms ≥ 50, up to about 4% below that.
 */
export class Histogram {
    private readonly buckets = new Map<number, number>();
    private n = 0;
    private top = 0;

    record(ms: number): void {
        const v = Math.max(0, ms);
        const i = Math.floor(Math.log1p(v) / LOG_STEP);
        this.buckets.set(i, (this.buckets.get(i) ?? 0) + 1);
        this.n++;
        if (v > this.top) this.top = v;
    }

    get count(): number {
        return this.n;
    }

    percentile(p: number): number {
        if (this.n === 0) return 0;
        const rank = Math.max(1, Math.ceil((p / 100) * this.n));
        let seen = 0;
        for (const i of [...this.buckets.keys()].sort((a, b) => a - b)) {
            seen += this.buckets.get(i) as number;
            if (seen >= rank) return Math.min(this.top, Math.expm1((i + 1) * LOG_STEP));
        }
        return this.top;
    }

    summary(): IHistSummary {
        return { count: this.n, p50: round1(this.percentile(50)), p95: round1(this.percentile(95)), p99: round1(this.percentile(99)), max: round1(this.top) };
    }

    merge(other: Histogram): void {
        for (const [i, c] of other.buckets) this.buckets.set(i, (this.buckets.get(i) ?? 0) + c);
        this.n += other.n;
        if (other.top > this.top) this.top = other.top;
    }
}

function median(xs: number[]): number {
    const s = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

/**
 * S1: medians of consecutive `windowMs` windows after `startMs + warmupMs`
 * (all times in ms); pass when every window ≤ (1 + limit) × the first. A
 * trailing partial window counts with the samples it has.
 */
export function rssVerdict(
    samples: Array<{ t: number; rss: number }>,
    startMs: number,
    warmupMs: number,
    windowMs: number,
    limit: number,
): { pass: boolean; baseline: number; worst: number; windows: number[] } {
    const from = startMs + warmupMs;
    const groups = new Map<number, number[]>();
    for (const s of samples) {
        if (s.t < from) continue;
        const k = Math.floor((s.t - from) / windowMs);
        const g = groups.get(k);
        if (g) g.push(s.rss);
        else groups.set(k, [s.rss]);
    }
    const windows = [...groups.keys()].sort((a, b) => a - b).map((k) => median(groups.get(k) as number[]));
    const baseline = windows[0] ?? 0;
    const worst = windows.length ? Math.max(...windows) : 0;
    return { pass: windows.length > 0 && windows.every((w) => w <= (1 + limit) * baseline), baseline, worst, windows };
}

export interface IThresholdResult {
    id: string;
    metric: string;
    value: number | null;
    limit: number;
    pass: boolean | null;
}

/** Every concrete path `metric` names: `*` expands over an array's indexes or an object's keys. */
function resolvePaths(root: unknown, parts: string[], prefix: string[] = []): Array<{ path: string; value: unknown }> {
    if (parts.length === 0) return [{ path: prefix.join('.'), value: root }];
    const [head, ...rest] = parts as [string, ...string[]];
    if (root === null || typeof root !== 'object') return [];
    const obj = root as Record<string, unknown>;
    if (head === '*') return Object.keys(obj).flatMap((k) => resolvePaths(obj[k], rest, [...prefix, k]));
    return head in obj ? resolvePaths(obj[head], rest, [...prefix, head]) : [];
}

function check(op: IThreshold['op'], v: number, limit: number): boolean {
    return op === '<=' ? v <= limit : op === '>=' ? v >= limit : v === limit;
}

/** One result per concrete metric (a `*` path gives one per replica); `null` when the metric is absent. */
export function evaluate(metrics: Record<string, unknown>, thresholds: readonly IThreshold[]): IThresholdResult[] {
    return thresholds.flatMap((t) => {
        const found = resolvePaths(metrics, t.metric.split('.'));
        if (found.length === 0) return [{ id: t.id, metric: t.metric, value: null, limit: t.limit, pass: null }];
        return found.map(({ path, value }) => {
            const v = typeof value === 'number' && Number.isFinite(value) ? value : null;
            return { id: t.id, metric: path, value: v, limit: t.limit, pass: v === null ? null : check(t.op, v, t.limit) };
        });
    });
}

/** `invalid` when the harness itself saturated (T12), else `fail` on any failed threshold. */
export function verdict(results: IThresholdResult[]): 'pass' | 'fail' | 'invalid' {
    if (results.some((r) => r.id === 'T12' && r.pass === false)) return 'invalid';
    return results.some((r) => r.pass === false) ? 'fail' : 'pass';
}

const DRIFT_METRICS = ['runs_per_min', 'dispatch_ms.p95', 'sse_cross_ms.p95', 'api_ms.p95'];

function numAt(root: Record<string, unknown>, path: string): number | null {
    const v = resolvePaths(root, path.split('.'))[0]?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** The four run-to-run drift metrics against a committed baseline; a metric missing on either side is skipped. */
export function baselineDrift(
    current: Record<string, unknown>,
    baseline: Record<string, unknown>,
    tolerance = 0.2,
): Array<{ metric: string; current: number; baseline: number; within: boolean }> {
    return DRIFT_METRICS.flatMap((metric) => {
        const c = numAt(current, metric);
        const b = numAt(baseline, metric);
        if (c === null || b === null) return [];
        return [{ metric, current: c, baseline: b, within: Math.abs(c - b) <= tolerance * b }];
    });
}

function hist(m: Map<string, Histogram>, name: string): Histogram {
    let h = m.get(name);
    if (!h) m.set(name, (h = new Histogram()));
    return h;
}

/**
 * Named latency histograms and counters: the whole run (samples at or after
 * `from`, the end of warm-up) and the current minute (every sample). Bounded:
 * histograms are buckets, counters are numbers.
 */
export class Book {
    from = Number.POSITIVE_INFINITY;
    private readonly total = new Map<string, Histogram>();
    private minute = new Map<string, Histogram>();
    private minuteCounts = new Map<string, number>();

    record(name: string, ms: number, at = Date.now()): void {
        hist(this.minute, name).record(ms);
        if (at >= this.from) hist(this.total, name).record(ms);
    }

    count(name: string, n = 1): void {
        this.minuteCounts.set(name, (this.minuteCounts.get(name) ?? 0) + n);
    }

    hist(name: string): Histogram {
        return hist(this.total, name);
    }

    /** This minute's summaries and counts; the next minute starts empty. */
    takeMinute(): { hist: Record<string, IHistSummary>; counts: Record<string, number> } {
        const out = {
            hist: Object.fromEntries([...this.minute].map(([k, h]) => [k, h.summary()])),
            counts: Object.fromEntries(this.minuteCounts),
        };
        this.minute = new Map();
        this.minuteCounts = new Map();
        return out;
    }
}
