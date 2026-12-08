import { afterAll, beforeEach, describe, expect, it } from 'vitest';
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
        const ev = await testDb.selectFrom('workflow_run_events').select(['kind', 'reason']).where('workflow_run_id', '=', id).execute();
        expect(ev).toHaveLength(1);
        expect(ev[0]).toMatchObject({ kind: 'vars_capped' });
        expect(ev[0]!.reason).toContain('extra');
        expect(await listRunEvents(id)).toBeDefined();
    });

    it('normalizes labels into prefixes', () => {
        expect(labelPrefix('build & test')).toBe('build___test');
        expect(labelPrefix('1st')).toBe('_1st');
        expect(labelPrefix('ok_1')).toBe('ok_1');
    });
});
