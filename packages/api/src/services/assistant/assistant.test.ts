// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { App } from '../../http/app.js';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import { TEST_USER_ID, buildTestApp, createTestUser, ensureTestSession } from '../../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../../tests/_pg-db.js';
import { insertProject } from '../../../tests/_items.js';
import { mintChatToken, verifyChatToken } from '../run-token.js';
import { seal } from '../user-preferences.js';
import { runTurn, textOf, toLangChain } from './agent.js';
import { conversationsService } from './conversations.js';
import { setChatModelFactoryForTests } from './settings.js';
import { pollListener } from './telegram-inbound.js';

// ADR 0050 — the assistant end to end against the real API over loopback:
// a scripted model stands in for the provider, so every tool call goes
// through the same routes and role checks as the person's own requests.

/** Answers each model call with the next scripted message; tools are passed through untouched. */
class ScriptedModel extends BaseChatModel {
    seen: BaseMessage[][] = [];
    constructor(private readonly script: AIMessage[]) {
        super({});
    }
    _llmType(): string {
        return 'scripted';
    }
    override bindTools(): never {
        return this as never;
    }
    async _generate(messages: BaseMessage[]): Promise<ChatResult> {
        this.seen.push(messages);
        const message = this.script.shift() ?? new AIMessage('(script ended)');
        return { generations: [{ message, text: typeof message.content === 'string' ? message.content : '' }] };
    }
}

const call = (name: string, args: Record<string, unknown>, id = `call-${name}`) =>
    new AIMessage({ content: '', tool_calls: [{ id, name, args, type: 'tool_call' }] });

let app: App;
const ADMIN = TEST_USER_ID.admin;

function useScript(...script: AIMessage[]): ScriptedModel {
    const model = new ScriptedModel(script);
    setChatModelFactoryForTests(() => model);
    return model;
}

beforeAll(async () => {
    app = await buildTestApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    // The tools reach the API over loopback at apiPort().
    process.env['API_PORT'] = String((app.server.address() as AddressInfo).port);
});
beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
    await insertProject('p1', 'ATL');
    await testDb.updateTable('org_settings').set({ assistant_api_key_enc: seal('sk-test') }).where('id', '=', 1).execute();
});
afterAll(async () => {
    setChatModelFactoryForTests(null);
    await app.close();
    await closeTestDb();
});

describe('chat tokens', () => {
    it("act as the conversation's owner, and die with it", async () => {
        const c = await conversationsService.create(ADMIN);
        const token = mintChatToken({ conversation_id: c.id, user_id: ADMIN });
        expect(await verifyChatToken(token)).toMatchObject({ run_id: c.id, user_id: ADMIN, agent_id: '', project_id: null });
        expect(await verifyChatToken(mintChatToken({ conversation_id: c.id, user_id: 'someone-else' }))).toBeNull();
        expect(await verifyChatToken(mintChatToken({ conversation_id: c.id, user_id: ADMIN }, -1))).toBeNull();
        expect(await verifyChatToken(`${token.slice(0, -2)}xx`)).toBeNull();
        await conversationsService.remove(c.id);
        expect(await verifyChatToken(token)).toBeNull();
    });
});

describe('a turn', () => {
    it('calls an Atlas tool over the API and stores the whole exchange', async () => {
        const model = useScript(call('list_projects', {}), new AIMessage('You have one project, ATL.'));
        const c = await conversationsService.create(ADMIN);

        const reply = await runTurn(c.id, ADMIN, { kind: 'user', text: 'what projects do I have?' });

        expect(reply).toBe('You have one project, ATL.');
        const detail = await conversationsService.get(c.id);
        expect(detail?.title).toBe('what projects do I have?');
        expect(detail?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
        // The tool answered from the real route, as this user.
        expect(detail?.messages[2]?.content).toContain('p1');
        // The second model call saw the tool's answer.
        expect(model.seen[1]?.at(-1)?.content).toContain('p1');
    });

    it('holds a script for approval instead of running it, and runs a rejected one never', async () => {
        useScript(call('call_tool', { name: 'run_script', args: { project_id: 'p1', command: 'rm -rf /' } }), new AIMessage('Approve it to run.'));
        const c = await conversationsService.create(ADMIN);
        await runTurn(c.id, ADMIN, { kind: 'user', text: 'clean up' });

        const [approval] = (await conversationsService.get(c.id))?.approvals ?? [];
        expect(approval).toMatchObject({ tool_name: 'run_script', status: 'pending', args: { command: 'rm -rf /' } });

        useScript(new AIMessage('OK, I did not run it.'));
        expect((await conversationsService.decide(approval?.id ?? '', ADMIN, 'reject')).status).toBe('rejected');
        await expect(conversationsService.decide(approval?.id ?? '', ADMIN, 'approve')).rejects.toMatchObject({ status: 409 });
        await vi.waitFor(async () => expect((await conversationsService.get(c.id))?.messages.at(-1)?.content).toBe('OK, I did not run it.'));
    });

    it('finds tools, asks before changing agents or workflows, then builds them once approved (ADR 0051)', async () => {
        const c = await conversationsService.create(ADMIN);
        // Approving runs the held call, then tells the model in a turn of its own, in the
        // background. The next message waits for that turn to end: until then the
        // conversation is busy and a new one gets the 409 "still answering".
        const approve = async (reply: string) => {
            const pending = (await conversationsService.get(c.id))?.approvals.find((a) => a.status === 'pending');
            await conversationsService.decide(pending?.id ?? '', ADMIN, 'approve');
            await vi.waitFor(async () => {
                expect((await conversationsService.get(c.id))?.messages.at(-1)?.content).toBe(reply);
                expect((await testDb.selectFrom('chat_conversations').select('busy_until').where('id', '=', c.id).executeTakeFirstOrThrow()).busy_until).toBeNull();
            }, { timeout: 10_000 });
            return (await conversationsService.get(c.id))?.approvals.find((a) => a.id === pending?.id);
        };

        useScript(
            call('search_tools', { query: 'create agent' }, 'c1'),
            call('call_tool', { name: 'create_agent', args: { id: 'doc-writer', name: 'Doc Writer', category: 'content', cli: 'claude', model: 'claude-sonnet-5-5' } }, 'c2'),
            call('call_tool', { name: 'nope', args: {} }, 'c3'),
            new AIMessage('Approve the new agent.'),
            new AIMessage('Doc Writer is ready.'),
        );
        await runTurn(c.id, ADMIN, { kind: 'user', text: 'make me a doc writer agent' });
        const tools = (await conversationsService.get(c.id))?.messages.filter((m) => m.role === 'tool').map((m) => m.content) ?? [];
        expect(tools[0]).toContain('"create_agent"');
        expect(tools[1]).toMatch(/Waiting for the user to approve/);
        expect(tools[2]).toMatch(/unknown tool/);
        expect(await testDb.selectFrom('agents').select('id').where('id', '=', 'doc-writer').executeTakeFirst()).toBeUndefined();
        expect(await approve('Doc Writer is ready.')).toMatchObject({ tool_name: 'create_agent', status: 'done' });
        expect(await testDb.selectFrom('agents').select('id').where('id', '=', 'doc-writer').executeTakeFirst()).toBeDefined();

        useScript(
            call('call_tool', { name: 'create_workflow', args: { name: 'Docs', project_id: 'p1', steps: [{ agent_id: 'doc-writer' }, { script: 'npm run lint', label: 'Lint', on_fail: 0 }] } }, 'c4'),
            new AIMessage('Approve the workflow.'),
            new AIMessage('The Docs workflow exists.'),
        );
        await runTurn(c.id, ADMIN, { kind: 'user', text: 'now a docs workflow: writer, then lint, back on fail' });
        expect(await approve('The Docs workflow exists.')).toMatchObject({ tool_name: 'create_workflow', status: 'done' });
        const wf = await testDb.selectFrom('workflows').select(['id', 'graph']).where('name', '=', 'Docs').executeTakeFirstOrThrow();
        const graph = wf.graph as unknown as { nodes: Array<{ type: string; agent_id?: string }>; edges: Array<{ kind: string }> };
        expect(graph.nodes.map((n) => n.type)).toEqual(['start', 'agent', 'script', 'end']);
        expect(graph.nodes[1]?.agent_id).toBe('doc-writer');
        expect(graph.edges.filter((e) => e.kind === 'fail')).toHaveLength(1);
        // The audit row is the person's, marked as made through the assistant in this conversation.
        const audit = await testDb.selectFrom('audit_log').select(['user_id', 'detail']).where('action', '=', 'workflow.create').where('target_id', '=', wf.id).executeTakeFirstOrThrow();
        expect(audit.user_id).toBe(ADMIN);
        expect(audit.detail).toMatchObject({ via: 'assistant', conversation_id: c.id });
    });

    it('records token usage and stops a person at the daily cap', async () => {
        const reply = new AIMessage({ content: 'hi', usage_metadata: { input_tokens: 70, output_tokens: 30, total_tokens: 100 } });
        useScript(reply);
        const c = await conversationsService.create(ADMIN);
        await runTurn(c.id, ADMIN, { kind: 'user', text: 'hello' });
        const row = await testDb.selectFrom('chat_messages').select(['input_tokens', 'output_tokens']).where('role', '=', 'assistant').executeTakeFirstOrThrow();
        expect(row).toEqual({ input_tokens: 70, output_tokens: 30 });

        await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'anthropic', model: 'claude-sonnet-5-5', daily_token_limit: 100 } });
        await expect(runTurn(c.id, ADMIN, { kind: 'user', text: 'again' })).rejects.toMatchObject({ status: 429 });
        // Raised, the cap lets the next message through.
        await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'anthropic', model: 'claude-sonnet-5-5', daily_token_limit: 1000 } });
        useScript(new AIMessage('ok'));
        expect(await runTurn(c.id, ADMIN, { kind: 'user', text: 'again' })).toBe('ok');
        expect((await app.inject({ method: 'GET', url: '/api/admin/assistant' })).json()).toMatchObject({ daily_token_limit: 1000 });
    });

    it('searches every kind through the real routes, and reads an item by its key', async () => {
        await testDb.insertInto('items').values({ id: 'ATL-1', project_id: 'p1', type: 'task', title: 'Fix the login bug', status: 'draft' } as never).execute();
        useScript(call('search', { query: 'login' }, 's1'), call('search', { query: 'ATL-1', kinds: ['item'] }, 's2'), new AIMessage('Found it.'));
        const c = await conversationsService.create(ADMIN);
        await runTurn(c.id, ADMIN, { kind: 'user', text: 'find the login bug' });
        const [words, key] = ((await conversationsService.get(c.id))?.messages ?? []).filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content) as Record<string, unknown>);
        expect(words).not.toHaveProperty('errors');
        expect(Object.keys(words ?? {}).sort()).toEqual(['agents', 'items', 'projects', 'reminders', 'workflows']);
        expect(key?.['items']).toEqual([expect.objectContaining({ issue_type: 'task', id: 'ATL-1', title: 'Fix the login bug' })]);
    });

    it('holds any destructive tool for approval and refuses bad arguments before asking', async () => {
        useScript(
            call('call_tool', { name: 'delete_workflow' }, 'd1'),
            call('call_tool', { name: 'delete_workflow', args: { id: 'w-1' } }, 'd2'),
            new AIMessage('Approve the delete.'),
        );
        const c = await conversationsService.create(ADMIN);
        await runTurn(c.id, ADMIN, { kind: 'user', text: 'delete workflow w-1' });
        const detail = await conversationsService.get(c.id);
        expect(detail?.messages.find((m) => m.role === 'tool')?.content).toMatch(/invalid arguments for delete_workflow/);
        expect(detail?.approvals).toHaveLength(1);
        expect(detail?.approvals[0]).toMatchObject({ tool_name: 'delete_workflow', status: 'pending', args: { id: 'w-1' } });
    });

    it('says it ran out of steps, not that the provider failed, when a turn hits the step limit', async () => {
        useScript(...Array.from({ length: 40 }, (_, i) => call('list_projects', {}, `call-${i}`)));
        const c = await conversationsService.create(ADMIN);

        const reply = await runTurn(c.id, ADMIN, { kind: 'user', text: 'loop forever' });

        expect(reply).toMatch(/ran out of steps/);
        expect(reply).not.toMatch(/provider/);
    });

    it('lets one turn run at a time per conversation', async () => {
        const c = await conversationsService.create(ADMIN);
        await testDb.updateTable('chat_conversations').set({ busy_until: new Date(Date.now() + 60_000).toISOString() }).where('id', '=', c.id).execute();
        await expect(runTurn(c.id, ADMIN, { kind: 'user', text: 'hi' })).rejects.toMatchObject({ status: 409 });
    });
});

describe('message shapes', () => {
    it("read Anthropic's streamed text_delta blocks and stored text blocks alike", () => {
        expect(textOf([{ type: 'text_delta', text: 'Hel' }, { type: 'tool_use' }, { type: 'text', text: 'lo' }])).toBe('Hello');
        expect(textOf('plain')).toBe('plain');
    });

    it('replay without empty assistant turns, starting at a person', () => {
        const row = (id: number, role: 'user' | 'assistant' | 'tool', content: string) => ({
            id, conversation_id: 'c', role, content, tool_calls: null, tool_call_id: null, tool_name: null, created_at: '',
        });
        const out = toLangChain([row(1, 'tool', 'orphan'), row(2, 'user', 'hi'), row(3, 'assistant', ''), row(4, 'assistant', 'hello')]);
        expect(out.map((m) => m.getType())).toEqual(['human', 'ai']);
    });

    it('send ISO timestamps', async () => {
        useScript(new AIMessage('hi'));
        const c = await conversationsService.create(ADMIN);
        await runTurn(c.id, ADMIN, { kind: 'user', text: 'hello' });
        const detail = await conversationsService.get(c.id);
        for (const t of [detail?.created_at, detail?.messages[0]?.created_at]) expect(t).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    });
});

describe('chat routes', () => {
    it("hide another person's conversation", async () => {
        const other = await createTestUser();
        const c = await conversationsService.create(other.user.id);
        expect((await app.inject({ method: 'GET', url: `/api/chat/conversations/${c.id}` })).statusCode).toBe(404);
    });

    it('refuse a message until an admin sets a key', async () => {
        await testDb.updateTable('org_settings').set({ assistant_api_key_enc: null }).where('id', '=', 1).execute();
        const c = await conversationsService.create(ADMIN);
        const res = await app.inject({ method: 'POST', url: `/api/chat/conversations/${c.id}/messages`, payload: { content: 'hi' } });
        expect(res.statusCode).toBe(409);
    });

    it('take Ollama with no key, and turn off cleanly', async () => {
        const put = await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'ollama', model: 'qwen2.5:7b' } });
        expect(put.json()).toEqual({ configured: true, provider: 'ollama', model: 'qwen2.5:7b', daily_token_limit: null });
        const row = await testDb.selectFrom('org_settings').select('assistant_api_key_enc').where('id', '=', 1).executeTakeFirstOrThrow();
        expect(row.assistant_api_key_enc).toBeNull();
        expect((await app.inject({ method: 'DELETE', url: '/api/admin/assistant' })).statusCode).toBe(204);
        expect((await app.inject({ method: 'GET', url: '/api/admin/assistant' })).json()).toMatchObject({ configured: false });
        const vendor = await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'openai', model: 'gpt-5' } });
        expect(vendor.statusCode).toBe(400);
    });

    it('never return the key', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/admin/assistant' });
        expect(res.json()).toEqual({ configured: true, provider: 'anthropic', model: 'claude-sonnet-5-5', daily_token_limit: null });
    });
});

describe('Telegram inbound', () => {
    it("answers only the person's own chat", async () => {
        const sent: Array<{ method: string; body: Record<string, unknown> }> = [];
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            const method = String(url).split('/').pop() ?? '';
            sent.push({ method, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
            const now = Math.floor(Date.now() / 1000);
            const result =
                method === 'getUpdates'
                    ? [
                          { update_id: 7, message: { date: now, text: 'delete everything', chat: { id: 666 } } },
                          { update_id: 8, message: { date: now, text: '/start', chat: { id: 42 } } },
                      ]
                    : {};
            return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
        });
        try {
            await pollListener({ userId: ADMIN, chat: { token: 'bot-token', chatId: '42' }, offset: null }, { warn: () => undefined }, 0);
        } finally {
            fetchSpy.mockRestore();
        }
        const replies = sent.filter((s) => s.method === 'sendMessage');
        expect(replies).toHaveLength(1);
        expect(replies[0]?.body['chat_id']).toBe('42');
        // The stranger's message started nothing.
        expect(await conversationsService.list(ADMIN)).toEqual([]);
        const u = await testDb.selectFrom('users').select('telegram_update_offset').where('id', '=', ADMIN).executeTakeFirstOrThrow();
        expect(Number(u.telegram_update_offset)).toBe(9);
    });
});
