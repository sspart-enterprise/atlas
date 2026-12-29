// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getScorecard, listScorecards, saveScorecard, type SaveScorecardInput } from './eval-scorecards.js';
import type { AgentScore } from './agent-scorecard.js';
import { readCatalogLock } from '../marketplace/catalog-lock.js';
import { ATLAS_VERSION } from '../config.js';
import { closeTestDb, truncateAll } from '../../tests/_pg-db.js';

const agent = (id: string): AgentScore => ({ agent_id: id, steps: 4, dispatches: 6, pass_at_1: 2, loops: 2, escalations: 1, gate_catch: 1,
    cost_usd: 3.2, input_tokens: 10, output_tokens: 5, cache_read_tokens: 90, cache_creation_tokens: 0, wall_clock_s: 120,
    models: { 'claude-opus-4-7': 6 }, efforts: { high: 6 } });
const base: SaveScorecardInput = { label: 'v5', generated_at: '2026-11-10T10:00:00.000Z', source: 'score', scope: {},
    totals: { runs: 2, dispatches: 12, cost_usd: 6.4, wall_clock_s: 240, gate_results: 4, gate_failures: 1, gate_skipped: 1, fixtures_checked: 2, fixtures_failed: 1 },
    agents: [agent('agent-coder'), agent('agent-gone')],
    runs: [{ id: 'r1', item_id: 'ATL-1', status: 'completed', fixture: { fixture_id: 'docs-only', passed: true, failures: [] }, dispatches: 6, cost_usd: 3.2, wall_clock_s: 120, loop_count: 0, pr_urls: ['https://x/pr/1'], gates: [], park_reason: 'secret-ish prose' },
           { id: 'r2', item_id: 'ATL-2', status: 'waiting_for_owner', fixture: null, dispatches: 6, cost_usd: 3.2, wall_clock_s: 120, loop_count: 1, pr_urls: [], gates: [] }],
    prompt_versions: { 'agent-coder': [4, 3] } };

describe('eval scorecards', () => {
    beforeEach(async () => {
        await truncateAll();
    });
    afterAll(async () => {
        await closeTestDb();
    });

    it('a) stamps Atlas, catalog and measured versions per agent', async () => {
        const card = await getScorecard(await saveScorecard(base));
        expect(card?.atlas_version).toBe(ATLAS_VERSION);
        expect(card?.versions['agent-coder']).toEqual({ catalog_version: readCatalogLock()['agent-coder']?.version ?? null,
            catalog_hash: readCatalogLock()['agent-coder']?.hash ?? null, prompt_versions: [3, 4], models: ['claude-opus-4-7'], efforts: ['high'] });
        expect(card?.versions['agent-gone']).toMatchObject({ catalog_version: null, catalog_hash: null, prompt_versions: [] });
    });
    it('b) counts runs with a PR and drops fields the page does not show', async () => {
        const card = await getScorecard(await saveScorecard(base));
        expect(card?.totals.runs_with_pr).toBe(1);
        expect(JSON.stringify(card?.runs)).not.toContain('secret-ish prose');
        const none = await getScorecard(await saveScorecard({ ...base, label: 'no-pr', runs: [base.runs[1] as Record<string, unknown>] }));
        expect(none?.totals.runs_with_pr).toBe(0);
    });
    it('c) an import has no version stamp and nulls for totals its file lacks', async () => {
        const old = { runs: 3, dispatches: 38, cost_usd: 17.26, wall_clock_s: 4524, gate_results: 0, gate_failures: 0 };
        const { prompt_versions: _unused, ...noVersions } = base;
        const card = await getScorecard(await saveScorecard({ ...noVersions, label: 'baseline-pre-v1', source: 'import', totals: old }));
        expect(card).toMatchObject({ atlas_version: null, source: 'import' });
        expect(card?.totals).toMatchObject({ gate_skipped: null, fixtures_checked: null, fixtures_failed: null });
        expect(card?.versions['agent-coder']).toMatchObject({ catalog_version: null, models: ['claude-opus-4-7'] });
    });
    it('d) the same (generated_at, label) saves once', async () => {
        const id = await saveScorecard(base);
        expect(await saveScorecard(base)).toBe(id);
        expect(await listScorecards()).toHaveLength(1);
        expect(await getScorecard('not-a-uuid')).toBeNull();
    });
    it('e) lists newest first, without the agents and runs blobs', async () => {
        await saveScorecard(base);
        await saveScorecard({ ...base, label: 'later', generated_at: '2026-11-11T10:00:00.000Z' });
        const list = await listScorecards();
        expect(list.map((s) => s.label)).toEqual(['later', 'v5']);
        expect(list[0]).not.toHaveProperty('agents');
        expect(list[0]).not.toHaveProperty('runs');
    });
    it('f) rejects malformed input with an error naming the field, and tolerates missing models/efforts', async () => {
        await expect(saveScorecard({ ...base, runs: Array.from({ length: 5001 }, () => ({})) })).rejects.toThrow(/runs/);
        await expect(saveScorecard({ ...base, generated_at: 'nope' })).rejects.toThrow(/generated_at/);
        await expect(saveScorecard({ ...base, label: 'x'.repeat(201) })).rejects.toThrow(/label/);
        const bad = (v: unknown) => saveScorecard(v as SaveScorecardInput);
        await expect(bad(null)).rejects.toThrow('scorecard must be an object');
        await expect(bad({ ...base, runs: 'all' })).rejects.toThrow(/runs must be an array/);
        await expect(bad({ ...base, agents: Array.from({ length: 201 }, () => agent('a')) })).rejects.toThrow(/agents must be an array/);
        await expect(bad({ ...base, runs: [null] })).rejects.toThrow('runs must be objects');
        await expect(bad({ ...base, agents: [{ steps: 1 }] })).rejects.toThrow('agents must be objects with an agent_id');
        await expect(bad({ ...base, totals: null })).rejects.toThrow('totals must be an object');
        await expect(saveScorecard({ ...base, runs: [{ id: 'r', pr_urls: [1] }] })).rejects.toThrow(/pr_urls/);
        await expect(saveScorecard({ ...base, runs: [{ id: 'r', gates: ['x'] }] })).rejects.toThrow(/gates/);
        const bare = { agent_id: 'agent-coder' } as unknown as AgentScore;
        const id = await saveScorecard({ ...base, label: '  padded  ', agents: [bare], runs: [{ id: 'r', cost_usd: Infinity }] });
        const got = await getScorecard(id);
        expect(got?.label).toBe('padded');
        expect(got?.versions['agent-coder']?.models).toEqual([]);
        expect(got?.runs[0]?.cost_usd).toBe(0);
    });
    it('g) a malformed fixture and agent save and read back with types the page can render', async () => {
        const badAgent = { agent_id: 'agent-coder', steps: { x: 1 }, loops: '3', cost_usd: null, pass_at_1: 9, extra: 'x' } as unknown as AgentScore;
        const id = await saveScorecard({ ...base, label: 'bad', agents: [badAgent], runs: [
            { id: 'r1', fixture: { fixture_id: { a: 1 }, passed: 'yes', failures: 'not-an-array' }, gates: [{ script_id: { a: 1 }, verdict: 2 }] },
            { id: 'r2', fixture: 'nope' },
            { id: 'r3', fixture: { fixture_id: 'fx', passed: true, failures: [1, 'two'] } },
        ] });
        const got = await getScorecard(id);
        expect(got?.runs.map((r) => r.fixture)).toEqual([
            { fixture_id: '[object Object]', passed: false, failures: [] },
            null,
            { fixture_id: 'fx', passed: true, failures: ['1', 'two'] },
        ]);
        expect(got?.runs[0]?.gates).toEqual([{ script_id: '[object Object]', verdict: '2' }]);
        expect(got?.agents[0]).toEqual({ agent_id: 'agent-coder', steps: 0, dispatches: 0, loops: 0, escalations: 0, gate_catch: 0,
            cost_usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, wall_clock_s: 0 });
    });
});
