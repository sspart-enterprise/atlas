// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createApp, type App } from '../../http/app.js';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import { TEST_USER_ID, buildTestApp, createTestUser, ensureTestSession } from '../../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../../tests/_pg-db.js';
import { insertProject } from '../../../tests/_items.js';
import { seal } from '../user-preferences.js';
import { conversationsService } from './conversations.js';
import { assistantDeliver } from './deliver.js';
import { setChatModelFactoryForTests } from './settings.js';
import { atlasUserFor, handleEnvelope, restartSlackInbound, startSlackInbound, stopSlackInbound, type ISlackEnvelope } from './slack.js';
import { clearSlackApp, getSlackAppSettings, sendSlackText, setSlackApp, slackApiBase, slackCall, slackChatOf, slackDmOf } from './slack-send.js';

// ADR 0052 — Slack as a chat channel, against a fake Slack: its Web API
// (ATLAS_SLACK_API_URL) and a Socket Mode WebSocket, both on loopback.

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
const ADMIN_EMAIL = 'admin@atlas.test';
let app: App;
let slack: App;
let calls: Array<{ method: string; auth: string; body: Record<string, unknown> }> = [];
let emails: Record<string, string | undefined> = {};
let failAuth = false;
let sockets: Array<{ send: (s: string) => void; close: () => void }> = [];
let acks: string[] = [];
const log = { warn: vi.fn(), info: vi.fn() };

beforeAll(async () => {
    slack = createApp({ logger: false });
    slack.websocket('/socket', {}, (socket) => {
        sockets.push(socket);
        socket.on('message', (raw: Buffer) => acks.push((JSON.parse(String(raw)) as { envelope_id: string }).envelope_id));
        socket.send(JSON.stringify({ type: 'hello' }));
    });
    slack.get('/files/:name', async (req, reply) => {
        const { name } = req.params as { name: string };
        if (req.headers.authorization !== 'Bearer xoxb-bot') return reply.status(403).send('');
        return name === 'gone.png' ? reply.status(404).send('') : reply.type('image/png').send(Buffer.from('PNG'));
    });
    // A gateway's HTML error page: no JSON, no `error`.
    slack.post('/html/:method', async (_req, reply) => reply.status(502).type('text/html').send('<html>bad gateway</html>'));
    slack.post('/api/:method', async (req) => {
        const { method } = req.params as { method: string };
        const body = (req.body ?? {}) as Record<string, unknown>;
        calls.push({ method, auth: String(req.headers.authorization), body });
        if (method === 'auth.test') return failAuth ? { ok: false, error: 'invalid_auth' } : { ok: true, team: 'Acme', team_id: 'T1' };
        if (method === 'apps.connections.open') return { ok: true, url: `ws://127.0.0.1:${(slack.server.address() as AddressInfo).port}/socket` };
        if (method === 'users.info') return { ok: true, user: { profile: { email: emails[String(body['user'])] } } };
        return { ok: true };
    });
    await slack.listen({ port: 0, host: '127.0.0.1' });
    process.env['ATLAS_SLACK_API_URL'] = `http://127.0.0.1:${(slack.server.address() as AddressInfo).port}/api`;

    app = await buildTestApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    process.env['API_PORT'] = String((app.server.address() as AddressInfo).port);
});
beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
    await insertProject('p1', 'ATL');
    await testDb.updateTable('users').set({ email: ADMIN_EMAIL }).where('id', '=', ADMIN).execute();
    await testDb
        .updateTable('org_settings')
        .set({ assistant_api_key_enc: seal('sk-test'), slack_bot_token_enc: seal('xoxb-bot'), slack_app_token_enc: seal('xapp-app'), slack_team_name: 'Acme' })
        .where('id', '=', 1)
        .execute();
    calls = [];
    emails = { U1: 'Admin@Atlas.test', U2: 'stranger@else.where', U3: undefined };
    failAuth = false;
    acks = [];
    log.warn.mockClear();
});
afterEach(() => {
    setChatModelFactoryForTests(null);
    stopSlackInbound();
});
afterAll(async () => {
    delete process.env['ATLAS_SLACK_API_URL'];
    await app.close();
    await slack.close();
    await closeTestDb();
});

const APP = { botToken: 'xoxb-bot', appToken: 'xapp-app', teamId: null };
const posts = () => calls.filter((c) => c.method === 'chat.postMessage').map((c) => c.body);
const texts = () => posts().map((b) => String(b['text']));
const dm = (user: string, text: string, extra: Record<string, unknown> = {}): ISlackEnvelope => ({
    envelope_id: 'e1',
    type: 'events_api',
    payload: { event: { type: 'message', channel_type: 'im', user, text, ...extra } },
});
const idle = async (convId: string) =>
    vi.waitFor(async () => expect((await testDb.selectFrom('chat_conversations').select('busy_until').where('id', '=', convId).executeTakeFirstOrThrow()).busy_until).toBeNull());

describe('Slack app settings', () => {
    it('checks the bot token, stores both sealed, and clears', async () => {
        await clearSlackApp();
        expect(await getSlackAppSettings()).toEqual({ configured: false, team_name: null });
        expect(await setSlackApp('xoxb-new', 'xapp-new')).toEqual({ configured: true, team_name: 'Acme' });
        expect(calls.at(-1)).toMatchObject({ method: 'auth.test', auth: 'Bearer xoxb-new' });
        const row = await testDb.selectFrom('org_settings').select(['slack_bot_token_enc', 'slack_team_id']).executeTakeFirstOrThrow();
        expect(row.slack_bot_token_enc).not.toContain('xoxb-new');
        expect(row.slack_team_id).toBe('T1');
        failAuth = true;
        await expect(setSlackApp('xoxb-bad', 'xapp-x')).rejects.toThrow(/Slack refused the bot token: Slack API error 200: invalid_auth/);
        expect(slackApiBase()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api$/);
        const base = process.env['ATLAS_SLACK_API_URL'];
        delete process.env['ATLAS_SLACK_API_URL'];
        expect(slackApiBase()).toBe('https://slack.com/api');
        process.env['ATLAS_SLACK_API_URL'] = base;
    });

    it('is set over the admin API, audited, and admin only', async () => {
        await clearSlackApp();
        const put = await app.inject({ method: 'PUT', url: '/api/admin/assistant/slack', payload: { bot_token: 'xoxb-1', app_token: 'xapp-1' } });
        expect(put.json()).toEqual({ configured: true, team_name: 'Acme' });
        expect((await app.inject({ method: 'PUT', url: '/api/admin/assistant/slack', payload: { bot_token: 'nope', app_token: 'xapp-1' } })).statusCode).toBe(400);
        expect((await app.inject({ method: 'GET', url: '/api/admin/assistant/slack' })).json()).toEqual({ configured: true, team_name: 'Acme' });
        const member = await createTestUser();
        expect((await app.inject({ method: 'GET', url: '/api/admin/assistant/slack', headers: { cookie: member.cookie } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'DELETE', url: '/api/admin/assistant/slack' })).statusCode).toBe(204);
        await app.inject({ method: 'DELETE', url: '/api/admin/assistant/slack' });
        const audit = await testDb.selectFrom('audit_log').select('detail').where('action', '=', 'org.update').orderBy('id').execute();
        expect(audit.map((a) => a.detail)).toEqual([{ slack_app: { from: 'unset', to: 'set' } }, { slack_app: { from: 'set', to: 'unset' } }]);
    });
});

describe('Slack DMs', () => {
    it('matches the member by email once, answers in the Slack thread', async () => {
        useScript(new AIMessage('Hello from Atlas'));
        expect(await atlasUserFor(APP, 'U1')).toEqual({ id: ADMIN });
        expect((await testDb.selectFrom('users').select('slack_user_id').where('id', '=', ADMIN).executeTakeFirstOrThrow()).slack_user_id).toBe('U1');
        calls = [];
        await handleEnvelope(APP, dm('U1', 'what is queued?'), log);
        const conv = await conversationsService.slackConversation(ADMIN);
        await vi.waitFor(() => expect(texts()).toContain('Hello from Atlas'));
        // Remembered: no second users.info.
        expect(calls.some((c) => c.method === 'users.info')).toBe(false);
        expect(posts().at(-1)).toMatchObject({ channel: 'U1', mrkdwn: false });
        expect((await conversationsService.list(ADMIN))[0]).toMatchObject({ id: conv, source: 'slack', title: 'Slack' });
    });

    it('turns away people with no Atlas account or no email, and greets', async () => {
        await handleEnvelope(APP, dm('U2', 'hi there'), log);
        await handleEnvelope(APP, dm('U3', 'hi there'), log);
        await handleEnvelope(APP, dm('U1', 'hello'), log);
        expect(texts()).toEqual([
            'stranger@else.where has no Atlas account. Ask your Atlas admin to invite you.',
            'I could not see your Slack email, so I cannot tell who you are in Atlas.',
            expect.stringMatching(/^Hi! I am the Atlas Assistant/),
        ]);
        expect(await conversationsService.list(ADMIN)).toEqual([]);
    });

    it('drops events from another workspace once the app’s workspace is known', async () => {
        const app1 = { ...APP, teamId: 'T1' };
        const from = (team_id: string | undefined, user_team?: string): ISlackEnvelope => {
            const e = dm('U1', 'hello', user_team ? { user_team } : {});
            return { ...e, payload: { ...e.payload, ...(team_id ? { team_id } : {}) } };
        };
        await handleEnvelope(app1, from('T2'), log);
        await handleEnvelope(app1, from('T1', 'T2'), log);
        await handleEnvelope(app1, from(undefined), log);
        await handleEnvelope(app1, { type: 'interactive', payload: { type: 'block_actions', team: { id: 'T2' }, user: { id: 'U1' }, actions: [{ action_id: 'approve', value: 'x' }] } }, log);
        expect(posts()).toEqual([]);
        expect(log.warn).toHaveBeenCalledWith({ team_id: 'T2' }, '[assistant] Slack event from another workspace dropped');
        await handleEnvelope(app1, from('T1', 'T1'), log);
        expect(texts()).toEqual([expect.stringMatching(/^Hi! I am the Atlas Assistant/)]);
    });

    it('ignores the app’s own posts, edits, channels and empty messages', async () => {
        await handleEnvelope(APP, dm('U1', 'x', { bot_id: 'B1' }), log);
        await handleEnvelope(APP, dm('U1', 'x', { subtype: 'message_changed' }), log);
        await handleEnvelope(APP, dm('U1', 'x', { channel_type: 'channel' }), log);
        await handleEnvelope(APP, dm('U1', '   '), log);
        await handleEnvelope(APP, { type: 'events_api', payload: { event: { type: 'reaction_added' } } }, log);
        expect(posts()).toEqual([]);
    });

    it('takes shared files, reports ones it cannot fetch, and says when busy or capped', async () => {
        useScript(new AIMessage('Nice screenshot.'));
        const base = slackApiBase().replace(/\/api$/, '');
        await handleEnvelope(APP, dm('U1', '', { subtype: 'file_share', files: [{ name: 'a.png', mimetype: 'image/png', url_private_download: `${base}/files/a.png` }, { name: 'gone.png', mimetype: 'image/png', url_private_download: `${base}/files/gone.png` }, { name: 'nolink.png' }] }), log);
        const conv = await conversationsService.slackConversation(ADMIN);
        await vi.waitFor(() => expect(texts()).toContain('Nice screenshot.'));
        expect(texts()[0]).toBe('I could not take gone.png: download failed (404); nolink.png: no download link');
        expect((await conversationsService.get(conv))?.messages[0]).toMatchObject({ content: 'See the attached file.', attachments: [expect.objectContaining({ filename: 'a.png' })] });
        await idle(conv);

        await testDb.updateTable('chat_conversations').set({ busy_until: new Date(Date.now() + 60_000).toISOString() }).where('id', '=', conv).execute();
        await handleEnvelope(APP, dm('U1', 'again'), log);
        expect(texts().at(-1)).toMatch(/Still working/);
        await testDb.updateTable('chat_conversations').set({ busy_until: null }).where('id', '=', conv).execute();
        await testDb.updateTable('org_settings').set({ assistant_daily_token_limit: 1 }).where('id', '=', 1).execute();
        await testDb.insertInto('chat_messages').values({ conversation_id: conv, role: 'assistant', content: 'x', output_tokens: 9 }).execute();
        await handleEnvelope(APP, dm('U1', 'more'), log);
        expect(texts().at(-1)).toMatch(/allowance/);
    });

    it('posts approvals as buttons and acts on a press by the owner only', async () => {
        useScript(call('call_tool', { name: 'delete_item', args: { id: 'ATL-9', issue_type: 'task' } }), new AIMessage('Approve it in the buttons.'), new AIMessage('Rejected, nothing deleted.'));
        await handleEnvelope(APP, dm('U1', 'delete ATL-9'), log);
        const conv = await conversationsService.slackConversation(ADMIN);
        await vi.waitFor(() => expect(posts().some((b) => b['blocks'])).toBe(true));
        const card = posts().find((b) => b['blocks']);
        expect(String(card?.['text'])).toMatch(/^Allow delete_item\?/);
        const [approval] = (await conversationsService.get(conv))?.approvals ?? [];
        await idle(conv);

        const press = (user: string, action_id: string, value = approval?.id): ISlackEnvelope => ({ type: 'interactive', payload: { type: 'block_actions', user: { id: user }, actions: [{ action_id, value }] } });
        // Someone else (matched to another Atlas user) cannot decide it.
        const other = await createTestUser();
        await testDb.updateTable('users').set({ slack_user_id: 'U9' }).where('id', '=', other.user.id).execute();
        await handleEnvelope(APP, press('U9', 'approve'), log);
        expect(texts().at(-1)).toBe('Approval not found');
        // Junk and unknown members are ignored.
        await handleEnvelope(APP, press('U1', 'shrug'), log);
        await handleEnvelope(APP, press('U2', 'approve'), log);
        await handleEnvelope(APP, press('U1', 'reject'), log);
        expect(texts()).toContain('Rejected.');
        await vi.waitFor(() => expect(texts()).toContain('Rejected, nothing deleted.'));
    });

    it('logs a failing event instead of crashing', async () => {
        await testDb.updateTable('org_settings').set({ slack_bot_token_enc: null }).where('id', '=', 1).execute();
        const broken = { ...APP, botToken: 'xoxb-bot' };
        process.env['ATLAS_SLACK_API_URL'] = 'http://127.0.0.1:1/api';
        try {
            await handleEnvelope(broken, dm('U7', 'hi'), log);
        } finally {
            process.env['ATLAS_SLACK_API_URL'] = `http://127.0.0.1:${(slack.server.address() as AddressInfo).port}/api`;
        }
        expect(log.warn).toHaveBeenCalledWith(expect.anything(), '[assistant] Slack event failed');
    });
});

describe('Slack delivery', () => {
    it('sends scheduled replies to Slack when it is the person’s channel', async () => {
        await testDb.updateTable('users').set({ notify_provider: 'slack', slack_user_id: 'U1' }).where('id', '=', ADMIN).execute();
        expect(await slackChatOf(ADMIN)).toEqual({ token: 'xoxb-bot', channel: 'U1' });
        useScript(new AIMessage('Your digest.'));
        await assistantDeliver(ADMIN, 'digest', 'Morning digest');
        expect(texts()).toEqual(['Your digest.']);
        // Without the app, or without a Slack identity, there is no Slack chat.
        await testDb.updateTable('users').set({ slack_user_id: null }).where('id', '=', ADMIN).execute();
        expect(await slackChatOf(ADMIN)).toBeNull();
        await testDb.updateTable('users').set({ slack_user_id: 'U1' }).where('id', '=', ADMIN).execute();
        await clearSlackApp();
        expect(await slackChatOf(ADMIN)).toBeNull();
        expect(await slackDmOf(ADMIN)).toBeNull();
    });

    it('reports a Slack error with or without a reason', async () => {
        await expect(slackCall('xoxb-bot', 'nope', {})).resolves.toMatchObject({ ok: true });
        process.env['ATLAS_SLACK_API_URL'] = `http://127.0.0.1:${(slack.server.address() as AddressInfo).port}/html`;
        try {
            await expect(slackCall('xoxb-bot', 'auth.test')).rejects.toThrow('Slack API error 502: no description');
        } finally {
            process.env['ATLAS_SLACK_API_URL'] = `http://127.0.0.1:${(slack.server.address() as AddressInfo).port}/api`;
        }
    });

    it('splits a long reply at Slack’s limit', async () => {
        await sendSlackText({ token: 'xoxb-bot', channel: 'U1' }, 'x'.repeat(3500));
        await sendSlackText({ token: 'xoxb-bot', channel: 'U1' }, '');
        expect(texts().map((t) => t.length)).toEqual([3000, 500, 1]);
    });
});

describe('Socket Mode', () => {
    it('connects with the app token, acks envelopes, handles them, and reconnects on disconnect', async () => {
        useScript(new AIMessage('Over the socket.'));
        await testDb.updateTable('users').set({ slack_user_id: 'U1' }).where('id', '=', ADMIN).execute();
        sockets = [];
        startSlackInbound(log);
        startSlackInbound(log);
        await vi.waitFor(() => expect(sockets).toHaveLength(1));
        expect(calls.find((c) => c.method === 'apps.connections.open')?.auth).toBe('Bearer xapp-app');
        // An app saved before migration 056 learns its workspace before it listens.
        expect((await testDb.selectFrom('org_settings').select('slack_team_id').executeTakeFirstOrThrow()).slack_team_id).toBe('T1');
        sockets[0]?.send('not json');
        sockets[0]?.send(JSON.stringify(dm('U2', 'from another workspace')));
        const own = dm('U1', 'hello over socket');
        sockets[0]?.send(JSON.stringify({ ...own, payload: { ...own.payload, team_id: 'T1' } }));
        await vi.waitFor(() => expect(acks).toContain('e1'));
        await vi.waitFor(() => expect(texts()).toContain('Over the socket.'));
        expect(texts().some((t) => t.includes('stranger@else.where'))).toBe(false);
        // Slack asks for a refresh: Atlas closes and opens a new connection.
        sockets[0]?.send(JSON.stringify({ envelope_id: 'd1', type: 'disconnect' }));
        await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 5000 });
        restartSlackInbound(log);
        await vi.waitFor(() => expect(sockets).toHaveLength(3), { timeout: 5000 });
    });

    it('does not listen while auth.test cannot name the workspace', async () => {
        failAuth = true;
        sockets = [];
        startSlackInbound(log);
        await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.anything(), '[assistant] Slack auth.test failed; not listening until it names the workspace'));
        await new Promise((r) => setTimeout(r, 200));
        expect(sockets).toEqual([]);
        expect(calls.some((c) => c.method === 'apps.connections.open')).toBe(false);
    });

    it('waits while the assistant or the Slack app is not set up, and restarts only a running loop', async () => {
        await testDb.updateTable('org_settings').set({ slack_app_token_enc: null }).where('id', '=', 1).execute();
        sockets = [];
        restartSlackInbound(log);
        startSlackInbound(log);
        await new Promise((r) => setTimeout(r, 200));
        expect(sockets).toEqual([]);
        expect(calls.some((c) => c.method === 'apps.connections.open')).toBe(false);
    });
});
