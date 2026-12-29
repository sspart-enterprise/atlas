// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as appLogModule from './app-log.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { listRunEvents } from './workflow-run-events.js';
import { insertProject } from '../../tests/_items.js';
import { labelPrefix, loadRunVars, mergeRunVars, varsEnv } from './workflow-vars.js';

async function seedRun(vars: Record<string, string> = {}): Promise<string> {
    await insertProject('p1', 'ATL');
    await testDb
        .insertInto('workflows')
        .values({ id: 'wf', project_id: 'p1', name: 'wf', graph: JSON.stringify({ nodes: [], edges: [] }), input_kind: 'item', trigger: 'manual' } as never)
        .execute();
    await testDb
        .insertInto('workflow_runs')
        .values({ id: 'wr-vars', workflow_id: 'wf', project_id: 'p1', status: 'running', graph_snapshot: '{}', vars: JSON.stringify(vars) } as never)
        .execute();
    return 'wr-vars';
}

beforeEach(truncateAll);
afterAll(closeTestDb);

describe('varsEnv', () => {
    it('maps names to ATLAS_VAR_ upper-cased with dots as underscores', () => {
        expect(varsEnv({ 'build.status': '200', tf: 'x' })).toEqual({ ATLAS_VAR_BUILD_STATUS: '200', ATLAS_VAR_TF: 'x' });
    });
});

describe('mergeRunVars', () => {
    it('merges entries, prefixes them, and returns the new vars', async () => {
        const id = await seedRun({ a: '1' });
        const out = await mergeRunVars(id, { tf: 'net10.0' }, { prefix: 'probe', alsoUnprefixed: true });
        expect(out).toEqual({ a: '1', 'probe.tf': 'net10.0', tf: 'net10.0' });
        expect(await loadRunVars(id)).toEqual(out);
    });

    it('writes only the prefixed name when alsoUnprefixed is off, and the bare name with no prefix', async () => {
        const id = await seedRun();
        expect(await mergeRunVars(id, { k: 'v' }, { prefix: 'p' })).toEqual({ 'p.k': 'v' });
        expect(await mergeRunVars(id, { z: '1' })).toEqual({ 'p.k': 'v', z: '1' });
    });

    it('drops names that are not valid variable names and truncates long values', async () => {
        const id = await seedRun();
        const out = await mergeRunVars(id, { 'bad name': 'x', ok: 'y'.repeat(5000) });
        expect(Object.keys(out)).toEqual(['ok']);
        expect(out['ok']).toHaveLength(4096);
    });

    it('keeps at most 256 keys per run; existing keys can still be overwritten', async () => {
        const start = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`k${i}`, 'x']));
        const id = await seedRun(start);
        const add = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`n${i}`, 'y']));
        const out = await mergeRunVars(id, { ...add, k0: 'new' });
        expect(Object.keys(out)).toHaveLength(256);
        expect(out['k0']).toBe('new');
    });

    it('returns {} for an unknown run', async () => {
        expect(await mergeRunVars('nope', { a: '1' })).toEqual({});
        expect(await loadRunVars('nope')).toEqual({});
    });

    it('does nothing for an empty entry set', async () => {
        const id = await seedRun({ a: '1' });
        expect(await mergeRunVars(id, {})).toEqual({ a: '1' });
    });
});

describe('cap event and label prefix', () => {
    it('records a vars_capped run event naming the dropped keys', async () => {
        const id = await seedRun(Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`k${i}`, 'x'])));
        await mergeRunVars(id, { extra: '1' });
        const ev = await testDb.selectFrom('workflow_run_events').select(['kind', 'reason', 'node_id', 'park_kind', 'item_id']).where('workflow_run_id', '=', id).execute();
        expect(ev).toEqual([{ kind: 'vars_capped', reason: 'Run variable cap (256) reached; dropped: extra', node_id: null, park_kind: null, item_id: null }]);
        // The park / resume timeline leaves it out.
        expect(await listRunEvents(id)).toEqual([]);
    });

    it('logs the cap with how many names it dropped', async () => {
        const warn = vi.fn();
        const spy = vi.spyOn(appLogModule, 'appLog').mockReturnValue({ warn } as never);
        try {
            const id = await seedRun(Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`k${i}`, 'x'])));
            await mergeRunVars(id, { extra: '1' });
            await mergeRunVars(id, { a: '1', b: '2' });
            expect(warn.mock.calls.map((c) => c[1])).toEqual([
                '[workflow] run variable cap (256) reached; 1 name dropped',
                '[workflow] run variable cap (256) reached; 2 names dropped',
            ]);
            expect(warn.mock.calls[0]?.[0]).toEqual({ runId: id, dropped: 1 });
        } finally {
            spy.mockRestore();
        }
    });

    it('normalizes labels into prefixes', () => {
        expect(labelPrefix('build & test')).toBe('build___test');
        expect(labelPrefix('1st')).toBe('_1st');
        expect(labelPrefix('ok_1')).toBe('ok_1');
    });
});
