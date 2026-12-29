// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, afterAll, vi } from 'vitest';
import type { App } from '../http/app.js';

vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => {
        /* no-op */
    },
    broadcastSSE: vi.fn(),
}));

import { TEST_ORIGIN, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { truncateAll, closeTestDb } from '../../tests/_pg-db.js';
import { saveScorecard, type SaveScorecardInput } from '../services/eval-scorecards.js';

let app: App;
let id: string;

const agent = (agent_id: string, steps: number) => ({
    agent_id, steps, dispatches: steps, pass_at_1: steps, loops: 0, escalations: 0, gate_catch: 0,
    cost_usd: 1, input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 0,
});
const base: SaveScorecardInput = {
    label: 'v5',
    generated_at: '2026-11-01T10:00:00.000Z',
    source: 'score',
    scope: {},
    totals: { runs: 1, dispatches: 2, cost_usd: 2, wall_clock_s: 60, gate_results: 1, gate_failures: 0 },
    agents: [agent('agent-coder', 1), agent('agent-reviewer', 1)],
    runs: [{ id: 'run-1', status: 'completed', dispatches: 2, cost_usd: 2, wall_clock_s: 60, loop_count: 0, pr_urls: ['https://x/pr/1'], gates: [] }],
};

beforeEach(async () => {
    await truncateAll();
    app = await buildTestApp({ logger: false });
    await app.ready();
    id = await saveScorecard(base);
});
afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

async function asMember(url: string) {
    const { cookie } = await createTestUser({ org_role: 'member' });
    return app.inject({ method: 'GET', url, headers: { cookie, origin: TEST_ORIGIN } });
}
const asAdmin = (url: string) => app.inject({ method: 'GET', url });

describe('evals routes', () => {
    it('a) an org admin lists and opens scorecards', async () => {
        const list = await asAdmin('/api/evals/scorecards');
        expect(list.json()).toMatchObject([{ id, label: 'v5', totals: { runs_with_pr: 1 } }]);
        const one = await asAdmin(`/api/evals/scorecards/${id}`);
        expect(one.json().agents).toHaveLength(2);
    });
    it('b) a member is refused on both', async () => {
        expect((await asMember('/api/evals/scorecards')).statusCode).toBe(403);
        expect((await asMember(`/api/evals/scorecards/${id}`)).statusCode).toBe(403);
    });
    it('c) an unknown id is 404', async () => {
        const res = await asAdmin('/api/evals/scorecards/00000000-0000-0000-0000-000000000000');
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: 'Scorecard not found' });
    });
    it('d) a malformed id is 404, not a 500', async () => {
        expect((await asAdmin('/api/evals/scorecards/nope')).statusCode).toBe(404);
    });
    it('e) the limit caps the list; 0 or a junk limit falls back to the default', async () => {
        expect((await asAdmin('/api/evals/scorecards?limit=0')).statusCode).toBe(200);
        expect((await asAdmin('/api/evals/scorecards?limit=99999')).statusCode).toBe(200);
        expect((await asAdmin('/api/evals/scorecards?limit=abc')).json()).toHaveLength(1);
        await saveScorecard({ ...base, label: 'later', generated_at: '2026-11-02T10:00:00.000Z' });
        expect((await asAdmin('/api/evals/scorecards?limit=1')).json()).toHaveLength(1);
        expect((await asAdmin('/api/evals/scorecards?limit=0')).json()).toHaveLength(2);
        expect((await asAdmin('/api/evals/scorecards')).json()).toHaveLength(2);
    });
});
