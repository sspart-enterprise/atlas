// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The load harness's pure parts (Wave 9): parameters and their DB guard, the
// histogram, the soak RSS verdict, threshold evaluation and baseline drift.
import { describe, expect, it } from 'vitest';
import { assertNotDevPort } from '../runner-e2e/_replicas.js';
import { readLoadParams } from './params.js';
import { Book, Histogram, baselineDrift, evaluate, rssVerdict, verdict } from './stats.js';
import { THRESHOLDS } from './thresholds.js';

const pg = (db: string) => `postgres://atlas:atlas@localhost:5500/${db}`;

describe('readLoadParams', () => {
    it('defaults', () => {
        expect(readLoadParams({})).toMatchObject({ tasks: 50, sse: 100, terminals: 10, replicas: [1, 2], soak: false });
        expect(readLoadParams({}).dbUrl).toMatch(/\/atlas_test_load$/);
    });

    it('soak defaults', () => {
        expect(readLoadParams({ LOAD_SOAK: '1' })).toMatchObject({ durationMin: 120, warmupMin: 10, tasks: 25, replicas: [2], burstEveryMin: 15 });
    });

    it('refuses a shared database', () => {
        for (const db of ['atlas', 'atlas_test', 'atlas_e2e', 'atlas_test_runnere2e']) expect(() => readLoadParams({ LOAD_DB_URL: pg(db) })).toThrow(/LOAD_DB_URL/);
        const own = pg('atlas_test_load');
        expect(() => readLoadParams({ LOAD_DB_URL: own, TEST_DATABASE_URL: own })).toThrow(/TEST_DATABASE_URL/);
        // By parsed name, not string: another host spelling of the same database is refused too (F21).
        expect(() => readLoadParams({ LOAD_DB_URL: own, RUNNER_E2E_DATABASE_URL: 'postgres://x@127.0.0.1:5500/atlas_test_load' })).toThrow(/RUNNER_E2E_DATABASE_URL/);
        expect(() => readLoadParams({ LOAD_DB_URL: `${own}?db=atlas` })).toThrow(/LOAD_DB_URL/);
    });

    it('refuses bad numbers', () => {
        expect(() => readLoadParams({ LOAD_TASKS: '0' })).toThrow(/LOAD_TASKS/);
        expect(() => readLoadParams({ LOAD_REPLICAS: '3' })).toThrow(/LOAD_REPLICAS/);
        expect(readLoadParams({ LOAD_SSE: '0' }).sse).toBe(0);
    });
});

it('assertNotDevPort refuses the dev and suite ports', () => {
    for (const port of [4100, 4101, 4500, 5500, 6001, 18091]) expect(() => assertNotDevPort(port)).toThrow(/refusing port/);
    expect(assertNotDevPort(51234)).toBe(51234);
});

describe('Histogram', () => {
    it('percentiles within 2% and a merge equal to one histogram of all', () => {
        const all = new Histogram();
        const lo = new Histogram();
        const hi = new Histogram();
        for (let ms = 1; ms <= 1000; ms++) {
            all.record(ms);
            (ms <= 500 ? lo : hi).record(ms);
        }
        const s = all.summary();
        expect(s.count).toBe(1000);
        expect(s.max).toBe(1000);
        expect(Math.abs(s.p50 - 500) / 500).toBeLessThanOrEqual(0.02);
        expect(Math.abs(s.p99 - 990) / 990).toBeLessThanOrEqual(0.02);
        lo.merge(hi);
        expect(lo.summary()).toEqual(s);
    });
});

describe('rssVerdict', () => {
    const minute = 60_000;
    const series = (mb: (i: number) => number) => Array.from({ length: 40 }, (_, i) => ({ t: i * minute, rss: mb(i) * 1e6 }));

    it('flat after warm-up passes; a ramp to 115 MB fails; warm-up samples are ignored', () => {
        // Warm-up (first 10 min) at 300 MB would fail a check that counted it.
        expect(rssVerdict(series((i) => (i < 10 ? 300 : 100)), 0, 10 * minute, 5 * minute, 0.1).pass).toBe(true);
        const ramp = rssVerdict(series((i) => (i < 10 ? 100 : 100 + (15 * (i - 10)) / 29)), 0, 10 * minute, 5 * minute, 0.1);
        expect(ramp.pass).toBe(false);
        expect(ramp.worst).toBeGreaterThan(110e6);
        expect(ramp.worst).toBeLessThanOrEqual(115e6);
    });
});

describe('evaluate and verdict', () => {
    it('one T1 result per replica; a missing metric reads null; a lagging harness makes the run invalid', () => {
        const metrics = { replicas: [{ conns_max: 19 }, { conns_max: 20 }], harness: { el_p99_ms: 80 } };
        const t1 = evaluate(metrics, THRESHOLDS.filter((t) => t.id === 'T1'));
        expect(t1.map((r) => [r.metric, r.pass])).toEqual([
            ['replicas.0.conns_max', true],
            ['replicas.1.conns_max', false],
        ]);
        expect(evaluate(metrics, THRESHOLDS.filter((t) => t.id === 'T9'))).toEqual([expect.objectContaining({ value: null, pass: null })]);
        const all = evaluate(metrics, THRESHOLDS);
        expect(verdict(all)).toBe('invalid');
        expect(verdict(evaluate({ replicas: [{ conns_max: 20 }] }, THRESHOLDS))).toBe('fail');
    });
});

it('baselineDrift: 15% is within, 25% is not, a metric missing on either side is skipped', () => {
    expect(baselineDrift({ runs_per_min: 115 }, { runs_per_min: 100 })).toEqual([{ metric: 'runs_per_min', current: 115, baseline: 100, within: true }]);
    expect(baselineDrift({ runs_per_min: 125 }, { runs_per_min: 100 })[0]?.within).toBe(false);
    expect(baselineDrift({ runs_per_min: 100, api_ms: { p95: 10 } }, { runs_per_min: 100 })).toHaveLength(1);
});

it('Book: a sample before `from` lands in the minute but not the total; takeMinute resets', () => {
    const b = new Book();
    b.from = 1000;
    b.record('x', 5, 500);
    b.record('x', 7, 1500);
    b.count('n');
    expect(b.hist('x').count).toBe(1);
    expect(b.takeMinute()).toMatchObject({ hist: { x: { count: 2 } }, counts: { n: 1 } });
    expect(b.takeMinute()).toEqual({ hist: {}, counts: {} });
});
