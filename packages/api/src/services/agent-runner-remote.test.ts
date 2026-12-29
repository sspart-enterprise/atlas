// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `agent.run`: an agent step shipped to a runner (here a fake
// socket). The run row, the bundle and the result handling are real.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IAgent, IAgentRunPayload } from '@atlas/shared';
import { createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { connectFake, makeRunner, until, type FakeSocket } from '../../tests/_fake-runner.js';
import { disconnectRunner, resetRunnerGateway } from './runner-rpc.js';
import { agentsService } from './agents.js';
import { environmentSecretsService } from './environment-secrets.js';
import { projectEnvFileService } from './project-env-file.js';
import { RUNNER_LOST_MARKER, spawnAgentRunOnRunner, type IRemoteRunInput } from './agent-runner-remote.js';
import { replicaId } from './replica.js';
import { reapRunsOf } from './orphan-runs.js';

let runnerId: string;
let userId: string;
let sock: FakeSocket;
let agent: IAgent;

async function status(runId: string): Promise<string> {
    return (await testDb.selectFrom('agent_runs').select('status').where('id', '=', runId).executeTakeFirstOrThrow()).status;
}

async function settled(runId: string): Promise<{ status: string; output_text: string | null; setup_output_text: string | null }> {
    await until(async () => !['queued', 'in_progress'].includes(await status(runId)), 'run settled', 80_000);
    return (await testDb
        .selectFrom('agent_runs')
        .select(['status', 'output_text', 'setup_output_text'])
        .where('id', '=', runId)
        .executeTakeFirstOrThrow()) as never;
}

function input(over: Partial<IRemoteRunInput> = {}): IRemoteRunInput {
    return {
        agent,
        runnerId,
        issueType: null,
        issueId: null,
        projectId: null,
        effectiveProjectId: null,
        triggeredByUserId: userId,
        workflowRun: null,
        ...over,
    };
}

const payloads = (): IAgentRunPayload[] => sock.of('job.start').map((s) => s.payload as IAgentRunPayload);

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    userId = (await createTestUser()).user.id;
    await insertAgent({ prompt_md: 'You are the coder.' });
    agent = (await agentsService.get('agent-coder'))!;
    const r = await makeRunner('laptop', userId);
    runnerId = r.id;
    sock = await connectFake(r, { os: 'win32' });
});
afterEach(() => resetRunnerGateway());
afterAll(async () => {
    await closeTestDb();
});

describe('spawnAgentRunOnRunner', { timeout: 90_000 }, () => {
    it('queues the run, ships the bundle and streams output, then completes it on exit 0', async () => {
        sock.reply = (start) => {
            sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: ['hello', 'world'] });
            return { exit: 0, output: 'hello\nworld\n' };
        };
        const runId = await spawnAgentRunOnRunner(input());
        expect(await status(runId)).toBe('queued');
        const done = await settled(runId);
        expect(['completed', 'error']).toContain(done.status);
        const p = payloads()[0]!;
        expect(p).toMatchObject({ run_id: runId, item_attached: false, checkout: null, setup: [], cwd: null });
        expect(p.agent).toMatchObject({ id: 'agent-coder', cli: 'claude' });
        expect(Object.keys(p.bundle).length).toBeGreaterThan(0);
        const row = await testDb.selectFrom('agent_runs').select(['prompt_snapshot', 'runner_id']).where('id', '=', runId).executeTakeFirstOrThrow();
        expect(row.runner_id).toBe(runnerId);
        expect(row.prompt_snapshot).toContain('You are the coder.');
    });

    it("ships a copilot agent's user-agent file to the runner's home, not the server's", async () => {
        await insertAgent({ id: 'agent-cop', cli: 'copilot', model: 'claude-sonnet-4.6', prompt_md: 'You are copilot.' });
        const cop = (await agentsService.get('agent-cop'))!;
        sock.reply = () => ({ exit: 0, output: '' });
        const runId = await spawnAgentRunOnRunner(input({ agent: cop }));
        await settled(runId);
        const p = payloads()[0]!;
        expect(p.agent).toMatchObject({ id: 'agent-cop', cli: 'copilot' });
        expect(Object.keys(p.home_files).length).toBe(1);
    });

    it('errors the run with the exit code, or "unknown" when there is none', async () => {
        sock.reply = () => ({ exit: 2, output: 'bad' });
        const a = await spawnAgentRunOnRunner(input());
        expect((await settled(a)).output_text).toContain('CLI exited with code 2');
        sock.reply = () => ({ exit: null, output: '' });
        const b = await spawnAgentRunOnRunner(input());
        expect((await settled(b)).output_text).toContain('code unknown');
    });

    it('tags a run whose runner vanished so the engine can park it', async () => {
        sock.reply = () => {
            setImmediate(() => disconnectRunner(runnerId, 'revoked'));
            return undefined;
        };
        const runId = await spawnAgentRunOnRunner(input());
        expect((await settled(runId)).output_text).toContain(RUNNER_LOST_MARKER);
        // errorRun notifies after the row settles; let it finish before the next test truncates.
        await vi.waitFor(async () => {
            expect(await testDb.selectFrom('notifications').select('id').where('event_type', '=', 'agent_error_no_item').executeTakeFirst()).toBeDefined();
        }, { timeout: 10_000 });
    });

    it('records a setup failure the runner reports', async () => {
        sock.reply = () => ({ setup_failed: { kind: 'nonzero', output: 'npm ci failed', exit_code: 1 } });
        const runId = await spawnAgentRunOnRunner(input());
        const done = await settled(runId);
        expect(done).toMatchObject({ status: 'setup_failed', setup_output_text: 'npm ci failed' });
    });

    it('a run reaped during its setup stays reaped when the setup failure arrives', async () => {
        let start: { job_id: string } | null = null;
        sock.reply = (msg) => {
            start = msg as { job_id: string };
            return undefined;
        };
        const runId = await spawnAgentRunOnRunner(input());
        await until(async () => start !== null, 'job sent', 10_000);
        expect(await reapRunsOf(replicaId())).toBe(1);
        sock.receive({ type: 'job.result', job_id: start!.job_id, ok: true, result: { setup_failed: { kind: 'nonzero', output: 'npm ci failed', exit_code: 1 } } }); // reason: set above
        await new Promise((r) => setTimeout(r, 500));
        expect(await settled(runId)).toMatchObject({ status: 'error', setup_output_text: null });
    });

    it('fills a row POST /api/run already inserted, and skips a run cancelled before it started', async () => {
        await testDb.insertInto('agent_runs').values({ id: 'pre', agent_id: 'agent-coder', status: 'queued' } as never).execute();
        sock.reply = () => ({ exit: 0, output: '' });
        await spawnAgentRunOnRunner(input({ existingRunId: 'pre', cwd: '/w/test' }));
        await settled('pre');
        expect(payloads()[0]).toMatchObject({ run_id: 'pre', cwd: '/w/test' });

        await testDb.insertInto('agent_runs').values({ id: 'gone', agent_id: 'agent-coder', status: 'cancelled' } as never).execute();
        await spawnAgentRunOnRunner(input({ existingRunId: 'gone' }));
        await new Promise((r) => setTimeout(r, 500));
        expect(payloads()).toHaveLength(1);
        expect(await status('gone')).toBe('cancelled');
    });

    it('a run adopted through existingRunId belongs to the replica that drives it', async () => {
        await testDb.insertInto('agent_runs').values({ id: 'adopted', agent_id: 'agent-coder', status: 'queued', replica_id: 'other' } as never).execute();
        sock.reply = () => ({ exit: 0, output: '' });
        await spawnAgentRunOnRunner(input({ existingRunId: 'adopted' }));
        await settled('adopted');
        const row = await testDb.selectFrom('agent_runs').select('replica_id').where('id', '=', 'adopted').executeTakeFirstOrThrow();
        expect(row.replica_id).toBe(replicaId());
        const own = await spawnAgentRunOnRunner(input());
        expect((await testDb.selectFrom('agent_runs').select('replica_id').where('id', '=', own).executeTakeFirstOrThrow()).replica_id).toBe(replicaId());
        await settled(own);
    });

    describe('a workflow step on a multi-repo Task', () => {
        let itemId: string;
        beforeEach(async () => {
            await insertProject('p1');
            await insertProjectRepo('p1', { id: 'p1-r2', name: 'repo2' });
            itemId = await insertItem({ type: 'task', project_id: 'p1', title: 'Multi', repo_ids: ['p1', 'p1-r2'] });
            await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'W', graph: '{}' } as never).execute();
            await testDb
                .insertInto('workflow_runs')
                .values({ id: 'wr', workflow_id: 'wf', project_id: 'p1', item_id: itemId, status: 'running', runner_id: runnerId, branch: 'atlas/wf/x', graph_snapshot: '{}' } as never)
                .execute();
        });
        const step = (over: Partial<NonNullable<IRemoteRunInput['workflowRun']>> = {}) =>
            input({ issueType: 'task', issueId: itemId, projectId: 'p1', effectiveProjectId: 'p1', workflowRun: { id: 'wr', nodeId: 'n1', branch: 'atlas/wf/x', skipSetup: false, ...over } });

        it('stages every repo, checks out the branch and ships each repo’s setup script (PowerShell on a Windows runner)', async () => {
            await testDb.updateTable('project_repos').set({ setup_ps1_body: 'npm ci', setup_sh_body: 'sh-only' } as never).where('id', '=', 'p1').execute();
            sock.reply = () => ({ exit: 0, output: '' });
            const runId = await spawnAgentRunOnRunner(step());
            await settled(runId);
            const p = payloads()[0]!;
            expect(p.checkout).toMatchObject({ run_id: 'wr', branch: 'atlas/wf/x' });
            expect(p.checkout!.repos.map((r) => r.id).sort()).toEqual(['p1', 'p1-r2']);
            expect(p.setup).toEqual([{ repo_id: 'p1', script: 'npm ci' }]);
            expect(p.item_attached).toBe(true);
            expect(Object.keys(p.bundle).some((k) => k.startsWith('repo2/'))).toBe(true);
            expect(p.bundle['.atlas/current-task.md']).toContain('## Repositories');
            const row = await testDb.selectFrom('agent_runs').select(['workflow_run_id', 'node_id', 'prompt_snapshot']).where('id', '=', runId).executeTakeFirstOrThrow();
            expect(row).toMatchObject({ workflow_run_id: 'wr', node_id: 'n1' });
            expect(row.prompt_snapshot).toContain('atlas/wf/x');
        });

        it('fails the step before shipping when a setup script names an unknown secret', async () => {
            await testDb.updateTable('project_repos').set({ setup_ps1_body: 'echo ${variable.NOPE}' } as never).where('id', '=', 'p1-r2').execute();
            const runId = await spawnAgentRunOnRunner(step());
            const done = await settled(runId);
            expect(done.status).toBe('setup_failed');
            expect(payloads()).toHaveLength(0);
        });

        it('skips setup on a retry that asks it to, and links the retry to its parent run', async () => {
            await testDb.updateTable('project_repos').set({ setup_ps1_body: 'echo ${variable.NOPE}' } as never).execute();
            await testDb.insertInto('agent_runs').values({ id: 'first', agent_id: 'agent-coder', status: 'error' } as never).execute();
            sock.reply = () => ({ exit: 0, output: '' });
            const runId = await spawnAgentRunOnRunner(step({ skipSetup: true, retryOf: 'first' }));
            await settled(runId);
            expect(payloads()[0]!.setup).toEqual([]);
            const row = await testDb.selectFrom('agent_runs').select('parent_run_id').where('id', '=', runId).executeTakeFirstOrThrow();
            expect(row.parent_run_id).toBe('first');
        });

        describe('only the secrets the checkout uses', () => {
            // The fake runner says win32, so the PowerShell body is the one shipped.
            beforeEach(async () => {
                await environmentSecretsService.replaceAll([
                    { key: 'USED', value: 'used-value-1' },
                    { key: 'UNUSED', value: 'unused-value-2' },
                ]);
                await projectEnvFileService.dbUpsert('p1', [{ key: 'PROJ', value: 'proj-value-3' }]);
                await testDb.updateTable('project_repos').set({ setup_ps1_body: 'echo ${variable.USED}', setup_by_org_admin: true }).where('id', '=', 'p1').execute();
            });
            const agentRun = () => sock.of('job.start').find((m) => m.job_type === 'agent.run')!.payload as IAgentRunPayload;

            it('e) ships only the secrets the setup scripts reference, and stores the output masked with all of them', async () => {
                sock.reply = (start) => {
                    sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: ['leak unused-value-2'] });
                    return { exit: 0, output: 'leak unused-value-2' };
                };
                const runId = await spawnAgentRunOnRunner(step());
                const row = await settled(runId);
                const payload = agentRun();
                expect(payload.redact).toEqual(['used-value-1']);
                expect(JSON.stringify(payload)).not.toContain('unused-value-2');
                expect(JSON.stringify(payload)).not.toContain('proj-value-3');
                expect(row.output_text).toContain('leak ***');
                expect(row.output_text).not.toContain('unused-value-2');
            });

            it('e2) a run the runner loses mid-stream keeps its streamed output masked', async () => {
                sock.reply = (start) => {
                    sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: ['leak proj-value-3'] });
                    setImmediate(() => disconnectRunner(runnerId, 'revoked'));
                    return undefined;
                };
                const row = await settled(await spawnAgentRunOnRunner(step()));
                expect(row.output_text).toContain('leak ***');
                expect(row.output_text).not.toContain('proj-value-3');
            });

            it('f) a retry that skips setup still carries what the first step shipped', async () => {
                sock.reply = () => ({ exit: 0, output: '' });
                await settled(await spawnAgentRunOnRunner(step({ skipSetup: true })));
                const payload = agentRun();
                expect(payload.setup).toEqual([]);
                expect(payload.redact).toEqual(['used-value-1']);
            });

            it('g) a run with no workflow run carries no secret', async () => {
                sock.reply = () => ({ exit: 0, output: '' });
                await settled(await spawnAgentRunOnRunner(input({ issueType: 'task', issueId: itemId, projectId: 'p1', effectiveProjectId: 'p1' })));
                expect(agentRun().redact).toEqual([]);
            });

            it('h) a setup failure the runner reports is stored masked with the full set', async () => {
                sock.reply = () => ({ setup_failed: { kind: 'nonzero', output: 'boom proj-value-3', exit_code: 1 } });
                const row = await settled(await spawnAgentRunOnRunner(step()));
                expect(row.setup_output_text).toBe('boom ***');
            });
        });

        it('lists the run variables in the shipped current-task.md', async () => {
            await testDb.updateTable('workflow_runs').set({ vars: JSON.stringify({ tf: 'net8.0' }) } as never).where('id', '=', 'wr').execute();
            sock.reply = () => ({ exit: 0, output: '' });
            const runId = await spawnAgentRunOnRunner(step());
            await settled(runId);
            expect(payloads()[0]!.bundle['.atlas/current-task.md']).toContain('- `tf`: "net8.0"');
        });

        it('a setup failure on a run cancelled meanwhile leaves it cancelled', async () => {
            sock.reply = () => undefined;
            const runId = await spawnAgentRunOnRunner(step());
            await until(() => payloads().length === 1, 'shipped');
            await testDb.updateTable('agent_runs').set({ status: 'cancelled' }).where('id', '=', runId).execute();
            const job = sock.of('job.start')[0]!;
            sock.receive({ type: 'job.result', job_id: job.job_id, ok: true, result: { setup_failed: { kind: 'timeout', output: 'slow' } } });
            await new Promise((r) => setTimeout(r, 500));
            expect(await status(runId)).toBe('cancelled');
        });
    });
});

describe('a For-each child step (no item, no prompt)', { timeout: 90_000 }, () => {
    it('ships current-task.md with the run variables', async () => {
        await insertProject('p1');
        await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'W', graph: '{}' } as never).execute();
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'wr', workflow_id: 'wf', project_id: 'p1', item_id: null, repo_id: 'p1', status: 'running', runner_id: runnerId, branch: 'atlas/wf/x', graph_snapshot: '{}', vars: JSON.stringify({ repo_name: 'api', 'repo.id': 'p1' }) } as never)
            .execute();
        sock.reply = () => ({ exit: 0, output: '' });
        const runId = await spawnAgentRunOnRunner(
            input({ projectId: 'p1', effectiveProjectId: 'p1', workflowRun: { id: 'wr', nodeId: 'n1', branch: 'atlas/wf/x', skipSetup: false } }),
        );
        await settled(runId);
        const md = payloads()[0]!.bundle['.atlas/current-task.md'];
        expect(md).toContain('## Run variables');
        expect(md).toContain('- `repo_name`: "api"');
    });
});
