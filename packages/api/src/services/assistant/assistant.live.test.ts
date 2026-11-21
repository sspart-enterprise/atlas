import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { TEST_USER_ID, buildTestApp, ensureTestSession } from '../../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../../tests/_pg-db.js';
import { insertProject } from '../../../tests/_items.js';
import { runTurn } from './agent.js';
import { conversationsService } from './conversations.js';

// ADR 0050 — the assistant against a real model on the local Ollama, through
// the real API. Opt-in: `ATLAS_ASSISTANT_LIVE_MODEL=qwen2.5:7b` (any Ollama
// model with tool support; `:cloud` ones need `ollama signin`).
const MODEL = process.env['ATLAS_ASSISTANT_LIVE_MODEL'];

let app: FastifyInstance;
const ADMIN = TEST_USER_ID.admin;

describe.skipIf(!MODEL)('assistant on a live Ollama model', () => {
    beforeAll(async () => {
        app = await buildTestApp({ logger: false });
        await app.listen({ port: 0, host: '127.0.0.1' });
        process.env['API_PORT'] = String((app.server.address() as AddressInfo).port);
    });
    beforeEach(async () => {
        await truncateAll();
        await ensureTestSession('admin');
        await insertProject('p1', 'ATL', { name: 'Billing' });
        const put = await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'ollama', model: MODEL } });
        expect(put.statusCode).toBe(200);
    });
    afterAll(async () => {
        await app.close();
        await closeTestDb();
    });

    it('creates a Task from a plain request', async () => {
        const c = await conversationsService.create(ADMIN);
        const reply = await runTurn(c.id, ADMIN, {
            kind: 'user',
            text: 'Create a task in the Billing project titled "Fix invoice rounding" with the description "Totals are off by one cent".',
        });
        const detail = await conversationsService.get(c.id);
        process.stdout.write(`\n[live] tools: ${detail?.messages.flatMap((m) => m.tool_calls?.map((t) => t.name) ?? []).join(', ')}\n[live] tool results: ${detail?.messages.filter((m) => m.role === 'tool').map((m) => m.content.slice(0, 200)).join(' | ')}\n[live] reply: ${reply}\n`);
        const items = await testDb.selectFrom('items').select(['title', 'project_id']).execute();
        expect(items).toContainEqual({ title: 'Fix invoice rounding', project_id: 'p1' });
    }, 180_000);

    it('holds a script for approval', async () => {
        const c = await conversationsService.create(ADMIN);
        await runTurn(c.id, ADMIN, { kind: 'user', text: 'Run the command `npm test` in the Billing project (id p1).' });
        const detail = await conversationsService.get(c.id);
        process.stdout.write(`\n[live] approvals: ${JSON.stringify(detail?.approvals.map((a) => [a.tool_name, a.status, a.args]))}\n`);
        expect(detail?.approvals[0]).toMatchObject({ tool_name: 'run_script', status: 'pending' });
    }, 180_000);
});
