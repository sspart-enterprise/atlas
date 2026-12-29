// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { App } from '../../http/app.js';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import { TEST_USER_ID, buildTestApp, ensureTestSession } from '../../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../../tests/_pg-db.js';
import { insertProject } from '../../../tests/_items.js';
import { seal } from '../user-preferences.js';
import { conversationsService } from './conversations.js';
import { setChatModelFactoryForTests } from './settings.js';
import { pollCycle, startTelegramInbound, stopTelegramInbound } from './telegram-inbound.js';
import { sendTelegramText, telegramCall, telegramChatOf } from './telegram-send.js';

// ADR 0050 — the Telegram side against a fake Bot API (ATLAS_TELEGRAM_API_BASE
// is not needed: fetch to api.telegram.org is intercepted; loopback API calls
// pass through to the real test server).

class ScriptedModel extends BaseChatModel {
    constructor(private readonly script: AIMessage[]) {
        super({});
    }
    _llmType(): string {
        return 'scripted';
    }
    override bindTools(): never {
        return this as never;
    }
    async _generate(_m: BaseMessage[]): Promise<ChatResult> {
        const message = this.script.shift() ?? new AIMessage('(script ended)');
        return { generations: [{ message, text: typeof message.content === 'string' ? message.content : '' }] };
    }
}
const useScript = (...m: AIMessage[]) => setChatModelFactoryForTests(() => new ScriptedModel(m));
const call = (name: string, args: Record<string, unknown>) => new AIMessage({ content: '', tool_calls: [{ id: `c-${name}`, name, args, type: 'tool_call' }] });

const ADMIN = TEST_USER_ID.admin;
const CHAT = '42';
let app: App;
let updates: unknown[] = [];
let sent: Array<{ method: string; body: Record<string, unknown> }> = [];
let failSend = false;
const realFetch = globalThis.fetch;
const log = { warn: vi.fn() };

beforeAll(async () => {
    app = await buildTestApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    process.env['API_PORT'] = String((app.server.address() as AddressInfo).port);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        if (!String(url).includes('api.telegram.org')) return realFetch(url, init);
        const method = String(url).split('/').pop() ?? '';
        sent.push({ method, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
        if (method === 'brokenMethod') return new Response('<html>502</html>', { status: 502 });
        if (failSend && method === 'sendMessage') return new Response(JSON.stringify({ ok: false, description: 'blocked' }), { status: 403 });
        const result = method === 'getUpdates' ? updates.splice(0) : {};
        return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    });
});
beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
    await insertProject('p1', 'ATL');
    await testDb.updateTable('org_settings').set({ assistant_api_key_enc: seal('sk-test') }).where('id', '=', 1).execute();
    await testDb.updateTable('users').set({ notify_provider: 'telegram', notify_token_enc: seal('bot-token'), notify_chat_id: CHAT }).where('id', '=', ADMIN).execute();
    await testDb.deleteFrom('cluster_ticks').where('name', '=', 'assistant-telegram').execute();
    updates = [];
    sent = [];
    failSend = false;
    log.warn.mockClear();
});
afterEach(() => setChatModelFactoryForTests(null));
afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await closeTestDb();
});

const now = () => Math.floor(Date.now() / 1000);
const msg = (id: number, text: string, chat = Number(CHAT), date = now()) => ({ update_id: id, message: { date, text, chat: { id: chat } } });
const cycle = async () => {
    await testDb.deleteFrom('cluster_ticks').where('name', '=', 'assistant-telegram').execute();
    await pollCycle(log, async () => undefined, 0);
};
const texts = () => sent.filter((s) => s.method === 'sendMessage').map((s) => String(s.body['text']));

describe('Telegram inbound', () => {
    it('answers a message from the configured chat in the Telegram thread', async () => {
        useScript(new AIMessage('Hello from Atlas'));
        updates = [msg(1, 'hi there')];
        await cycle();
        await vi.waitFor(() => expect(texts()).toContain('Hello from Atlas'));
        expect(sent.some((s) => s.method === 'sendChatAction')).toBe(true);
        const [conv] = await conversationsService.list(ADMIN);
        expect(conv).toMatchObject({ source: 'telegram' });
        const u = await testDb.selectFrom('users').select('telegram_update_offset').where('id', '=', ADMIN).executeTakeFirstOrThrow();
        expect(Number(u.telegram_update_offset)).toBe(2);
    });

    it('skips stale messages, greets /start and says when it is still busy', async () => {
        updates = [msg(1, 'old', Number(CHAT), now() - 3600), msg(2, '/start')];
        await cycle();
        expect(texts()).toEqual([expect.stringMatching(/Atlas Assistant/)]);

        const conv = await conversationsService.telegramConversation(ADMIN);
        await testDb.updateTable('chat_conversations').set({ busy_until: new Date(Date.now() + 60_000).toISOString() }).where('id', '=', conv).execute();
        updates = [msg(3, 'another')];
        await cycle();
        expect(texts().at(-1)).toMatch(/Still working/);
    });

    it('tells the person when they hit the daily cap', async () => {
        await testDb.updateTable('org_settings').set({ assistant_daily_token_limit: 1 }).where('id', '=', 1).execute();
        const conv = await conversationsService.telegramConversation(ADMIN);
        await testDb.insertInto('chat_messages').values({ conversation_id: conv, role: 'assistant', content: 'x', output_tokens: 5 }).execute();
        updates = [msg(1, 'more')];
        await cycle();
        expect(texts().at(-1)).toMatch(/allowance/);
    });

    it('sends approvals as buttons and acts on the press', async () => {
        useScript(call('call_tool', { name: 'run_script', args: { project_id: 'p1', command: 'ls' } }), new AIMessage('Approve it below.'), new AIMessage('It was rejected.'));
        updates = [msg(1, 'list files')];
        await cycle();
        await vi.waitFor(() => expect(sent.some((s) => s.body['reply_markup'])).toBe(true));
        const prompt = sent.find((s) => s.body['reply_markup']);
        expect(String(prompt?.body['text'])).toMatch(/Run this on your runner\?\n\nls/);
        const [approval] = (await conversationsService.get(await conversationsService.telegramConversation(ADMIN)))?.approvals ?? [];

        await vi.waitFor(async () => expect((await testDb.selectFrom('chat_conversations').select('busy_until').executeTakeFirstOrThrow()).busy_until).toBeNull());
        updates = [{ update_id: 2, callback_query: { id: 'q1', data: `reject:${approval?.id}`, message: { chat: { id: Number(CHAT) } } } }];
        await cycle();
        expect(sent.some((s) => s.method === 'answerCallbackQuery')).toBe(true);
        expect(texts()).toContain('Rejected.');
        await vi.waitFor(() => expect(texts()).toContain('It was rejected.'));

        // A second press on a decided approval says so; junk data is ignored.
        updates = [
            { update_id: 3, callback_query: { id: 'q2', data: `approve:${approval?.id}`, message: { chat: { id: Number(CHAT) } } } },
            { update_id: 4, callback_query: { id: 'q3', data: 'nonsense', message: { chat: { id: Number(CHAT) } } } },
        ];
        await cycle();
        expect(texts().at(-1)).toMatch(/already decided/);
    });

    it('summarises a non-script approval and approves from a button', async () => {
        useScript(call('call_tool', { name: 'delete_item', args: { id: 'ATL-9', issue_type: 'task' } }), new AIMessage('Approve?'), new AIMessage('Done.'));
        updates = [msg(1, 'delete ATL-9')];
        await cycle();
        await vi.waitFor(() => expect(sent.some((s) => String(s.body['text']).startsWith('Allow delete_item?'))).toBe(true));
        const [approval] = (await conversationsService.get(await conversationsService.telegramConversation(ADMIN)))?.approvals ?? [];
        await vi.waitFor(async () => expect((await testDb.selectFrom('chat_conversations').select('busy_until').executeTakeFirstOrThrow()).busy_until).toBeNull());
        updates = [{ update_id: 2, callback_query: { id: 'q1', data: `approve:${approval?.id}`, message: { chat: { id: Number(CHAT) } } } }];
        await cycle();
        expect(texts()).toContain('Approved, running it…');
    });

    it('ignores other chats and logs a failing handler', async () => {
        updates = [msg(1, 'from a stranger', 666), { update_id: 2, callback_query: { id: 'x', data: 'approve:1', message: { chat: { id: 666 } } } }];
        await cycle();
        expect(texts()).toEqual([]);
        expect(await conversationsService.list(ADMIN)).toEqual([]);

        failSend = true;
        updates = [msg(3, '/start')];
        await cycle();
        expect(log.warn).toHaveBeenCalledWith(expect.anything(), '[assistant] Telegram update failed');
    });

    it('waits when the assistant is off or nobody uses Telegram, and logs a failed poll', async () => {
        const pause = vi.fn(async () => undefined);
        await testDb.updateTable('org_settings').set({ assistant_api_key_enc: null }).where('id', '=', 1).execute();
        await pollCycle(log, pause, 0);
        expect(pause).toHaveBeenCalledWith(2000);

        await testDb.updateTable('org_settings').set({ assistant_api_key_enc: seal('sk-test') }).where('id', '=', 1).execute();
        await testDb.updateTable('users').set({ notify_provider: 'email' }).execute();
        await testDb.deleteFrom('cluster_ticks').execute();
        await pollCycle(log, pause, 0);
        expect(pause).toHaveBeenLastCalledWith(20_000);

        await testDb.updateTable('users').set({ notify_provider: 'telegram' }).where('id', '=', ADMIN).execute();
        await testDb.deleteFrom('cluster_ticks').execute();
        updates = 'not an array' as never;
        await pollCycle(log, pause, 0);
        expect(log.warn).toHaveBeenCalledWith(expect.anything(), '[assistant] Telegram poll failed');
    });

    it('starts once and stops', async () => {
        await testDb.updateTable('org_settings').set({ assistant_api_key_enc: null }).where('id', '=', 1).execute();
        const warn = vi.fn();
        startTelegramInbound({ warn } as never);
        startTelegramInbound({ warn } as never);
        stopTelegramInbound();
        expect(warn).not.toHaveBeenCalled();
    });
});

describe('Telegram sending', () => {
    it('finds the person’s bot only when Telegram is their channel', async () => {
        expect(await telegramChatOf(ADMIN)).toEqual({ token: 'bot-token', chatId: CHAT });
        await testDb.updateTable('users').set({ notify_provider: 'email' }).where('id', '=', ADMIN).execute();
        expect(await telegramChatOf(ADMIN)).toBeNull();
    });

    it('splits a long reply at Telegram’s limit, and raises a refused call', async () => {
        await sendTelegramText({ token: 't', chatId: CHAT }, 'x'.repeat(5000));
        expect(texts().map((t) => t.length)).toEqual([4096, 904]);
        await sendTelegramText({ token: 't', chatId: CHAT }, '');
        expect(texts().at(-1)).toBe('…');
        failSend = true;
        await expect(telegramCall('t', 'sendMessage', {})).rejects.toThrow(/Telegram API error 403: blocked/);
        // A gateway's HTML error page has no JSON description.
        await expect(telegramCall('t', 'brokenMethod', {})).rejects.toThrow('Telegram API error 502: no description');
    });
});
