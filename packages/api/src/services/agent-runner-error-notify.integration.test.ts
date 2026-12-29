// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../routes/events.js', () => ({ broadcastSSE: vi.fn() }));
const sendExternal = vi.hoisted(() => vi.fn(async (_id: number, _m: string, _k?: string) => {}));
vi.mock('./external-notifications.js', () => ({
    sendExternalForNotification: sendExternal,
    sendExternalForEach: async (rows: Array<{ id: number; message: string }>, key?: string) => { for (const r of rows) await (sendExternal)(r.id, r.message, key); },
}));
vi.mock('./web-push.js', () => ({ sendWebPushForNotification: vi.fn().mockResolvedValue(undefined) }));

import { errorRun, spawnAgentRun } from './agent-runner.js';
import { environmentSecretsService } from './environment-secrets.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';

// The real error path: AI on, the CLI binary missing from PATH → the child's
// 'error' event → errorRun. Each failure must notify under its own toggle.

const env = { ai: process.env['ATLAS_AI_ENABLED'], path: process.env['PATH'] };

beforeEach(async () => {
    await truncateAll();
    // P2: a notification needs a recipient; with no Task owner it is the org admins.
    await testDb.insertInto('users').values({ id: 'notify-admin', email: 'notify-admin@test.atlas', display_name: 'Admin', org_role: 'admin' }).onConflict((oc) => oc.column('id').doNothing()).execute();
    sendExternal.mockClear();
    await insertProject('p1', 'ATL');
    await insertAgent({ id: 'agent-coder', status: 'active' });
    process.env['ATLAS_AI_ENABLED'] = 'true';
    process.env['PATH'] = '/nonexistent-atlas-bin';
});

afterEach(() => {
    process.env['PATH'] = env.path;
    if (env.ai === undefined) delete process.env['ATLAS_AI_ENABLED'];
    else process.env['ATLAS_AI_ENABLED'] = env.ai;
});

afterAll(closeTestDb);

async function errorRow(eventType: string) {
    await vi.waitFor(
        async () => {
            const row = await testDb
                .selectFrom('notifications')
                .select(['id', 'event_type', 'kind', 'external_event_key', 'message', 'link_url'])
                .where('event_type', '=', eventType)
                .executeTakeFirst();
            if (!row) throw new Error('no notification yet');
        },
        { timeout: 15_000, interval: 100 },
    );
    return testDb
        .selectFrom('notifications')
        .select(['id', 'event_type', 'kind', 'external_event_key', 'message', 'link_url'])
        .where('event_type', '=', eventType)
        .executeTakeFirstOrThrow();
}

describe('errorRun keeps what the run streamed', () => {
    it('stores the flushed transcript ahead of the error and prices its turns', async () => {
        const turn = JSON.stringify({ type: 'assistant', message: { id: 'msg_1', model: 'claude-sonnet-4-5', usage: { input_tokens: 1000, output_tokens: 100 } } });
        await testDb
            .insertInto('agent_runs')
            .values({ id: 'r-lost', agent_id: 'agent-coder', status: 'in_progress', output_text: `${turn}\n` })
            .execute();
        await errorRun('r-lost', 'agent-coder', null, null, '[runner-lost] runner went away');
        const row = await testDb.selectFrom('agent_runs').select(['status', 'output_text', 'total_cost_usd', 'input_tokens']).where('id', '=', 'r-lost').executeTakeFirstOrThrow();
        expect(row.status).toBe('error');
        expect(row.output_text).toBe(`${turn}\n[ERROR] [runner-lost] runner went away`);
        expect(row.input_tokens).toBe(1000);
        expect(row.total_cost_usd).toBeCloseTo(0.0045, 9);
    });

    it('withholds the message and still errors the run when secrets cannot be loaded', async () => {
        const spy = vi.spyOn(environmentSecretsService, 'decryptAll').mockRejectedValue(new Error('key missing'));
        await testDb.insertInto('agent_runs').values({ id: 'r-nosec', agent_id: 'agent-coder', status: 'in_progress' }).execute();
        try {
            await errorRun('r-nosec', 'agent-coder', null, null, 'connect failed: ghp_secret');
        } finally {
            spy.mockRestore();
        }
        const row = await testDb.selectFrom('agent_runs').select(['status', 'output_text']).where('id', '=', 'r-nosec').executeTakeFirstOrThrow();
        expect(row.status).toBe('error');
        expect(row.output_text).toBe('[ERROR] The run failed (details withheld: secrets could not be loaded)');
    });

    it('does not repeat output the message already carries (the exit-code path)', async () => {
        await testDb.insertInto('agent_runs').values({ id: 'r-exit', agent_id: 'agent-coder', status: 'in_progress', output_text: 'line 1\n' }).execute();
        await errorRun('r-exit', 'agent-coder', null, null, 'CLI exited with code 1\n\nline 1\nline 2\n');
        const row = await testDb.selectFrom('agent_runs').select('output_text').where('id', '=', 'r-exit').executeTakeFirstOrThrow();
        expect(row.output_text).toBe('[ERROR] CLI exited with code 1\n\nline 1\nline 2\n');
    });
});

describe('errorRun outside a workflow', () => {
    it('a standalone run that fails to start notifies under "Agent Run Failed (no item)", not run-finished', { timeout: 30_000 }, async () => {
        const runId = await spawnAgentRun({ agentId: 'agent-coder', issueType: null, issueId: null });
        const n = await errorRow('agent_error_no_item');
        expect(n.kind).toBe('needs_you');
        expect(n.external_event_key).toBe('agent.failed_no_item');
        expect(n.link_url).toBe(`/agents/agent-coder/runs/${runId}`);
        await vi.waitFor(() => expect(sendExternal).toHaveBeenCalledWith(Number(n.id), n.message, 'agent.failed_no_item'));
        const run = await testDb.selectFrom('agent_runs').select('status').where('id', '=', runId).executeTakeFirstOrThrow();
        expect(run.status).toBe('error');
    });

    it('a run on a Task that fails to start notifies under "Agent Failed"', { timeout: 30_000 }, async () => {
        const taskId = await insertItem({ type: 'task', project_id: 'p1', status: 'ready', assignee_agent_id: 'agent-coder' });
        await spawnAgentRun({ agentId: 'agent-coder', issueType: 'task', issueId: taskId });
        const n = await errorRow('agent_error');
        expect(n.external_event_key).toBe('agent.failed');
        await vi.waitFor(() => expect(sendExternal).toHaveBeenCalledWith(Number(n.id), n.message, 'agent.failed'));
    });
});
