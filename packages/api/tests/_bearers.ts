// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Bearer headers for the non-cookie principals, for authz tests:
// an org admin's run token, a SCIM token and a runner token.
import { createHash, randomBytes } from 'node:crypto';
import { testDb } from './_pg-db.js';
import { TEST_USER_ID, ensureTestSession } from './_auth.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A live run acting for the org admin (the agent must exist). */
export async function adminRunAs(agentId: string): Promise<{ authorization: string }> {
    const { mintRunToken } = await import('../src/services/run-token.js');
    await ensureTestSession('admin');
    const runId = `run-${agentId}-${randomBytes(4).toString('hex')}`;
    await testDb.insertInto('agent_runs').values({ id: runId, agent_id: agentId, status: 'in_progress' } as never).execute();
    return { authorization: `Bearer ${mintRunToken({ run_id: runId, agent_id: agentId, user_id: TEST_USER_ID.admin, project_id: null }, 60_000)}` };
}

export async function scimBearer(): Promise<{ authorization: string }> {
    const secret = `atsc_${randomBytes(16).toString('hex')}`;
    await testDb.insertInto('scim_tokens').values({ id: `scim-${randomBytes(4).toString('hex')}`, label: 'idp', token_hash: sha256(secret) } as never).execute();
    return { authorization: `Bearer ${secret}` };
}

export async function runnerBearer(): Promise<{ authorization: string }> {
    await ensureTestSession('admin');
    const secret = `atrn_${randomBytes(16).toString('hex')}`;
    const id = `rn-${randomBytes(4).toString('hex')}`;
    await testDb.insertInto('runners').values({ id, user_id: TEST_USER_ID.admin, name: id, token_hash: sha256(secret) } as never).execute();
    return { authorization: `Bearer ${secret}` };
}
