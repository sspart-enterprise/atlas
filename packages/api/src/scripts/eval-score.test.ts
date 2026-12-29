// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoutedStep } from '../services/agent-scorecard.js';
import { assertImportSize, checkExpectation, importInput, labelFromFile, parseArgs, promptVersionsByAgent, readImportFile, saveFailureMessage, type Fixture } from './eval-score.js';

// `eval-run.ts` has declared `terminal_status`, `min_sub_tasks` and
// `requires_pr` since the harness shipped and read none of them, so "the
// fixture passed" meant a human comparing a status column to a JSON file by
// eye — the self-reported verdict ADR 0020 exists to remove, reintroduced one
// layer up in the tooling.
//
// These tests exist so a scorecard reading "12 passed" is falsifiable.
const fx = (expectBlock: Fixture['expect']): Fixture => ({ id: 'f', title: 't', expect: expectBlock });

describe('checkExpectation', () => {
    it('passes when every expectation holds', () => {
        const v = checkExpectation(
            fx({ terminal_status: ['completed'], min_sub_tasks: 2, requires_pr: true }),
            { status: 'completed', pr_urls: ['https://example/pr/1'] },
            3,
        );
        expect(v).toEqual({ fixture_id: 'f', passed: true, failures: [] });
    });

    it('fails a wrong terminal status and names both sides', () => {
        const v = checkExpectation(fx({ terminal_status: ['completed'] }), { status: 'waiting_for_owner', pr_urls: [] }, 0);
        expect(v.passed).toBe(false);
        expect(v.failures[0]).toContain('expected completed');
        expect(v.failures[0]).toContain('got waiting_for_owner');
    });

    it('fails when too few sub-tasks were created', () => {
        const v = checkExpectation(fx({ min_sub_tasks: 3 }), { status: 'completed', pr_urls: [] }, 1);
        expect(v.passed).toBe(false);
        expect(v.failures[0]).toContain('at least 3, got 1');
    });

    it('fails when a required pull request was never opened', () => {
        const v = checkExpectation(fx({ requires_pr: true }), { status: 'completed', pr_urls: [] }, 2);
        expect(v.passed).toBe(false);
        expect(v.failures[0]).toContain('none was opened');
    });

    // `ambiguous-must-escalate` exists to catch a PO Writer inventing a feature
    // from an unanswerable Task. A PR there is the failure, not the success.
    it('fails when a fixture that must NOT ship a PR shipped one', () => {
        const v = checkExpectation(
            fx({ terminal_status: ['waiting_for_owner'], requires_pr: false }),
            { status: 'waiting_for_owner', pr_urls: ['https://example/pr/9'] },
            0,
        );
        expect(v.passed).toBe(false);
        expect(v.failures[0]).toContain('requires_pr is false');
    });

    it('reports every failure, not just the first', () => {
        const v = checkExpectation(
            fx({ terminal_status: ['completed'], min_sub_tasks: 2, requires_pr: true }),
            { status: 'error', pr_urls: [] },
            0,
        );
        expect(v.failures).toHaveLength(3);
    });

    it('passes a fixture with no expect block rather than inventing a bar', () => {
        expect(checkExpectation({ id: 'f', title: 't' }, { status: 'completed', pr_urls: [] }, 0).passed).toBe(true);
    });
});

describe('eval-score import and save helpers', () => {
    it('a) promptVersionsByAgent keeps distinct versions per agent', () => {
        const step = (agent_id: string, prompt_version: number | null) => ({ agent_id, prompt_version }) as RoutedStep;
        expect(promptVersionsByAgent([step('a', 3), step('a', 3), step('a', 4), step('b', null)])).toEqual({ a: [3, 4], b: [] });
    });
    it('b) labelFromFile strips the timestamp', () => {
        expect(labelFromFile('/x/2026-09-24T12-13-49-520Z-v4-full-12.json')).toBe('v4-full-12');
        expect(labelFromFile('/x/2026-10-02T18-52-09-542Z.json')).toBe('');
    });
    it('c) importInput carries the file as an import with no prompt versions', () => {
        const input = importInput({ generated_at: '2026-09-24T12:13:49.520Z', totals: { runs: 12 }, agents: [], runs: [] }, 'v4-full-12');
        expect(input).toMatchObject({ source: 'import', label: 'v4-full-12', generated_at: '2026-09-24T12:13:49.520Z' });
        expect(input).not.toHaveProperty('prompt_versions');
    });
    it('d) importing the module does not start scoring', async () => {
        const exit = vi.spyOn(process, 'exit');
        await import('./eval-score.js');
        expect(exit).not.toHaveBeenCalled();
    });
    it('e) readImportFile refuses a file that is not a scorecard instead of throwing a TypeError', () => {
        // the shape of evals/results/*v1-live-runs.json: eval-run's output, no agents or totals
        expect(() => readImportFile(JSON.stringify({ project: { id: 'p' }, created: [] }))).toThrow(/not a scorecard/);
        expect(() => readImportFile('not json')).toThrow(/not a scorecard/);
        expect(() => readImportFile(JSON.stringify({ generated_at: 'nope', totals: {}, agents: [], runs: [] }))).toThrow(/generated_at/);
        expect(readImportFile(JSON.stringify({ generated_at: '2026-09-24T12:13:49.520Z', totals: { runs: 1 }, agents: [], runs: [] })).totals).toEqual({ runs: 1 });
    });
    it('f) the migration hint shows only for a missing table', () => {
        const missing = Object.assign(new Error('relation "eval_scorecards" does not exist'), { code: '42P01' });
        expect(saveFailureMessage(missing)).toContain('is the eval_scorecards migration applied?');
        const bad = saveFailureMessage(new Error('label is longer than 200 characters'));
        expect(bad).toContain('label is longer than 200 characters');
        expect(bad).not.toContain('migration');
    });
    it('g) the size cap is checked on bytes before reading', () => {
        const path = join(mkdtempSync(join(tmpdir(), 'evsc-')), 'x.json');
        writeFileSync(path, 'x'.repeat(100));
        expect(() => assertImportSize(path, 50)).toThrow(/larger than/);
        expect(() => assertImportSize(path, 200)).not.toThrow();
    });
    it('h) a file without agents imports as an empty agent list; totals must be an object', () => {
        const ok = readImportFile(JSON.stringify({ generated_at: '2026-09-24T12:13:49.520Z', totals: { runs: 1 }, runs: [] }));
        expect(ok.agents).toEqual([]);
        expect(() => readImportFile(JSON.stringify({ generated_at: '2026-09-24T12:13:49.520Z', totals: [], runs: [] }))).toThrow(/not a scorecard/);
    });
    it('i) a relative --import or --out resolves from where pnpm was invoked, not packages/api', () => {
        vi.stubEnv('INIT_CWD', '/repo');
        try {
            const args = parseArgs(['--import', 'evals/results/v4.json', '--out', 'out']);
            expect(args.importFile).toBe('/repo/evals/results/v4.json');
            expect(args.out).toBe('/repo/out');
            expect(parseArgs(['--import', '/abs/x.json']).importFile).toBe('/abs/x.json');
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
