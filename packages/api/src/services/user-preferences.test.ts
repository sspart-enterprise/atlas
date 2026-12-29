// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createUser } from './users.js';
import { UpdatePreferencesSchema } from '@atlas/shared';
import {
    getNotifyChannel,
    getPreferences,
    listNotifyRecipients,
    recordNotifyTest,
    revealNotifyToken,
    revealNotifyWebhook,
    updatePreferences,
} from './user-preferences.js';

let userId: string;

beforeEach(async () => {
    await truncateAll();
    userId = (await createUser({ email: 'p@example.com', display_name: 'P', org_role: 'member' })).id;
});
afterAll(async () => {
    await closeTestDb();
});

describe('user preferences', () => {
    it('defaults for a new user, with no secrets set', async () => {
        expect(await getPreferences(userId)).toEqual({
            notify_provider: 'telegram',
            notify_token_set: false,
            notify_chat_id: null,
            notify_webhook_set: false,
            notify_event_toggles: {},
            notify_last_test_ok: null,
            notify_endpoint_label: null,
            quiet_hours_from: null,
            quiet_hours_to: null,
            quiet_hours_enabled: false,
            timezone: null,
            terminal_idle_notify_seconds: 300,
        });
    });

    it('encrypts the token and webhook at rest and never returns them from getPreferences', async () => {
        const prefs = await updatePreferences(userId, { notify_token: 'bot-secret', notify_webhook: 'https://hook/sig=x' });
        expect(prefs.notify_token_set).toBe(true);
        expect(prefs.notify_webhook_set).toBe(true);
        expect(JSON.stringify(prefs)).not.toContain('bot-secret');
        const row = await testDb.selectFrom('users').select(['notify_token_enc', 'notify_webhook_enc']).executeTakeFirstOrThrow();
        expect(row.notify_token_enc).not.toContain('bot-secret');
        expect(row.notify_webhook_enc).not.toContain('sig=x');
        expect(await revealNotifyToken(userId)).toBe('bot-secret');
        expect(await revealNotifyWebhook(userId)).toBe('https://hook/sig=x');
    });

    it('null or empty clears a secret', async () => {
        await updatePreferences(userId, { notify_token: 'x' });
        await updatePreferences(userId, { notify_token: null });
        expect(await revealNotifyToken(userId)).toBeNull();
    });

    it('a channel change clears the last connectivity result; other fields do not', async () => {
        await recordNotifyTest(userId, true, '@bot');
        await updatePreferences(userId, { quiet_hours_enabled: true });
        expect((await getPreferences(userId)).notify_last_test_ok).toBe(1);
        await updatePreferences(userId, { notify_provider: 'teams' });
        const p = await getPreferences(userId);
        expect(p.notify_last_test_ok).toBeNull();
        expect(p.notify_endpoint_label).toBeNull();
    });

    it('recordNotifyTest stores the label only on success', async () => {
        await recordNotifyTest(userId, true, '@bot');
        expect((await getPreferences(userId)).notify_endpoint_label).toBe('@bot');
        await recordNotifyTest(userId, false, '@bot');
        const p = await getPreferences(userId);
        expect(p.notify_last_test_ok).toBe(0);
        expect(p.notify_endpoint_label).toBeNull();
    });

    it('round-trips toggles, quiet hours, timezone, idle seconds and profile fields', async () => {
        await updatePreferences(userId, {
            display_name: 'Pat',
            accent_color: '#112233',
            notify_event_toggles: { 'workflow.parked': false },
            quiet_hours_from: '22:00',
            quiet_hours_to: '07:00',
            quiet_hours_enabled: true,
            timezone: 'Asia/Kolkata',
            terminal_idle_notify_seconds: 600,
        });
        expect(await getPreferences(userId)).toMatchObject({
            notify_event_toggles: { 'workflow.parked': false },
            quiet_hours_from: '22:00',
            quiet_hours_to: '07:00',
            quiet_hours_enabled: true,
            timezone: 'Asia/Kolkata',
            terminal_idle_notify_seconds: 600,
        });
        const row = await testDb.selectFrom('users').select(['display_name', 'accent_color']).executeTakeFirstOrThrow();
        expect(row).toEqual({ display_name: 'Pat', accent_color: '#112233' });
    });

    it('only touches the given user', async () => {
        const other = await createUser({ email: 'o@example.com', display_name: 'O', org_role: 'member' });
        await updatePreferences(userId, { notify_chat_id: '42' });
        expect((await getPreferences(other.id)).notify_chat_id).toBeNull();
    });

    it('lists only active users with a working channel as recipients, secrets decrypted', async () => {
        const teams = await createUser({ email: 't@example.com', display_name: 'T', org_role: 'member' });
        const gone = await createUser({ email: 'g@example.com', display_name: 'G', org_role: 'member' });
        await updatePreferences(userId, { notify_token: 'tok' }); // no chat id → not configured
        await updatePreferences(teams.id, { notify_provider: 'teams', notify_webhook: 'https://hook' });
        await updatePreferences(gone.id, { notify_provider: 'teams', notify_webhook: 'https://hook2' });
        await testDb.updateTable('users').set({ status: 'deactivated' }).where('id', '=', gone.id).execute();
        const r = await listNotifyRecipients();
        expect(r.map((x) => x.user_id)).toEqual([teams.id]);
        expect(r[0]?.channel).toEqual({ provider: 'teams', token: null, chat_id: null, webhook_url: 'https://hook', email: 't@example.com', smtp: null });
        expect(await getNotifyChannel(userId)).toMatchObject({ token: 'tok', chat_id: null });
    });

    it('a Slack user with a webhook is a notify recipient; without one is not', async () => {
        const withHook = await createUser({ email: 's1@example.com', display_name: 'S1', org_role: 'member' });
        const without = await createUser({ email: 's2@example.com', display_name: 'S2', org_role: 'member' });
        await updatePreferences(withHook.id, { notify_provider: 'slack', notify_webhook: 'https://hooks.slack.com/x' });
        await updatePreferences(without.id, { notify_provider: 'slack' });
        const r = await listNotifyRecipients();
        expect(r.map((x) => x.user_id)).toEqual([withHook.id]);
        expect(r[0]?.channel.provider).toBe('slack');
    });

    it('an undecryptable mail-server password only affects Email users, never Telegram/Teams/Slack', async () => {
        await testDb
            .updateTable('org_settings')
            .set({ smtp_host: 'smtp.acme.test', smtp_from: 'atlas@acme.test', smtp_username: 'bot', smtp_password_enc: 'not-ciphertext' })
            .where('id', '=', 1)
            .execute();
        await updatePreferences(userId, { notify_token: 'tok', notify_chat_id: '42' });
        expect((await listNotifyRecipients()).map((x) => x.user_id)).toEqual([userId]);
        expect(await getNotifyChannel(userId)).toMatchObject({ provider: 'telegram', smtp: null });
        const mail = await createUser({ email: 'm@example.com', display_name: 'M', org_role: 'member' });
        await updatePreferences(mail.id, { notify_provider: 'email' });
        await expect(getNotifyChannel(mail.id)).rejects.toThrow();
    });

    it('saving notify_provider "slack" is accepted by the schema and the database', async () => {
        expect(UpdatePreferencesSchema.safeParse({ notify_provider: 'slack' }).success).toBe(true);
        await updatePreferences(userId, { notify_provider: 'slack' });
        expect((await getPreferences(userId)).notify_provider).toBe('slack');
    });
});
