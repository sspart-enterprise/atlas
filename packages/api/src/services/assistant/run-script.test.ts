// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChatApproval } from '@atlas/shared';
import { TEST_USER_ID, createTestUser, ensureTestSession } from '../../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../../tests/_pg-db.js';
import { insertProject } from '../../../tests/_items.js';
import type * as RunnerRpc from '../runner-rpc.js';
import type * as RunnerExec from '../runner-exec.js';

// ADR 0050 — an approved `run_script` runs on the person's own runner:
// checkout.prepare → command.run → git.op cleanup, output masked. The runner
// RPC is faked here; the runner side has its own tests (packages/runner).

const runner = vi.hoisted(() => ({
    calls: [] as Array<[string, string, unknown]>,
    result: { kind: 'pass', output: 'ok sk-secret-value', exit_code: 0 } as Record<string, unknown>,
    fail: null as Error | null,
    offline: false,
}));

vi.mock('../runner-rpc.js', async (orig) => ({
    ...(await orig<typeof RunnerRpc>()),
    callRunner: async (id: string, type: string, payload: unknown) => {
        runner.calls.push([id, type, payload]);
        if (type === 'command.run' && runner.fail) throw runner.fail;
        return type === 'command.run' ? runner.result : {};
    },
}));
vi.mock('../runner-exec.js', async (orig) => ({
    ...(await orig<typeof RunnerExec>()),
    userRunner: async () => {
        if (runner.offline) throw new Error('Runner laptop is offline');
        return 'runner-1';
    },
    secretValues: async () => ['sk-secret-value'],
}));

const { executeApproved } = await import('./tools.js');

const ADMIN = TEST_USER_ID.admin;
const approval = (args: Record<string, unknown>): IChatApproval => ({
    id: 'a1',
    conversation_id: 'c1',
    tool_name: 'run_script',
    args,
    status: 'approved',
    result: null,
    created_at: '',
});

beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
    await insertProject('p1', 'ATL');
    runner.calls = [];
    runner.result = { kind: 'pass', output: 'ok sk-secret-value', exit_code: 0 };
    runner.fail = null;
    runner.offline = false;
});
afterAll(closeTestDb);

describe('run_script', () => {
    it('checks out, runs, masks secrets and cleans up', async () => {
        const out = await executeApproved(approval({ project_id: 'p1', command: 'npm test' }), ADMIN);
        expect(out).toBe('pass (exit 0)\nok ***');
        expect(runner.calls.map((c) => c[1])).toEqual(['checkout.prepare', 'command.run', 'git.op']);
        expect(runner.calls[1]?.[2]).toMatchObject({ command: 'npm test', redact: [] });
    });

    it('reports a run the runner could not do, and a failure, masked', async () => {
        runner.result = { kind: 'unavailable', reason: 'the checkout is not on this runner' };
        expect(await executeApproved(approval({ project_id: 'p1', command: 'ls' }), ADMIN)).toBe('not run: the checkout is not on this runner');
        runner.result = { kind: 'fail', output: 'boom' };
        expect(await executeApproved(approval({ project_id: 'p1', command: 'ls' }), ADMIN)).toBe('fail\nboom');
        runner.fail = new Error('lost sk-secret-value');
        expect(await executeApproved(approval({ project_id: 'p1', command: 'ls' }), ADMIN)).toBe('Error: lost ***');
    });

    it('refuses without the member role, a repo, or an online runner', async () => {
        const viewer = await createTestUser();
        expect(await executeApproved(approval({ project_id: 'p1', command: 'ls' }), viewer.user.id)).toMatch(/member role/);
        await testDb.insertInto('project_members').values({ project_id: 'p1', user_id: viewer.user.id, role: 'member' } as never).execute();
        expect(await executeApproved(approval({ project_id: 'p1', repo_id: 'nope', command: 'ls' }), viewer.user.id)).toMatch(/no such repo/);
        runner.offline = true;
        expect(await executeApproved(approval({ project_id: 'p1', command: 'ls' }), viewer.user.id)).toBe('Error: Runner laptop is offline');
        expect(runner.calls).toEqual([]);
    });
});
