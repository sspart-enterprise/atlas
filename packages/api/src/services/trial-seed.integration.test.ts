import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { TEST_USER_ID, ensureTestSession } from '../../tests/_auth.js';
import { runSeed } from '../db/seed.js';
import { seedTrial } from './trial-seed.js';

vi.mock('./license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// Nothing is mocked: real git, the real engine and the simulated agents, as a
// trial runs them. One seed is shared by every test, because each seed starts a
// real run and a second one would race the next test's TRUNCATE.
const saved = {
    exec: process.env['ATLAS_EXECUTION'],
    ai: process.env['ATLAS_AI_ENABLED'],
    ws: process.env['ATLAS_WORKSPACE_PATH'],
};
const workspace = mkdtempSync(join(tmpdir(), 'atlas-trial-seed-'));

beforeAll(async () => {
    process.env['ATLAS_EXECUTION'] = 'local';
    delete process.env['ATLAS_AI_ENABLED'];
    process.env['ATLAS_WORKSPACE_PATH'] = workspace;
    await truncateAll();
    // Boot syncs the agent catalog the template installs from.
    await runSeed();
    await ensureTestSession('admin');
    await seedTrial(TEST_USER_ID.admin);
});

afterAll(async () => {
    await vi.waitFor(async () => {
        const live = await testDb.selectFrom('workflow_runs').select('id').where('status', 'in', ['running', 'waiting_for_owner']).execute();
        expect(live).toEqual([]);
    }, { timeout: 60_000, interval: 500 });
    for (const [k, v] of [['ATLAS_EXECUTION', saved.exec], ['ATLAS_AI_ENABLED', saved.ai], ['ATLAS_WORKSPACE_PATH', saved.ws]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    rmSync(workspace, { recursive: true, force: true });
    await closeTestDb();
}, 90_000);

describe('seedTrial', () => {
    it('a) seeds one project with a real local repo', async () => {
        const project = await testDb.selectFrom('projects').selectAll().executeTakeFirstOrThrow();
        expect(project).toMatchObject({ name: 'Trial project', issue_key_prefix: 'TRY' });
        const repo = await testDb.selectFrom('project_repos').selectAll().executeTakeFirstOrThrow();
        expect(repo).toMatchObject({ git_url: '', default_branch: 'main', clone_status: 'ready' });
        expect(repo.git_path.startsWith(join(workspace, 'trial'))).toBe(true);
        expect(execFileSync('git', ['-C', repo.git_path, 'log', '--oneline', 'origin/main']).toString().trim().split('\n')).toHaveLength(1);
        expect(existsSync(join(repo.git_path, 'sum.test.js'))).toBe(true);
    });

    it('b) the workflow is Quick change with a real test command and no push or PR', async () => {
        const wf = await testDb.selectFrom('workflows').selectAll().where('input_kind', '=', 'item').executeTakeFirstOrThrow();
        expect(wf).toMatchObject({ name: 'Quick change', push_code: false, raises_pr: false, status: 'active' });
        const graph = typeof wf.graph === 'string' ? JSON.parse(wf.graph) : wf.graph;
        expect(graph.nodes.find((n: { id: string }) => n.id === 'check-tests').command).toBe('node --test');
    });

    it('c) three Tasks owned by the admin, the first one queued, all Ready', async () => {
        const tasks = await testDb
            .selectFrom('items')
            .select(['title', 'owner_user_id', 'workflow_id', 'status'])
            .where('type', '=', 'task')
            .orderBy('created_at')
            .orderBy('id')
            .execute();
        expect(tasks.map((t) => t.title)).toEqual(['Add a subtract function', 'Reject non-numeric input', 'Document the module in the README']);
        expect(tasks.every((t) => t.owner_user_id === TEST_USER_ID.admin)).toBe(true);
        expect(tasks.map((t) => t.workflow_id !== null)).toEqual([true, false, false]);
        expect(tasks.slice(1).map((t) => t.status)).toEqual(['ready', 'ready']);
    });

    it('d) the queued Task runs to Done with simulated agents and a green Tests step', async () => {
        await vi.waitFor(async () => {
            const run = await testDb.selectFrom('workflow_runs').select(['status', 'park_reason']).executeTakeFirstOrThrow();
            expect(run).toMatchObject({ status: 'completed' });
        }, { timeout: 60_000, interval: 500 });
        const first = await testDb.selectFrom('items').select('status').where('title', '=', 'Add a subtract function').executeTakeFirstOrThrow();
        // No PR to wait on, so the engine closes the Task (workflow-engine `finalStatus`).
        expect(first.status).toBe('done');
        const runs = await testDb.selectFrom('agent_runs').select(['agent_id', 'output_text']).execute();
        expect(runs.length).toBeGreaterThanOrEqual(2);
        expect(runs.every((r) => r.output_text?.startsWith('[SIMULATED'))).toBe(true);
        // The Tests step ran `node --test` and took its pass edge: the fixer after its fail edge never ran.
        const agents = runs.map((r) => r.agent_id);
        expect(agents).toContain('agent-code-reviewer');
        expect(agents).not.toContain('agent-coverage-fixer');
        const gates = await testDb.selectFrom('run_gate_results').select(['command', 'verdict']).execute();
        expect(gates).toEqual([{ command: 'node --test', verdict: 'pass' }]);
    }, 90_000);

    it('e) a second call adds nothing', async () => {
        await seedTrial(TEST_USER_ID.admin);
        await seedTrial(TEST_USER_ID.admin);
        expect(await testDb.selectFrom('projects').selectAll().execute()).toHaveLength(1);
        expect(await testDb.selectFrom('items').selectAll().where('type', '=', 'task').execute()).toHaveLength(3);
        expect(await testDb.selectFrom('workflows').selectAll().where('input_kind', '=', 'item').execute()).toHaveLength(1);
    });
});
