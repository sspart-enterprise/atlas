// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RunGateResults from './run-gate-results.js';

vi.mock('../routes/events.js', () => ({ broadcastSSE: vi.fn() }));
vi.mock('./run-gate-results.js', async (importOriginal) => {
    const real = await importOriginal<typeof RunGateResults>();
    return { ...real, listGateResultsForRun: vi.fn(real.listGateResultsForRun) };
});

import { runReceiptLines } from './run-receipt.js';
import { listGateResultsForRun, recordGateResult } from './run-gate-results.js';
import { appLog } from './app-log.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';

const EMPTY_GRAPH = JSON.stringify({ nodes: [], edges: [] });
const run = { id: 'wr1', item_id: 'ATL-1' };

async function seedRun(id: string, itemId: string, parent: string | null = null): Promise<void> {
    await testDb
        .insertInto('workflow_runs')
        .values({ id, workflow_id: 'w1', item_id: itemId, project_id: 'p1', status: 'running', graph_snapshot: EMPTY_GRAPH, parent_workflow_run_id: parent })
        .execute();
}

let seq = 0;
async function agentRun(input: { agent: string; item: string; cost: number | null; model?: string | null; status?: string }): Promise<void> {
    await testDb
        .insertInto('agent_runs')
        .values({
            id: `ar-${seq++}`,
            agent_id: input.agent,
            item_id: input.item,
            status: (input.status ?? 'completed') as 'completed',
            model: input.model ?? null,
            total_cost_usd: input.cost === null ? null : (String(input.cost) as unknown as number),
            completed_at: new Date().toISOString(),
        })
        .execute();
}

const receipt = async () => (await runReceiptLines(run)).join('\n');

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL');
    await insertAgent({ id: 'a-coder', name: 'Coder' });
    await insertAgent({ id: 'a-tester', name: 'Tester' });
    await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Task' });
    await insertItem({ id: 'ATL-2', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task', title: 'Sub' });
    await insertItem({ id: 'ATL-9', type: 'task', project_id: 'p1', title: 'Another Task' });
    await testDb.insertInto('workflows').values({ id: 'w1', project_id: 'p1', name: 'w1', input_kind: 'item' }).execute();
    await seedRun('wr1', 'ATL-1');
});

afterAll(async () => {
    await closeTestDb();
});

describe('runReceiptLines', () => {
    it('a) lists agents and models with run counts and cost, and the Task total', async () => {
        await agentRun({ agent: 'a-coder', item: 'ATL-1', cost: 0.7, model: 'claude-sonnet-4-5' });
        await agentRun({ agent: 'a-coder', item: 'ATL-1', cost: 0.5, model: 'claude-sonnet-4-5' });
        await agentRun({ agent: 'a-tester', item: 'ATL-2', cost: 0.3 });
        await agentRun({ agent: 'a-coder', item: 'ATL-9', cost: 9 }); // another Task
        const md = await receipt();
        expect(md).toContain('## Run receipt');
        expect(md).toContain('| Coder | claude-sonnet-4-5 | 2 | $1.20 |');
        expect(md).toContain('| Tester | default | 1 | $0.30 |');
        expect(md).toContain('**Total: $1.50** across 3 agent runs.');
        expect(md.indexOf('| Coder |')).toBeLessThan(md.indexOf('| Tester |'));
        expect(md).not.toContain('Checks:');
        expect(md).toContain('_Costs are this Task\'s finished agent runs when Atlas pushed; writing an agent\'s memory after a run is added later, in Atlas. Checks are from this run. Updated by Atlas each time it pushes to this pull request._');
    });

    it('b) the total is the finished runs the table shows: a failed step counts, a step in flight does not', async () => {
        await agentRun({ agent: 'a-coder', item: 'ATL-1', cost: 0.4, model: 'm' });
        await agentRun({ agent: 'a-coder', item: 'ATL-1', cost: 0.25, model: 'm', status: 'error' });
        await agentRun({ agent: 'a-coder', item: 'ATL-1', cost: 5, model: 'm', status: 'in_progress' });
        await agentRun({ agent: 'a-tester', item: 'ATL-2', cost: 0.1, model: 'm', status: 'cancelled' });
        const md = await receipt();
        expect(md).toContain('| Coder | m | 2 | $0.65 |');
        expect(md).toContain('| Tester | m | 1 | $0.10 |');
        expect(md).toContain('**Total: $0.75** across 3 agent runs.');
    });

    it('c) null costs print n/a and a deleted agent keeps its stamped name', async () => {
        await insertAgent({ id: 'a-rev', name: 'Reviewer' });
        await agentRun({ agent: 'a-rev', item: 'ATL-1', cost: null, model: 'gpt-5' });
        await testDb.deleteFrom('agents').where('id', '=', 'a-rev').execute();
        await agentRun({ agent: 'a-coder', item: 'ATL-1', cost: 0.2, model: 'm' });
        const md = await receipt();
        expect(md).toContain('| Reviewer | gpt-5 | 1 | n/a |');
        expect(md).toContain('**Total: $0.20** across 2 agent runs.');
        expect(md).not.toMatch(/NaN|\| \| /);
    });

    it('c2) a Task whose every run has no cost totals n/a', async () => {
        await agentRun({ agent: 'a-coder', item: 'ATL-1', cost: null, model: 'm' });
        expect(await receipt()).toContain('**Total: n/a** across 1 agent run.');
    });

    it('d) checks show the last verdict per command, from this run and its sub-task runs', async () => {
        await insertProjectRepo('p1', { id: 'repo-web', name: 'web' });
        await seedRun('wr2', 'ATL-2', 'wr1');
        await seedRun('wr-other', 'ATL-9');
        await recordGateResult({ workflow_run_id: 'wr1', script_id: 's1', command: 'pnpm test', verdict: 'fail' });
        await recordGateResult({ workflow_run_id: 'wr1', script_id: 's1', command: 'pnpm test', verdict: 'pass' });
        await recordGateResult({ workflow_run_id: 'wr2', script_id: 's2', command: 'pnpm lint', repo_id: 'repo-web', verdict: 'fail' });
        await recordGateResult({ workflow_run_id: 'wr-other', script_id: 's3', command: 'pnpm e2e', verdict: 'fail' });
        const md = await receipt();
        expect(md).toContain('Checks: 1 passed, 1 failed.');
        expect(md).toContain('- `pnpm test` — pass');
        expect(md).toContain('- `pnpm lint` (web) — fail');
        expect(md).not.toContain('pnpm e2e');
    });

    it('d2) a verdict that is neither pass nor fail is counted as other and printed as stored', async () => {
        await recordGateResult({ workflow_run_id: 'wr1', script_id: 'gate-visual', verdict: 'skipped' });
        await recordGateResult({ workflow_run_id: 'wr1', script_id: 's1', command: 'pnpm test', verdict: 'pass' });
        const md = await receipt();
        expect(md).toContain('Checks: 1 passed, 0 failed, 1 other.');
        expect(md).toContain('- `gate-visual` — skipped');
    });

    it('e) in-flight and agent-less: still a receipt', async () => {
        await agentRun({ agent: 'a-coder', item: 'ATL-1', cost: 1, model: 'm', status: 'in_progress' });
        await recordGateResult({ workflow_run_id: 'wr1', script_id: 's1', command: 'pnpm test', verdict: 'pass' });
        const md = await receipt();
        expect(md).toContain('No agent runs.');
        expect(md).not.toContain('| Agent |');
        expect(md).not.toContain('Total');
        expect(md).toContain('Checks: 1 passed, 0 failed.');
    });

    it('f) a project run (no Task) has no receipt', async () => {
        expect(await runReceiptLines({ id: run.id, item_id: null })).toEqual([]);
    });

    it('g) a query failure returns [] instead of throwing', async () => {
        const warn = vi.spyOn(appLog(), 'warn').mockImplementation(() => undefined);
        vi.mocked(listGateResultsForRun).mockRejectedValueOnce(new Error('db down'));
        await expect(runReceiptLines(run)).resolves.toEqual([]);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    it('h) a pipe in an agent name does not add a column, and a command cannot break out of its code span', async () => {
        await insertAgent({ id: 'a-pipe', name: 'Bad | Name' });
        await agentRun({ agent: 'a-pipe', item: 'ATL-1', cost: 0.1, model: 'x|y' });
        await recordGateResult({ workflow_run_id: 'wr1', script_id: 's1', command: `echo \`whoami\` ${'x'.repeat(200)}`, verdict: 'pass' });
        const md = await receipt();
        const tableLines = md.split('\n').filter((l) => l.startsWith('|'));
        expect(tableLines.length).toBeGreaterThan(2);
        for (const line of tableLines) expect(line.match(/(?<!\\)\|/g)).toHaveLength(5);
        const bullet = md.split('\n').find((l) => l.startsWith('- `'))!; // reason: the check above was recorded
        expect(bullet.match(/`/g)).toHaveLength(2);
        expect(bullet.length).toBeLessThan(100);
    });

    it('h2) a backslash before a pipe in a name cannot unescape it', async () => {
        await insertAgent({ id: 'a-slash', name: 'Back\\| slash \\' });
        await agentRun({ agent: 'a-slash', item: 'ATL-1', cost: 0.1, model: 'm\\' });
        const md = await receipt();
        const tableLines = md.split('\n').filter((l) => l.startsWith('|'));
        // A pipe is a column break when an even number of backslashes precede it.
        for (const line of tableLines) expect(line.match(/(?<!\\)(?:\\\\)*\|/g)).toHaveLength(5);
    });
});
