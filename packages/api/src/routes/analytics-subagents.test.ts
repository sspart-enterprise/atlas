// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// GET /api/analytics → topTerminalSessions[].subagents: the per-session
// subagent drill-down, with full rows and rows whose numbers are unknown.
import type { App } from '../http/app.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';

let app: App;
beforeAll(async () => {
    app = await buildTestApp();
});
beforeEach(async () => {
    await truncateAll();
    await insertProject('p1');
    for (const [id, cost] of [['t-1', 0.5], ['t-2', 0.25]] as const) {
        await testDb
            .insertInto('cli_sessions')
            .values({
                id,
                project_id: 'p1',
                title: id,
                status: 'closed',
                cli: 'claude',
                worktree_path: '/tmp/t',
                worktree_branch: `atlas/terminal/${id}`,
                claude_session_id: `sid-${id}`,
                model: 'claude-haiku-4-5',
                initial_prompt: null,
                total_cost_usd: cost,
                input_tokens: 10,
                output_tokens: 5,
                closed_at: new Date().toISOString(),
            })
            .execute();
    }
    await testDb
        .insertInto('cli_session_subagents')
        .values([
            {
                id: 'sa-1', cli_session_id: 't-1', source: 'claude_jsonl', subagent_key: 'k1', agent_type: 'explorer', description: 'look around',
                spawn_depth: 1, input_tokens: 100, output_tokens: 20, cache_read_tokens: 7, cache_creation_tokens: 3, cost_usd: 0.12, is_estimate: true,
            },
            { id: 'sa-2', cli_session_id: 't-1', source: 'copilot_list', subagent_key: 'k2' },
            { id: 'sa-3', cli_session_id: 't-2', source: 'claude_jsonl', subagent_key: 'k3', cost_usd: 0.01 },
        ] as never)
        .execute();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

describe('terminal subagents', () => {
    it('attaches each session’s subagents, priced first, unknown numbers as null', async () => {
        const body = (await app.inject({ method: 'GET', url: '/api/analytics' })).json();
        const t1 = body.topTerminalSessions.find((s: { session_id?: string; id?: string }) => (s.session_id ?? s.id) === 't-1');
        expect(t1.subagents).toEqual([
            {
                subagent_key: 'k1', source: 'claude_jsonl', agent_type: 'explorer', description: 'look around', spawn_depth: 1,
                input_tokens: 100, output_tokens: 20, cache_read_tokens: 7, cache_creation_tokens: 3, cost_usd: 0.12, is_estimate: true,
            },
            {
                subagent_key: 'k2', source: 'copilot_list', agent_type: null, description: null, spawn_depth: null,
                input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, cost_usd: null, is_estimate: false,
            },
        ]);
        const t2 = body.topTerminalSessions.find((s: { session_id?: string; id?: string }) => (s.session_id ?? s.id) === 't-2');
        expect(t2.subagents).toHaveLength(1);
    });

    it('the project view carries them too', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/analytics/project/p1' });
        expect(res.statusCode).toBe(200);
        expect(JSON.stringify(res.json())).toContain('look around');
    });
});
