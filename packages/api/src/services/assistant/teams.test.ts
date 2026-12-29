// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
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
import { botOpenIdUrl, forgetBotKeysForTests, verifyBotToken } from './teams-auth.js';
import { botToken, clearTeamsApp, sendTeamsText, teamsChatOf, teamsDmOf, teamsLoginBase } from './teams-send.js';

// ADR 0055 — Teams as a chat channel, against a fake Microsoft on loopback:
// the Bot Framework OpenID keys, the sign-in token endpoint, and a Bot
// Connector serviceUrl. Tokens are real RS256 JWTs signed with a test key.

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
const APP_ID = '11111111-2222-4333-8444-555555555555';
const TENANT = '99999999-8888-4777-9666-555555555555';
let app: App;
let ms: App;
let base = '';
let posts: Array<{ path: string; auth: string; body: Record<string, unknown> }> = [];
let members: Record<string, { email?: string; userPrincipalName?: string }> = {};
let tokenFails = false;
let tokenMode: 'ok' | 'html' | 'noexp' = 'ok';
let endorse: string[] | undefined;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const log = { warn: vi.fn() };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(claims: Record<string, unknown>, opts: { kid?: string; key?: KeyObject; alg?: string } = {}): string {
    const h = b64({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
    const p = b64(claims);
    return `${h}.${p}.${sign('RSA-SHA256', Buffer.from(`${h}.${p}`), opts.key ?? privateKey).toString('base64url')}`;
}
const now = () => Math.floor(Date.now() / 1000);
const good = (over: Record<string, unknown> = {}) => ({ iss: 'https://api.botframework.com', aud: APP_ID, exp: now() + 600, nbf: now() - 10, serviceurl: `${base}/svc/`, ...over });

beforeAll(async () => {
    ms = createApp({ logger: false });
    ms.get('/v1/.well-known/openidconfiguration', async () => ({ jwks_uri: `${base}/v1/.well-known/keys` }));
    ms.get('/v1/.well-known/keys', async () => ({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', ...(endorse ? { endorsements: endorse } : {}) }] }));
    ms.post('/:tenant/oauth2/v2.0/token', { form: true }, async (req, reply) => {
        const { tenant } = req.params as { tenant: string };
        const body = new URLSearchParams(req.body as Record<string, string>);
        if (tokenMode === 'html') return reply.status(502).type('text/html').send('<html>bad gateway</html>');
        if (tokenMode === 'noexp') return { access_token: 'bot-token' };
        if (tokenFails || body.get('client_secret') !== 'shh' || tenant !== TENANT) {
            return reply.status(401).send({ error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.\nTrace ID: x' });
        }
        return { access_token: 'bot-token', expires_in: 3600 };
    });
    ms.get('/svc/v3/conversations/:conv/members/:id', async (req) => members[(req.params as { id: string }).id] ?? {});
    ms.post('/svc/v3/conversations/:conv/activities', async (req) => {
        posts.push({ path: req.url, auth: String(req.headers.authorization), body: req.body as Record<string, unknown> });
        return { id: 'a1' };
    });
    // An empty answer, ok or not.
    ms.post('/empty/v3/conversations/:conv/activities', async (req, reply) => reply.status(req.headers['x-fail'] ? 500 : 200).send(''));
    ms.post('/blank/v3/conversations/:conv/activities', async (_req, reply) => reply.status(500).send(''));
    ms.get('/files/:name', async (req, reply) => {
        const { name } = req.params as { name: string };
        if (name === 'inline.png' && req.headers.authorization !== 'Bearer bot-token') return reply.status(401).send('');
        return name === 'gone.log' ? reply.status(404).send('') : reply.send(Buffer.from('DATA'));
    });
    await ms.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(ms.server.address() as AddressInfo).port}`;
    process.env['ATLAS_TEAMS_OPENID_URL'] = `${base}/v1/.well-known/openidconfiguration`;
    process.env['ATLAS_TEAMS_LOGIN_URL'] = base;

    app = await buildTestApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    process.env['API_PORT'] = String((app.server.address() as AddressInfo).port);
});
beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
    await insertProject('p1', 'ATL');
    await testDb.updateTable('users').set({ email: 'admin@atlas.test' }).where('id', '=', ADMIN).execute();
    await testDb
        .updateTable('org_settings')
        .set({ assistant_api_key_enc: seal('sk-test'), teams_app_id: APP_ID, teams_app_password_enc: seal('shh'), teams_tenant_id: TENANT })
        .where('id', '=', 1)
        .execute();
    posts = [];
    members = { 'u-1': { userPrincipalName: 'Admin@Atlas.test' }, 'u-2': { userPrincipalName: 'nobody@else.where' }, 'u-3': {}, 'u-4': { email: 'admin@atlas.test' } };
    tokenFails = false;
    tokenMode = 'ok';
    endorse = undefined;
    forgetBotKeysForTests();
    log.warn.mockClear();
});
afterEach(() => setChatModelFactoryForTests(null));
afterAll(async () => {
    delete process.env['ATLAS_TEAMS_OPENID_URL'];
    delete process.env['ATLAS_TEAMS_LOGIN_URL'];
    await app.close();
    await ms.close();
    await closeTestDb();
});

const activity = (from: string, text: string, extra: Record<string, unknown> = {}) => ({
    type: 'message',
    serviceUrl: `${base}/svc/`,
    channelId: 'msteams',
    from: { id: from, aadObjectId: `aad-${from}` },
    conversation: { id: `conv-${from}`, conversationType: 'personal' },
    channelData: { tenant: { id: TENANT } },
    text,
    ...extra,
});
const deliver = (body: unknown, token = jwt(good())) =>
    app.inject({ method: 'POST', url: '/api/teams/messages', payload: body as Record<string, unknown>, headers: { authorization: `Bearer ${token}`, cookie: '', origin: '' } });
const texts = () => posts.map((p) => p.body).filter((b) => b['type'] === 'message' && b['text'] !== undefined).map((b) => String(b['text']));
const idle = (convId: string) =>
    vi.waitFor(async () => expect((await testDb.selectFrom('chat_conversations').select('busy_until').where('id', '=', convId).executeTakeFirstOrThrow()).busy_until).toBeNull());

describe('Bot Framework tokens', () => {
    const svc = () => `${base}/svc`;
    it('accepts a signed token for our app and service URL', async () => {
        expect(await verifyBotToken(`Bearer ${jwt(good())}`, APP_ID, svc())).toBe(true);
        endorse = ['msteams'];
        forgetBotKeysForTests();
        expect(await verifyBotToken(`Bearer ${jwt(good({ nbf: undefined }))}`, APP_ID, svc())).toBe(true);
    });

    it.each([
        ['no header', undefined],
        ['not bearer', 'Basic x'],
        ['two parts', 'Bearer a.b'],
        ['junk JSON', 'Bearer !!.!!.!!'],
        ['another alg', `Bearer ${jwt(good(), { alg: 'HS256' })}`],
        ['an unknown key', `Bearer ${jwt(good(), { kid: 'k9' })}`],
        ['a bad signature', `Bearer ${jwt(good(), { key: other.privateKey })}`],
        ['another issuer', `Bearer ${jwt(good({ iss: 'https://evil' }))}`],
        ['another audience', `Bearer ${jwt(good({ aud: 'someone-else' }))}`],
        ['expired', `Bearer ${jwt(good({ exp: now() - 600 }))}`],
        ['not yet valid', `Bearer ${jwt(good({ nbf: now() + 600 }))}`],
        ['another service URL', `Bearer ${jwt(good({ serviceurl: 'https://evil.example/' }))}`],
        ['no service URL', `Bearer ${jwt(good({ serviceurl: undefined }))}`],
    ])('refuses %s', async (_label, header) => {
        expect(await verifyBotToken(header, APP_ID, svc())).toBe(false);
    });

    it('refuses an activity from another Entra tenant, even with a valid token', async () => {
        const evil = '00000000-0000-4000-8000-000000000000';
        expect((await deliver(activity('u-1', 'hi', { channelData: { tenant: { id: evil } } }))).statusCode).toBe(403);
        expect((await deliver(activity('u-1', 'hi', { channelData: {} }))).statusCode).toBe(403);
        expect((await deliver(activity('u-1', 'hi', { conversation: { id: 'c', conversationType: 'personal', tenantId: evil } }))).statusCode).toBe(403);
        await new Promise((r) => setTimeout(r, 100));
        expect(posts).toEqual([]);
    });

    it('refuses a key not endorsed for Teams', async () => {
        endorse = ['skype'];
        expect(await verifyBotToken(`Bearer ${jwt(good())}`, APP_ID, svc())).toBe(false);
    });

    it('the endpoint refuses a bad token, and is off without the app or the assistant', async () => {
        expect((await deliver(activity('u-1', 'hi'), jwt(good({ aud: 'x' })))).statusCode).toBe(401);
        expect((await deliver({ type: 'message' })).statusCode).toBe(401);
        await testDb.updateTable('org_settings').set({ assistant_api_key_enc: null }).where('id', '=', 1).execute();
        expect((await deliver(activity('u-1', 'hi'))).statusCode).toBe(404);
        await clearTeamsApp();
        expect((await deliver(activity('u-1', 'hi'))).statusCode).toBe(404);
    });
});

describe('Teams chat', () => {
    it('matches the sender by email once and answers in the Teams thread', async () => {
        useScript(new AIMessage('Hello from Atlas'));
        expect((await deliver(activity('u-1', '<p>what is&nbsp;queued?</p>'))).statusCode).toBe(200);
        await vi.waitFor(() => expect(texts()).toContain('Hello from Atlas'));
        expect(posts.at(-1)?.auth).toBe('Bearer bot-token');
        expect(posts.some((p) => p.body['type'] === 'typing')).toBe(true);
        const u = await testDb.selectFrom('users').select(['teams_user_id', 'teams_conversation_id', 'teams_service_url']).where('id', '=', ADMIN).executeTakeFirstOrThrow();
        expect(u).toEqual({ teams_user_id: 'aad-u-1', teams_conversation_id: 'conv-u-1', teams_service_url: `${base}/svc/` });
        const conv = await conversationsService.teamsConversation(ADMIN);
        expect((await conversationsService.get(conv))?.messages[0]?.content).toBe('what is queued?');
        expect((await conversationsService.list(ADMIN))[0]).toMatchObject({ source: 'teams', title: 'Teams' });
    });

    it('answers a chat that names no conversation type', async () => {
        useScript(new AIMessage('Typed reply'));
        await deliver(activity('u-1', 'status?', { conversation: { id: 'conv-u-1' } }));
        await vi.waitFor(() => expect(texts()).toContain('Typed reply'));
    });

    it('turns away people with no Atlas account or no email, greets, and ignores group chats', async () => {
        await deliver(activity('u-2', 'hello there'));
        await deliver(activity('u-3', 'hello there'));
        // An unverified `mail` naming an Atlas user is not who they are.
        await deliver(activity('u-4', 'hello there'));
        await deliver(activity('u-1', 'help'));
        await deliver(activity('u-1', 'x', { conversation: { id: 'c', conversationType: 'channel' } }));
        await deliver(activity('u-1', 'x', { type: 'conversationUpdate' }));
        await vi.waitFor(() => expect(texts()).toHaveLength(4));
        expect(texts()).toEqual([
            'nobody@else.where has no Atlas account. Ask your Atlas admin to invite you.',
            'Teams did not tell me your email, so I cannot tell who you are in Atlas.',
            'Teams did not tell me your email, so I cannot tell who you are in Atlas.',
            expect.stringMatching(/^Hi! I am the Atlas Assistant/),
        ]);
    });

    it('takes files and inline images, reports the ones it cannot fetch, and says when busy', async () => {
        useScript(new AIMessage('Got your files.'));
        await deliver(
            activity('u-1', '', {
                attachments: [
                    { contentType: 'application/vnd.microsoft.teams.file.download.info', name: 'build.log', content: { downloadUrl: `${base}/files/build.log`, fileType: 'log' } },
                    { contentType: 'image/png', contentUrl: `${base}/files/inline.png` },
                    { contentType: 'application/vnd.microsoft.teams.file.download.info', name: 'gone.log', content: { downloadUrl: `${base}/files/gone.log`, fileType: 'log' } },
                    { contentType: 'text/html', content: {} },
                ],
            }),
        );
        await vi.waitFor(() => expect(texts()).toContain('Got your files.'));
        expect(texts()[0]).toBe('I could not take gone.log: download failed (404)');
        const conv = await conversationsService.teamsConversation(ADMIN);
        expect((await conversationsService.get(conv))?.messages[0]).toMatchObject({
            content: 'See the attached file.',
            attachments: [expect.objectContaining({ filename: 'build.log', mime_type: 'text/plain' }), expect.objectContaining({ filename: 'image.png', mime_type: 'image/png' })],
        });
        await idle(conv);
        await testDb.updateTable('chat_conversations').set({ busy_until: new Date(Date.now() + 60_000).toISOString() }).where('id', '=', conv).execute();
        await deliver(activity('u-1', 'again'));
        await vi.waitFor(() => expect(texts().at(-1)).toMatch(/Still working/));
        // Only files it cannot take, and no text: nothing to run.
        await testDb.updateTable('chat_conversations').set({ busy_until: null }).where('id', '=', conv).execute();
        posts = [];
        await deliver(activity('u-1', '', { attachments: [{ contentType: 'text/html', content: {} }] }));
        await new Promise((r) => setTimeout(r, 200));
        expect(texts()).toEqual([]);
    });

    it('never downloads a file link off Microsoft hosts, nor sends the bot token there', async () => {
        useScript(new AIMessage('ok'));
        await deliver(
            activity('u-1', 'look', {
                attachments: [
                    { contentType: 'image/png', contentUrl: 'https://evil.example/steal.png' },
                    { contentType: 'application/vnd.microsoft.teams.file.download.info', name: 'meta', content: { downloadUrl: 'http://169.254.169.254/latest/meta-data/' } },
                    { contentType: 'image/png', contentUrl: 'https://smba.trafficmanager.net.evil.example/x.png' },
                ],
            }),
        );
        await vi.waitFor(() => expect(texts()[0]).toMatch(/^I could not take/));
        expect(texts()[0]).toBe('I could not take image.png: its link is not on a Microsoft host; meta: its link is not on a Microsoft host; image.png: its link is not on a Microsoft host');
    });

    it('sends approvals as an Adaptive Card and acts on a press by the owner only', async () => {
        useScript(call('call_tool', { name: 'delete_item', args: { id: 'ATL-9', issue_type: 'task' } }), new AIMessage('Approve it on the card.'), new AIMessage('Rejected, nothing deleted.'));
        await deliver(activity('u-1', 'delete ATL-9'));
        const conv = await conversationsService.teamsConversation(ADMIN);
        await vi.waitFor(() => expect(posts.some((p) => Array.isArray(p.body['attachments']))).toBe(true));
        const card = posts.find((p) => Array.isArray(p.body['attachments']))?.body['attachments'] as Array<{ content: { actions: Array<{ data: Record<string, string> }> } }>;
        const [approve] = card[0]?.content.actions ?? [];
        expect(approve?.data).toMatchObject({ atlas_decision: 'approve' });
        await idle(conv);

        // Another Atlas user pressing it gets a 404 message; the owner's press decides it.
        const someone = await createTestUser();
        await testDb.updateTable('users').set({ teams_user_id: 'aad-u-9' }).where('id', '=', someone.user.id).execute();
        await deliver(activity('u-9', '', { value: { atlas_decision: 'approve', approval_id: approve?.data['approval_id'] } }));
        await vi.waitFor(() => expect(texts().at(-1)).toBe('Approval not found'));
        await deliver(activity('u-1', '', { value: { atlas_decision: 'reject', approval_id: approve?.data['approval_id'] } }));
        await vi.waitFor(() => expect(texts()).toContain('Rejected.'));
        await vi.waitFor(() => expect(texts()).toContain('Rejected, nothing deleted.'));
    });

    it('logs a failing activity instead of crashing', async () => {
        tokenFails = true;
        await deliver(activity('u-5', 'hi'));
        await vi.waitFor(async () => expect(await testDb.selectFrom('users').select('id').where('teams_user_id', '=', 'aad-u-5').execute()).toEqual([]));
    });
});

describe('Teams app settings and delivery', () => {
    it('checks the secret with Microsoft, stores it sealed, audits, and is admin only', async () => {
        await clearTeamsApp();
        const g = await app.inject({ method: 'GET', url: '/api/admin/assistant/teams' });
        expect(g.json()).toMatchObject({ configured: false, app_id: null, messaging_endpoint: expect.stringMatching(/\/api\/teams\/messages$/) });
        const bad = await app.inject({ method: 'PUT', url: '/api/admin/assistant/teams', payload: { app_id: APP_ID, app_password: 'nope', tenant_id: TENANT } });
        expect(bad.statusCode).toBe(400);
        expect(bad.json().error).toBe('Microsoft sign-in failed (401): AADSTS7000215: Invalid client secret provided.');
        expect((await app.inject({ method: 'PUT', url: '/api/admin/assistant/teams', payload: { app_id: 'x', app_password: 'shh', tenant_id: TENANT } })).statusCode).toBe(400);
        const put = await app.inject({ method: 'PUT', url: '/api/admin/assistant/teams', payload: { app_id: APP_ID, app_password: 'shh', tenant_id: TENANT } });
        expect(put.json()).toMatchObject({ configured: true, app_id: APP_ID, tenant_id: TENANT });
        expect(put.body).not.toContain('shh');
        const member = await createTestUser();
        expect((await app.inject({ method: 'GET', url: '/api/admin/assistant/teams', headers: { cookie: member.cookie } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'DELETE', url: '/api/admin/assistant/teams' })).statusCode).toBe(204);
        await app.inject({ method: 'DELETE', url: '/api/admin/assistant/teams' });
        const audit = await testDb.selectFrom('audit_log').select('detail').where('action', '=', 'org.update').orderBy('id').execute();
        expect(audit.map((a) => a.detail)).toEqual([{ teams_app: { from: 'unset', to: 'set' } }, { teams_app: { from: 'set', to: 'unset' } }]);
        expect(teamsLoginBase()).toBe(base);
    });

    it('sends scheduled replies to Teams when it is the person’s channel', async () => {
        await testDb
            .updateTable('users')
            .set({ notify_provider: 'teams', teams_user_id: 'aad-u-1', teams_conversation_id: 'conv-u-1', teams_service_url: `${base}/svc/` })
            .where('id', '=', ADMIN)
            .execute();
        useScript(new AIMessage('Your digest.'));
        await assistantDeliver(ADMIN, 'digest', 'Morning digest');
        expect(texts()).toEqual(['Your digest.']);
        await testDb.updateTable('users').set({ notify_provider: 'email' }).where('id', '=', ADMIN).execute();
        expect(await teamsChatOf(ADMIN)).toBeNull();
    });

    it('reports a sign-in error page, defaults the token lifetime, and uses the real hosts by default', async () => {
        const fresh = { appId: '22222222-2222-4333-8444-555555555555', password: 'shh', tenantId: TENANT };
        tokenMode = 'html';
        await expect(botToken(fresh)).rejects.toThrow('Microsoft sign-in failed (502): no description');
        tokenMode = 'noexp';
        expect(await botToken(fresh)).toBe('bot-token');
        // Cached: a second call does not ask Microsoft again.
        tokenMode = 'html';
        expect(await botToken(fresh)).toBe('bot-token');
        const saved = { login: process.env['ATLAS_TEAMS_LOGIN_URL'] };
        const openid = process.env['ATLAS_TEAMS_OPENID_URL'];
        delete process.env['ATLAS_TEAMS_LOGIN_URL'];
        delete process.env['ATLAS_TEAMS_OPENID_URL'];
        expect(teamsLoginBase()).toBe('https://login.microsoftonline.com');
        expect(botOpenIdUrl()).toBe('https://login.botframework.com/v1/.well-known/openidconfiguration');
        process.env['ATLAS_TEAMS_LOGIN_URL'] = saved.login;
        process.env['ATLAS_TEAMS_OPENID_URL'] = openid;
    });

    it('has no Teams chat without a stored conversation or without the bot', async () => {
        expect(await teamsDmOf(ADMIN)).toBeNull();
        await testDb.updateTable('users').set({ teams_conversation_id: 'c', teams_service_url: `${base}/svc/` }).where('id', '=', ADMIN).execute();
        expect(await teamsDmOf(ADMIN)).toMatchObject({ conversationId: 'c' });
        await clearTeamsApp();
        expect(await teamsDmOf(ADMIN)).toBeNull();
    });

    it('splits long replies and reports a connector error', async () => {
        const chat = { app: { appId: APP_ID, password: 'shh', tenantId: TENANT }, serviceUrl: `${base}/svc`, conversationId: 'c1' };
        await sendTeamsText(chat, 'x'.repeat(4500));
        await sendTeamsText(chat, '');
        expect(texts().map((t) => t.length)).toEqual([4000, 500, 1]);
        await expect(sendTeamsText({ ...chat, serviceUrl: `${base}/nowhere` }, 'hi')).rejects.toThrow(/Teams API error 404/);
        await expect(sendTeamsText({ ...chat, serviceUrl: `${base}/empty` }, 'hi')).resolves.toBeUndefined();
        await expect(sendTeamsText({ ...chat, serviceUrl: `${base}/blank` }, 'hi')).rejects.toThrow('Teams API error 500: no description');
    });
});
