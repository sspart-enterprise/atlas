// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// GET /api/agents/:id/performance, starter tests and the empty-suite refusal.
import type { App } from '../http/app.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent } from '../../tests/_items.js';

let app: App;
beforeAll(async () => {
    app = await buildTestApp();
});
beforeEach(async () => {
    await truncateAll();
    await insertAgent();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

describe('agent performance', () => {
    it('404s for an unknown agent', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/agents/nope/performance' })).statusCode).toBe(404);
    });

    it('answers for the default window and for an explicit one', async () => {
        const a = await app.inject({ method: 'GET', url: '/api/agents/agent-coder/performance' });
        expect(a.statusCode).toBe(200);
        const b = await app.inject({ method: 'GET', url: '/api/agents/agent-coder/performance?since=2026-01-01T00:00:00Z&until=2026-12-31T00:00:00Z' });
        expect(b.statusCode).toBe(200);
    });
});

describe('starter tests', () => {
    it('404s for an unknown agent; reads by the marketplace source when the agent has one', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/agents/nope/starter-tests' })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: '/api/agents/agent-coder/starter-tests' })).statusCode).toBe(200);
        await testDb.updateTable('agents').set({ marketplace_source_id: 'mk-coder' } as never).where('id', '=', 'agent-coder').execute();
        expect((await app.inject({ method: 'GET', url: '/api/agents/agent-coder/starter-tests' })).statusCode).toBe(200);
    });
});

describe('test suite runs', () => {
    it('404s for an unknown agent and 400s for an agent with no fixtures', async () => {
        expect((await app.inject({ method: 'POST', url: '/api/agents/nope/test-suite/runs', payload: {} })).statusCode).toBe(404);
        const res = await app.inject({ method: 'POST', url: '/api/agents/agent-coder/test-suite/runs', payload: { n_runs: 1, label: 'x' } });
        expect(res.statusCode).toBe(400);
    });
});
