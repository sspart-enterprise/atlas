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

vi.mock('../services/external-notifications.js', () => ({
    testExternalNotification: vi.fn().mockResolvedValue({ ok: false, error: 'not configured' }),
    sendExternalNotification: vi.fn().mockResolvedValue(undefined),
    isInQuietHours: vi.fn().mockReturnValue(false),
}));

const mail = vi.hoisted(() => ({ sendMail: vi.fn(async (_m: { to: string }) => ({})) }));
vi.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mail.sendMail }) }));

import { isValidLogLevel } from '../server.js';
import { TEST_ORIGIN, TEST_USER_ID, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { truncateAll, closeTestDb, testDb } from '../../tests/_pg-db.js';
import { testExternalNotification } from '../services/external-notifications.js';

let app: App;

beforeEach(async () => {
    await truncateAll();
    app = await buildTestApp({ logger: false });
    await app.ready();
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

async function asMember(method: 'GET' | 'PATCH' | 'POST' | 'PUT', url: string, payload?: unknown) {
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
                'bitbucket_dc_host',
                'github_host',
                'gitlab_host',
                'guardrails_published_at',
                'local_login_enabled',
                'oidc_admin_group',
                'oidc_allowed_domains',
                'oidc_client_id',
                'oidc_client_secret_set',
                'oidc_issuer',
                'oidc_groups_claim',
                'oidc_groups_scope',
                'org_name',
                'public_url',
                // W7 (2c925f6d): SAML and SCIM settings, per IOrgSettings.
                'saml_acs_url',
                'saml_email_attribute',
                'saml_groups_attribute',
                'saml_idp_certs',
                'saml_idp_entity_id',
                'saml_idp_initiated',
                'saml_idp_sso_url',
                'saml_name_attribute',
                'saml_sp_entity_id',
                'scheduling_timezone',
                'scim_base_url',
                'sso_protocol',
                'trial',
            ].sort(),
        );
        expect(body.oidc_client_secret_set).toBe(true);
        expect(body.github_host).toBe('github.com');
        expect(body.gitlab_host).toBe('gitlab.com');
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

    it('audits a change with before and after, and writes nothing for a no-op', async () => {
        await testDb.updateTable('org_settings').set({ org_name: 'Old', scheduling_timezone: 'UTC' }).execute();
        const res = await app.inject({ method: 'PATCH', url: '/api/settings', payload: { org_name: 'New', scheduling_timezone: 'UTC' } });
        expect(res.statusCode).toBe(200);
        const rows = await testDb.selectFrom('audit_log').selectAll().where('action', '=', 'org.update').orderBy('id').execute();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ user_id: TEST_USER_ID.admin, target_type: 'org_settings' });
        expect(rows[0]!.detail).toEqual({ org_name: { from: 'Old', to: 'New' } });

        await app.inject({ method: 'PATCH', url: '/api/settings', payload: { org_name: 'New' } });
        expect(await testDb.selectFrom('audit_log').selectAll().where('action', '=', 'org.update').execute()).toHaveLength(1);
    });

    it('a refused member write changes nothing and is not audited', async () => {
        await testDb.updateTable('org_settings').set({ org_name: 'Keep' }).execute();
        expect((await asMember('PATCH', '/api/settings', { org_name: 'Nope' })).statusCode).toBe(403);
        expect((await testDb.selectFrom('org_settings').select('org_name').executeTakeFirstOrThrow()).org_name).toBe('Keep');
        expect(await testDb.selectFrom('audit_log').selectAll().where('action', '=', 'org.update').execute()).toHaveLength(0);
    });

    it('refuses an unknown time zone and a blank org name', async () => {
        const tz = await app.inject({ method: 'PATCH', url: '/api/settings', payload: { scheduling_timezone: 'Mars/Base' } });
        expect(tz.statusCode).toBe(400);
        const name = await app.inject({ method: 'PATCH', url: '/api/settings', payload: { org_name: '  ' } });
        expect(name.statusCode).toBe(400);
    });

    it('a new scheduling timezone re-times every scheduled workflow on the new clock', async () => {
        await testDb.updateTable('org_settings').set({ scheduling_timezone: 'UTC' }).execute();
        const stale = '2000-01-01T00:00:00.000Z';
        await testDb
            .insertInto('workflows')
            .values([
                { id: 'wf-sched', project_id: null, name: 'Nightly', input_kind: 'none', use_worktree: false, trigger: 'schedule', cron_expr: '0 9 * * *', next_run_at: stale, graph: '{}' },
                { id: 'wf-manual', project_id: null, name: 'Manual', input_kind: 'none', use_worktree: false, trigger: 'manual', cron_expr: null, next_run_at: null, graph: '{}' },
            ] as never)
            .execute();
        const res = await app.inject({ method: 'PATCH', url: '/api/settings', payload: { scheduling_timezone: 'Asia/Kolkata' } });
        expect(res.statusCode).toBe(200);
        const sched = await testDb.selectFrom('workflows').select('next_run_at').where('id', '=', 'wf-sched').executeTakeFirstOrThrow();
        const next = new Date(sched.next_run_at as unknown as string);
        expect(next.getTime()).toBeGreaterThan(Date.now());
        // 09:00 in Kolkata is 03:30 UTC.
        expect(next.toISOString()).toMatch(/T03:30:00/);
        const manual = await testDb.selectFrom('workflows').select('next_run_at').where('id', '=', 'wf-manual').executeTakeFirstOrThrow();
        expect(manual.next_run_at).toBeNull();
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

    it('GET /api/settings reports trial from the environment', async () => {
        const prev = process.env['ATLAS_TRIAL'];
        try {
            process.env['ATLAS_TRIAL'] = 'true';
            expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().trial).toBe(true);
            delete process.env['ATLAS_TRIAL'];
            expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().trial).toBe(false);
        } finally {
            if (prev === undefined) delete process.env['ATLAS_TRIAL'];
            else process.env['ATLAS_TRIAL'] = prev;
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

describe('org mail server: GET / PUT /api/admin/email', () => {
    const smtp = { host: 'smtp.acme.test', port: 587, security: 'starttls', username: 'bot', password: 's3cret', from_address: 'atlas@acme.test' };

    it('e) GET and PUT /api/admin/email are 403 for a member, and no response contains the password', async () => {
        expect((await asMember('GET', '/api/admin/email')).statusCode).toBe(403);
        expect((await asMember('PUT', '/api/admin/email', smtp)).statusCode).toBe(403);
        expect((await testDb.selectFrom('org_settings').select('smtp_host').executeTakeFirstOrThrow()).smtp_host).toBeNull();

        const { cookie } = await createTestUser({ org_role: 'admin' });
        const headers = { cookie, origin: TEST_ORIGIN };
        const put = await app.inject({ method: 'PUT', url: '/api/admin/email', headers, payload: smtp });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toEqual({ ...smtp, password: undefined, password_set: true, configured: true });
        expect(put.body).not.toContain('s3cret');
        const get = await app.inject({ method: 'GET', url: '/api/admin/email', headers });
        expect(get.statusCode).toBe(200);
        expect(get.json()).toEqual(put.json());
        expect(get.body).not.toContain('s3cret');
        const settings = await app.inject({ method: 'GET', url: '/api/settings', headers });
        expect(settings.body).not.toContain('s3cret');
        expect(settings.body).not.toContain('smtp');
    });

    it('400s an invalid body or a username with no password', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const put = (payload: object) => app.inject({ method: 'PUT', url: '/api/admin/email', headers: { cookie, origin: TEST_ORIGIN }, payload });
        const insecure = await put({ ...smtp, security: 'none' });
        expect(insecure.statusCode).toBe(400);
        expect(insecure.body).not.toContain('s3cret');
        expect((await put({ ...smtp, extra: 1 })).statusCode).toBe(400);
        const { password: _p, ...noPassword } = smtp;
        const res = await put(noPassword);
        expect(res.statusCode).toBe(400);
        expect(res.body).not.toContain('s3cret');
    });
});

describe('POST /api/admin/email/test', () => {
    const smtp = { host: 'smtp.acme.test', port: 587, security: 'starttls', username: 'bot', password: 's3cret', from_address: 'atlas@acme.test' };

    it('409 until the mail server is saved, then sends to the caller and returns { ok: true }', async () => {
        mail.sendMail.mockReset().mockResolvedValue({});
        const { cookie } = await createTestUser({ org_role: 'admin', email: 'admin@acme.test' });
        const headers = { cookie, origin: TEST_ORIGIN };
        const before = await app.inject({ method: 'POST', url: '/api/admin/email/test', headers });
        expect(before.statusCode).toBe(409);
        expect(before.json().error).toBe('Save the mail server first');
        expect(mail.sendMail).not.toHaveBeenCalled();

        await app.inject({ method: 'PUT', url: '/api/admin/email', headers, payload: smtp });
        const res = await app.inject({ method: 'POST', url: '/api/admin/email/test', headers });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ ok: true });
        expect(mail.sendMail).toHaveBeenCalledTimes(1);
        expect(mail.sendMail.mock.calls[0]![0].to).toBe('admin@acme.test');
    });

    it('a failed send returns ok: false with the error and never the password', async () => {
        mail.sendMail.mockReset().mockRejectedValue(new Error('Invalid login: 535 nope'));
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const headers = { cookie, origin: TEST_ORIGIN };
        await app.inject({ method: 'PUT', url: '/api/admin/email', headers, payload: smtp });
        const res = await app.inject({ method: 'POST', url: '/api/admin/email/test', headers });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ ok: false, error: 'Invalid login: 535 nope' });
        expect(res.body).not.toContain('s3cret');
    });

    it('is 403 for a member', async () => {
        expect((await asMember('POST', '/api/admin/email/test')).statusCode).toBe(403);
    });
});

describe('isValidLogLevel', () => {
    it('accepts the six canonical levels and rejects anything else', () => {
        for (const l of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) expect(isValidLogLevel(l)).toBe(true);
        for (const l of ['verbose', '', 'INFO']) expect(isValidLogLevel(l)).toBe(false);
    });
});
