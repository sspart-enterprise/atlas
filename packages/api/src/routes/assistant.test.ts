// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../http/app.js';
import { AIMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatOpenAI } from '@langchain/openai';
import { TEST_USER_ID, buildTestApp, createTestUser, ensureTestSession } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { conversationsService } from '../services/assistant/conversations.js';
import { chatModel, setChatModelFactoryForTests } from '../services/assistant/settings.js';
import { seal } from '../services/user-preferences.js';

// ADR 0050 — the assistant's REST surface: the org key (write-only), a
// person's conversations, and deciding approvals.

class Fixed extends BaseChatModel {
    constructor(private readonly reply: string | Error) {
        super({});
    }
    _llmType(): string {
        return 'fixed';
    }
    override bindTools(): never {
        return this as never;
    }
    async _generate(): Promise<ChatResult> {
        if (this.reply instanceof Error) throw this.reply;
        return { generations: [{ message: new AIMessage(this.reply), text: this.reply }] };
    }
}

let app: App;
const ADMIN = TEST_USER_ID.admin;
const KEY = { provider: 'anthropic', model: 'claude-sonnet-5-5', api_key: 'sk-ant-test' };

beforeAll(async () => {
    app = await buildTestApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
});
afterEach(() => setChatModelFactoryForTests(null));
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

describe('Admin → AI Assistant', () => {
    it('stores the key write-only, audits it, and turns off cleanly', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/admin/assistant' })).json()).toEqual({ configured: false, provider: 'anthropic', model: 'claude-sonnet-5-5', daily_token_limit: null });
        expect((await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'anthropic', model: 'm' } })).statusCode).toBe(400);
        const put = await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: KEY });
        expect(put.json()).toEqual({ configured: true, provider: 'anthropic', model: 'claude-sonnet-5-5', daily_token_limit: null });
        expect(put.body).not.toContain('sk-ant-test');
        // A model change keeps the stored key; a provider change needs a new one.
        expect((await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'anthropic', model: 'claude-opus-5-5' } })).json()).toMatchObject({ configured: true, model: 'claude-opus-5-5' });
        expect((await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'openai', model: 'gpt-5' } })).statusCode).toBe(400);

        const audit = await testDb.selectFrom('audit_log').select('detail').where('action', '=', 'org.update').orderBy('id').execute();
        expect(audit.map((a) => a.detail)).toEqual([{ assistant_api_key: { from: 'unset', to: 'set' } }]);

        expect((await app.inject({ method: 'DELETE', url: '/api/admin/assistant' })).statusCode).toBe(204);
        expect((await app.inject({ method: 'GET', url: '/api/admin/assistant' })).json()).toMatchObject({ configured: false });
        // Turning it off twice audits once.
        await app.inject({ method: 'DELETE', url: '/api/admin/assistant' });
        expect(await testDb.selectFrom('audit_log').select('id').where('action', '=', 'org.update').execute()).toHaveLength(2);
    });

    it('tests the key with one call and reports the provider’s answer', async () => {
        expect((await app.inject({ method: 'POST', url: '/api/admin/assistant/test' })).statusCode).toBe(409);
        await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: KEY });
        setChatModelFactoryForTests(() => new Fixed('ok'));
        expect((await app.inject({ method: 'POST', url: '/api/admin/assistant/test' })).json()).toEqual({ ok: true, message: 'The provider answered.' });
        setChatModelFactoryForTests(() => new Fixed(new Error('401 invalid x-api-key')));
        expect((await app.inject({ method: 'POST', url: '/api/admin/assistant/test' })).json()).toEqual({ ok: false, message: '401 invalid x-api-key' });
    });

    it('is for org admins only', async () => {
        const member = await createTestUser();
        const res = await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: KEY, headers: { cookie: member.cookie } });
        expect(res.statusCode).toBe(403);
    });

    it('builds the real provider clients without calling them', async () => {
        await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: KEY });
        expect(await chatModel()).toBeInstanceOf(ChatAnthropic);
        await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'openai', model: 'gpt-5', api_key: 'sk-openai' } });
        expect(await chatModel()).toBeInstanceOf(ChatOpenAI);
        await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'ollama', model: 'qwen2.5:7b' } });
        const ollama = (await chatModel()) as ChatOpenAI;
        expect(ollama).toBeInstanceOf(ChatOpenAI);
        expect(ollama.clientConfig.baseURL).toMatch(/\/v1$/);
        process.env['ATLAS_ANTHROPIC_BASE_URL'] = 'http://127.0.0.1:1';
        process.env['ATLAS_OPENAI_BASE_URL'] = 'http://127.0.0.1:2/v1';
        try {
            await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: KEY });
            expect(((await chatModel()) as ChatAnthropic).apiUrl).toBe('http://127.0.0.1:1');
            await app.inject({ method: 'PUT', url: '/api/admin/assistant', payload: { provider: 'openai', model: 'gpt-5', api_key: 'sk-openai' } });
            expect(((await chatModel()) as ChatOpenAI).clientConfig.baseURL).toBe('http://127.0.0.1:2/v1');
        } finally {
            delete process.env['ATLAS_ANTHROPIC_BASE_URL'];
            delete process.env['ATLAS_OPENAI_BASE_URL'];
        }
    });
});

describe('Chat', () => {
    beforeEach(async () => {
        await testDb.updateTable('org_settings').set({ assistant_api_key_enc: seal('sk-test') }).where('id', '=', 1).execute();
    });

    it('creates, lists, reads and deletes a conversation', async () => {
        const created = await app.inject({ method: 'POST', url: '/api/chat/conversations', payload: {} });
        expect(created.statusCode).toBe(201);
        const { id } = created.json() as { id: string };
        expect((await app.inject({ method: 'GET', url: '/api/chat/conversations' })).json()).toEqual([expect.objectContaining({ id, title: 'New chat', source: 'web' })]);
        expect((await app.inject({ method: 'GET', url: `/api/chat/conversations/${id}` })).json()).toMatchObject({ id, messages: [], approvals: [] });
        expect((await app.inject({ method: 'DELETE', url: `/api/chat/conversations/${id}` })).statusCode).toBe(204);
        expect((await app.inject({ method: 'GET', url: `/api/chat/conversations/${id}` })).statusCode).toBe(404);
    });

    it('accepts a message, answers in the background, and refuses a second one meanwhile', async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => (release = r));
        class Slow extends Fixed {
            override async _generate(): Promise<ChatResult> {
                await gate;
                return super._generate();
            }
        }
        setChatModelFactoryForTests(() => new Slow('Hi!'));
        const { id } = (await app.inject({ method: 'POST', url: '/api/chat/conversations', payload: {} })).json() as { id: string };
        const res = await app.inject({ method: 'POST', url: `/api/chat/conversations/${id}/messages`, payload: { content: 'hello' } });
        expect(res.statusCode).toBe(202);
        const busy = await app.inject({ method: 'POST', url: `/api/chat/conversations/${id}/messages`, payload: { content: 'again' } });
        expect(busy.statusCode).toBe(409);
        release();
        await vi.waitFor(async () => {
            const d = (await app.inject({ method: 'GET', url: `/api/chat/conversations/${id}` })).json() as { messages: Array<{ role: string; content: string }> };
            expect(d.messages.map((m) => [m.role, m.content])).toEqual([
                ['user', 'hello'],
                ['assistant', 'Hi!'],
            ]);
        });
        expect((await app.inject({ method: 'GET', url: '/api/chat/conversations' })).json()).toEqual([expect.objectContaining({ title: 'hello' })]);
    });

    it('says sorry when the provider fails, and keeps the conversation usable', async () => {
        setChatModelFactoryForTests(() => new Fixed(new Error('overloaded')));
        const c = await conversationsService.create(ADMIN);
        await app.inject({ method: 'POST', url: `/api/chat/conversations/${c.id}/messages`, payload: { content: 'hi' } });
        await vi.waitFor(async () => {
            const d = await conversationsService.get(c.id);
            expect(d?.messages.at(-1)?.content).toBe(
            "Sorry, I couldn't finish that: the AI provider returned an error. An admin can check Admin → Assistant.",
        );
        });
    });

    it('decides an approval once, and only its owner can', async () => {
        setChatModelFactoryForTests(() => new Fixed('Noted.'));
        const c = await conversationsService.create(ADMIN);
        const [row] = await testDb
            .insertInto('chat_approvals')
            .values({ conversation_id: c.id, tool_name: 'delete_item', args: JSON.stringify({ id: 'ATL-9', issue_type: 'task' }) })
            .returning('id')
            .execute();
        const other = await createTestUser();
        expect((await app.inject({ method: 'POST', url: `/api/chat/approvals/${row?.id}`, payload: { decision: 'approve' }, headers: { cookie: other.cookie } })).statusCode).toBe(404);
        const res = await app.inject({ method: 'POST', url: `/api/chat/approvals/${row?.id}`, payload: { decision: 'reject' } });
        expect(res.json()).toMatchObject({ status: 'rejected' });
        expect((await app.inject({ method: 'POST', url: `/api/chat/approvals/${row?.id}`, payload: { decision: 'approve' } })).statusCode).toBe(409);
        await vi.waitFor(async () => expect((await conversationsService.get(c.id))?.messages.at(-1)?.content).toBe('Noted.'));
    });

    it('waits for a running turn before reporting a decision', async () => {
        setChatModelFactoryForTests(() => new Fixed('Done after the wait.'));
        const c = await conversationsService.create(ADMIN);
        await testDb.updateTable('chat_conversations').set({ busy_until: new Date(Date.now() + 1000).toISOString() }).where('id', '=', c.id).execute();
        const [row] = await testDb.insertInto('chat_approvals').values({ conversation_id: c.id, tool_name: 'delete_item', args: '{}' }).returning('id').execute();
        await conversationsService.decide(row?.id ?? '', ADMIN, 'reject');
        await vi.waitFor(async () => expect((await conversationsService.get(c.id))?.messages.at(-1)?.content).toBe('Done after the wait.'), { timeout: 8000 });
    }, 15_000);
});
