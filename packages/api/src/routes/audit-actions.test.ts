// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { buildTestApp, ensureTestSession, TEST_USER_ID } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';

// Every write the audit page promises (`.agents/pages/41-admin-audit.md`)
// leaves one `audit_log` row, credited to the caller, never carrying a body.
let app: App;

beforeEach(async () => {
    if (app) await app.close();
    await truncateAll();
    app = await buildTestApp({ logger: false });
    await app.ready();
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

const audits = () => testDb.selectFrom('audit_log').select(['action', 'target_type', 'target_id', 'detail', 'user_id']).orderBy('id').execute();

const graph = {
    nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 } },
        { id: 'coder', type: 'agent', agent_id: 'agent-coder', position: { x: 200, y: 0 } },
        { id: 'end', type: 'end', position: { x: 400, y: 0 } },
    ],
    edges: [
        { id: 'e1', source: 'start', target: 'coder', kind: 'pass' },
        { id: 'e2', source: 'coder', target: 'end', kind: 'pass' },
    ],
};

describe('audit rows for agent, workflow, run, terminal, project, repo and guard-rail writes', () => {
    it('agents: create, prompt edit (and not a colour change), delete', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/api/agents',
            payload: { id: 'agent-aud', name: 'Aud', category: 'software-dev', cli: 'claude', model: 'claude-opus-4-7', framework: 'tdd', prompt_md: 'x', accent_color: '#000000', sort_order: 1 },
        });
        expect(created.statusCode).toBe(201);
        expect((await app.inject({ method: 'PATCH', url: '/api/agents/agent-aud', payload: { accent_color: '#111111' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'PATCH', url: '/api/agents/agent-aud', payload: { prompt_md: 'new prompt' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'DELETE', url: '/api/agents/agent-aud' })).statusCode).toBe(204);
        const rows = await audits();
        expect(rows.map((r) => r.action)).toEqual(['agent.create', 'agent.prompt_update', 'agent.delete']);
        expect(rows.every((r) => r.target_type === 'agent' && r.target_id === 'agent-aud' && r.user_id === TEST_USER_ID.admin)).toBe(true);
        expect(JSON.stringify(rows)).not.toContain('new prompt');
    });

    it('workflows: create, update, delete', async () => {
        await insertProject('p1', 'ATL');
        await insertAgent({ id: 'agent-coder', status: 'active' });
        const res = await app.inject({ method: 'POST', url: '/api/workflows', payload: { name: 'Dev', project_id: 'p1', graph } });
        expect(res.statusCode).toBe(201);
        const id = res.json().id as string;
        expect((await app.inject({ method: 'PATCH', url: `/api/workflows/${id}`, payload: { name: 'Dev 2' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'DELETE', url: `/api/workflows/${id}` })).statusCode).toBe(204);
        const rows = await audits();
        expect(rows.map((r) => [r.action, r.target_id])).toEqual([
            ['workflow.create', id],
            ['workflow.update', id],
            ['workflow.delete', id],
        ]);
        expect(rows[1]?.detail).toEqual({ fields: ['name'] });
    });

    it('a run delete and a terminal session delete', async () => {
        await insertProject('p1', 'ATL');
        await insertAgent({ id: 'agent-coder', status: 'active' });
        const item = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.insertInto('agent_runs').values({ id: 'r-del', agent_id: 'agent-coder', item_id: item, status: 'completed' }).execute();
        await ensureTestSession('admin');
        await testDb.insertInto('cli_sessions').values({ id: 's-del', project_id: 'p1', title: 'S', status: 'closed', model: 'sonnet', cli: 'claude', user_id: TEST_USER_ID.admin }).execute();
        expect((await app.inject({ method: 'DELETE', url: '/api/run/r-del' })).statusCode).toBe(204);
        const del = await app.inject({ method: 'DELETE', url: '/api/cli/sessions/s-del' });
        expect(del.statusCode, del.body).toBe(204);
        expect((await audits()).map((r) => [r.action, r.target_type, r.target_id])).toEqual([
            ['run.delete', 'agent_run', 'r-del'],
            ['cli_session.delete', 'cli_session', 's-del'],
        ]);
    });

    it('a run transcript export and a Task transcripts export', async () => {
        await insertProject('p1', 'ATL');
        await insertAgent({ id: 'agent-coder', status: 'active' });
        const item = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.insertInto('agent_runs').values({ id: 'r-exp', agent_id: 'agent-coder', item_id: item, status: 'completed', output_text: 'said things' }).execute();
        expect((await app.inject({ method: 'GET', url: '/api/run/r-exp/transcript' })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: `/api/tasks/${item}/transcripts` })).statusCode).toBe(200);
        const rows = await audits();
        expect(rows.map((r) => [r.action, r.target_type, r.target_id, r.user_id])).toEqual([
            ['transcript.export', 'agent_run', 'r-exp', TEST_USER_ID.admin],
            ['transcript.export', 'item', item, TEST_USER_ID.admin],
        ]);
        expect(JSON.stringify(rows)).not.toContain('said things');
    });

    it('a project create and a repo removal', async () => {
        const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Audited', issue_key_prefix: 'AUD' } });
        expect(res.statusCode).toBe(201);
        const pid = res.json().id as string;
        await insertProjectRepo(pid, { id: 'r-a', name: 'a' });
        await insertProjectRepo(pid, { id: 'r-b', name: 'b' });
        expect((await app.inject({ method: 'DELETE', url: `/api/projects/${pid}/repos/r-b` })).statusCode).toBe(204);
        const rows = await audits();
        expect(rows.map((r) => [r.action, r.target_id])).toEqual([
            ['project.create', pid],
            ['repo.remove', pid],
        ]);
        expect(rows[1]?.detail).toEqual({ repo_id: 'r-b' });
    });

    it('guard-rails: global and project create, update, delete', async () => {
        await insertProject('p1', 'ATL');
        const g = await app.inject({ method: 'POST', url: '/api/guardrails', payload: { category: 'secrets_credentials', rule_text: 'Never commit secrets', severity: 'block' } });
        expect(g.statusCode).toBe(201);
        const gid = g.json().id as string;
        expect((await app.inject({ method: 'PATCH', url: `/api/guardrails/${gid}`, payload: { severity: 'warn' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'DELETE', url: `/api/guardrails/${gid}` })).statusCode).toBe(204);
        const p = await app.inject({ method: 'POST', url: '/api/projects/p1/guardrails', payload: { title: 'No prod DB', body_md: 'Never.' } });
        expect(p.statusCode).toBe(201);
        const pgid = p.json().id as string;
        expect((await app.inject({ method: 'PATCH', url: `/api/projects/p1/guardrails/${pgid}`, payload: { title: 'No prod' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'PATCH', url: `/api/projects/p1/guardrails/${pgid}/toggle`, payload: { enabled: false } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'DELETE', url: `/api/projects/p1/guardrails/${pgid}` })).statusCode).toBe(204);
        const rows = await audits();
        expect(rows.map((r) => [r.action, (r.detail as { scope: string }).scope])).toEqual([
            ['guardrail.create', 'global'],
            ['guardrail.update', 'global'],
            ['guardrail.delete', 'global'],
            ['guardrail.create', 'project'],
            ['guardrail.update', 'project'],
            ['guardrail.update', 'project'],
            ['guardrail.delete', 'project'],
        ]);
    });
});
