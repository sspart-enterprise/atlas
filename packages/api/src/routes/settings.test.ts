import { describe, expect, it, beforeEach, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => {
        /* no-op */
    },
    broadcastSSE: vi.fn(),
}));

vi.mock('../services/external-notifications.js', () => ({
    testExternalNotification: vi.fn().mockResolvedValue({ ok: false, error: 'not configured' }),
    sendExternalNotification: vi.fn().mockResolvedValue(undefined),
    isInQuietHours: vi.fn().mockReturnValue(false),
}));

import { isValidLogLevel } from '../server.js';
import { TEST_ORIGIN, TEST_USER_ID, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { truncateAll, closeTestDb, testDb } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { testExternalNotification } from '../services/external-notifications.js';

let app: FastifyInstance;

beforeEach(async () => {
    await truncateAll();
    app = await buildTestApp({ logger: false });
    await app.ready();
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

async function asMember(method: 'GET' | 'PATCH' | 'POST', url: string, payload?: unknown) {
    const { cookie } = await createTestUser({ org_role: 'member' });
    return app.inject({ method, url, headers: { cookie, origin: TEST_ORIGIN }, ...(payload ? { payload: payload as object } : {}) });
}

describe('org settings: GET / PATCH /api/settings', () => {
    it('returns the org singleton with secrets as flags only', async () => {
        await testDb.updateTable('org_settings').set({ oidc_client_secret_enc: 'sealed' }).execute();
        const res = await app.inject({ method: 'GET', url: '/api/settings' });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(Object.keys(body).sort()).toEqual(
            [
                'ai_enabled',
                'guardrails_published_at',
                'local_login_enabled',
                'oidc_admin_group',
                'oidc_allowed_domains',
                'oidc_client_id',
                'oidc_client_secret_set',
                'oidc_issuer',
                'org_name',
                'public_url',
                'scheduling_timezone',
                'workspace_path',
            ].sort(),
        );
        expect(body.oidc_client_secret_set).toBe(true);
        expect(res.body).not.toContain('sealed');
    });

    it('members can read org settings', async () => {
        expect((await asMember('GET', '/api/settings')).statusCode).toBe(200);
    });

    it('only org admins can change them', async () => {
        const denied = await asMember('PATCH', '/api/settings', { org_name: 'Nope' });
        expect(denied.statusCode).toBe(403);
        expect(denied.json().kind).toBe('forbidden');
        const ok = await app.inject({ method: 'PATCH', url: '/api/settings', payload: { org_name: 'Acme', scheduling_timezone: 'Europe/London' } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toMatchObject({ org_name: 'Acme', scheduling_timezone: 'Europe/London' });
    });

    it('rejects unknown keys (strict)', async () => {
        const res = await app.inject({ method: 'PATCH', url: '/api/settings', payload: { owner_name: 'x' } });
        expect(res.statusCode).toBe(400);
    });

    it('reports ai_enabled from the environment', async () => {
        const prev = process.env['ATLAS_AI_ENABLED'];
        try {
            process.env['ATLAS_AI_ENABLED'] = 'true';
            expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().ai_enabled).toBe(true);
            delete process.env['ATLAS_AI_ENABLED'];
            expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().ai_enabled).toBe(false);
        } finally {
            if (prev === undefined) delete process.env['ATLAS_AI_ENABLED'];
            else process.env['ATLAS_AI_ENABLED'] = prev;
        }
    });
});

describe('personal preferences: /api/me/preferences', () => {
    it("returns only the caller's own preferences", async () => {
        const other = await createTestUser();
        await testDb.updateTable('users').set({ notify_chat_id: 'other-chat' }).where('id', '=', other.user.id).execute();
        const res = await app.inject({ method: 'GET', url: '/api/me/preferences' });
        expect(res.statusCode).toBe(200);
        expect(res.json().notify_chat_id).toBeNull();
        const theirs = await app.inject({ method: 'GET', url: '/api/me/preferences', headers: { cookie: other.cookie } });
        expect(theirs.json().notify_chat_id).toBe('other-chat');
    });

    it('never returns channel secrets, only _set flags', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/me/preferences',
            payload: { notify_token: 'bot-secret', notify_chat_id: '42', notify_webhook: 'https://hook/sig=abc' },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ notify_token_set: true, notify_webhook_set: true, notify_chat_id: '42' });
        expect(res.body).not.toContain('bot-secret');
        expect(res.body).not.toContain('sig=abc');
        expect((await app.inject({ method: 'GET', url: '/api/me/preferences' })).body).not.toContain('bot-secret');
    });

    it('validates quiet hours, toggles and the idle threshold', async () => {
        const patch = (payload: Record<string, unknown>) => app.inject({ method: 'PATCH', url: '/api/me/preferences', payload });
        for (const bad of [
            { quiet_hours_from: '25:00' },
            { quiet_hours_to: '7:5' },
            { quiet_hours_enabled: 2 },
            { terminal_idle_notify_seconds: 59 },
            { terminal_idle_notify_seconds: 3601 },
            { notify_event_toggles: { 'agent.failed': 'yes' } },
            { notify_provider: 'carrier-pigeon' },
            { owner_name: 'unknown key' },
        ]) {
            expect((await patch(bad)).statusCode, JSON.stringify(bad)).toBe(400);
        }
        const ok = await patch({
            quiet_hours_enabled: true,
            quiet_hours_from: '23:15',
            quiet_hours_to: '07:45',
            terminal_idle_notify_seconds: 600,
            notify_event_toggles: { 'agent.failed': false },
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toMatchObject({
            quiet_hours_enabled: true,
            quiet_hours_from: '23:15',
            quiet_hours_to: '07:45',
            terminal_idle_notify_seconds: 600,
            notify_event_toggles: { 'agent.failed': false },
        });
    });

    it('switching provider to Teams and back keeps the Telegram token', async () => {
        await app.inject({ method: 'PATCH', url: '/api/me/preferences', payload: { notify_token: 'tok', notify_chat_id: '1' } });
        await app.inject({ method: 'PATCH', url: '/api/me/preferences', payload: { notify_provider: 'teams' } });
        const back = await app.inject({ method: 'PATCH', url: '/api/me/preferences', payload: { notify_provider: 'telegram' } });
        expect(back.json()).toMatchObject({ notify_provider: 'telegram', notify_token_set: true });
    });

    it('reveals the caller’s own token and webhook one at a time, 404 when unset', async () => {
        expect((await app.inject({ method: 'POST', url: '/api/me/preferences/reveal-token' })).statusCode).toBe(404);
        expect((await app.inject({ method: 'POST', url: '/api/me/preferences/reveal-webhook' })).statusCode).toBe(404);
        await app.inject({ method: 'PATCH', url: '/api/me/preferences', payload: { notify_token: 'tok-1', notify_webhook: 'https://hook' } });
        expect((await app.inject({ method: 'POST', url: '/api/me/preferences/reveal-token' })).json()).toEqual({ value: 'tok-1' });
        expect((await app.inject({ method: 'POST', url: '/api/me/preferences/reveal-webhook' })).json()).toEqual({ value: 'https://hook' });
    });

    it('notify-test tests the caller’s channel: 400 when it fails, 200 when it works', async () => {
        const res = await app.inject({ method: 'POST', url: '/api/me/preferences/notify-test' });
        expect(res.statusCode).toBe(400);
        expect(testExternalNotification).toHaveBeenCalledWith(TEST_USER_ID.admin);
        vi.mocked(testExternalNotification).mockResolvedValueOnce({ ok: true, endpoint_label: '@bot' });
        const ok = await app.inject({ method: 'POST', url: '/api/me/preferences/notify-test' });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toEqual({ ok: true, endpoint_label: '@bot' });
    });
});

describe('POST /api/settings/log-level', () => {
    it('rejects unknown and non-string levels with 400', async () => {
        for (const level of ['verbose', 42]) {
            const res = await app.inject({ method: 'POST', url: '/api/settings/log-level', payload: { level } });
            expect(res.statusCode).toBe(400);
            expect(res.json().kind).toBe('validation_error');
        }
    });

    it('applies a valid level case-insensitively and records it for next boot', async () => {
        const prev = process.env['ATLAS_LOG_LEVEL'];
        try {
            const res = await app.inject({ method: 'POST', url: '/api/settings/log-level', payload: { level: 'DEBUG' } });
            expect(res.statusCode).toBe(200);
            expect(res.json()).toEqual({ level: 'debug', applied: true });
            expect(process.env['ATLAS_LOG_LEVEL']).toBe('debug');
        } finally {
            if (prev === undefined) delete process.env['ATLAS_LOG_LEVEL'];
            else process.env['ATLAS_LOG_LEVEL'] = prev;
        }
    });

    it('is org-admin only', async () => {
        expect((await asMember('POST', '/api/settings/log-level', { level: 'info' })).statusCode).toBe(403);
    });
});

describe('isValidLogLevel', () => {
    it('accepts the six canonical levels and rejects anything else', () => {
        for (const l of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) expect(isValidLogLevel(l)).toBe(true);
        for (const l of ['verbose', '', 'INFO']) expect(isValidLogLevel(l)).toBe(false);
    });
});

describe('/api/settings/env (deployment config, org admins only)', () => {
    it('GET and PATCH work for an admin', async () => {
        expect(Array.isArray((await app.inject({ method: 'GET', url: '/api/settings/env' })).json().vars)).toBe(true);
        const res = await app.inject({
            method: 'PATCH',
            url: '/api/settings/env',
            payload: { updates: [{ key: 'MY_TEST_KEY', value: 'my_val' }] },
        });
        expect(res.statusCode).toBe(200);
    });

    it('members get 403 on both', async () => {
        expect((await asMember('GET', '/api/settings/env')).statusCode).toBe(403);
        expect((await asMember('PATCH', '/api/settings/env', { updates: [{ key: 'X_KEY', value: '1' }] })).statusCode).toBe(403);
    });

    it('refuses the deployment secrets even for an admin', async () => {
        for (const key of ['ATLAS_MASTER_KEY', 'ATLAS_PUBLIC_URL', 'ATLAS_BIND_HOST', 'DATABASE_URL']) {
            const res = await app.inject({ method: 'PATCH', url: '/api/settings/env', payload: { updates: [{ key, value: 'x' }] } });
            expect(res.statusCode, key).toBe(400);
        }
    });

    it('rejects a malformed body', async () => {
        const res = await app.inject({ method: 'PATCH', url: '/api/settings/env', payload: { updates: 'not-an-array' } });
        expect(res.statusCode).toBe(400);
    });

    it('applies ATLAS_LOG_LEVEL live when it is the edited key', async () => {
        const prev = process.env['ATLAS_LOG_LEVEL'];
        try {
            const res = await app.inject({
                method: 'PATCH',
                url: '/api/settings/env',
                payload: { updates: [{ key: 'ATLAS_LOG_LEVEL', value: 'info' }] },
            });
            expect(res.statusCode).toBe(200);
        } finally {
            if (prev === undefined) delete process.env['ATLAS_LOG_LEVEL'];
            else process.env['ATLAS_LOG_LEVEL'] = prev;
        }
    });
});

describe('POST /api/settings/reset (destructive, org admins only)', () => {
    it('members get 403 and nothing is wiped', async () => {
        await insertProject('keep-proj', 'KEP');
        expect((await asMember('POST', '/api/settings/reset')).statusCode).toBe(403);
        expect(await testDb.selectFrom('projects').select('id').execute()).toHaveLength(1);
    });

    it("wipes the org's work and the workspace path, but keeps users, sessions and the audit log", async () => {
        await insertProject('reset-proj', 'RST', { name: 'Reset Project' });
        await testDb.updateTable('org_settings').set({ workspace_path: '/ws' }).execute();
        await testDb
            .insertInto('environment_secrets')
            .values({ id: 'es-1', key: 'API_KEY', value_encrypted: 'x', updated_at: new Date().toISOString() } as never)
            .execute();
        await testDb.insertInto('audit_log').values({ action: 'auth.login' }).execute();

        const res = await app.inject({ method: 'POST', url: '/api/settings/reset' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ ok: true });

        expect(await testDb.selectFrom('projects').select('id').execute()).toHaveLength(0);
        expect(await testDb.selectFrom('environment_secrets').selectAll().execute()).toHaveLength(0);
        expect((await testDb.selectFrom('org_settings').select('workspace_path').executeTakeFirstOrThrow()).workspace_path).toBe('');
        expect(await testDb.selectFrom('users').select('id').where('id', '=', TEST_USER_ID.admin).execute()).toHaveLength(1);
        expect(await testDb.selectFrom('audit_log').select('id').execute()).toHaveLength(1);
    });

    it('also clears copied Jira attachments and their files', async () => {
        const { mkdirSync, writeFileSync, existsSync } = await import('node:fs');
        const { join } = await import('node:path');
        const { jiraAttachmentsDir } = await import('../services/jira-sync.js');
        const dir = join(jiraAttachmentsDir(), 'K-1');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'f'), 'x');
        await testDb
            .insertInto('jira_attachments')
            .values({ id: 'a1', jira_key: 'K-1', filename: 'f', mime_type: 'text/plain', size: 1, path: join(dir, 'f') } as never)
            .execute();
        expect((await app.inject({ method: 'POST', url: '/api/settings/reset' })).statusCode).toBe(200);
        expect(await testDb.selectFrom('jira_attachments').selectAll().execute()).toHaveLength(0);
        expect(existsSync(jiraAttachmentsDir())).toBe(false);
    });
});
