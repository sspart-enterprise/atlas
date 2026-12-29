// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createTestUser } from '../../tests/_auth.js';
import { getEmailSettings, loadSmtp, updateEmailSettings } from './email-settings.js';

let actor: { user_id: string; ip: string | null };
const base = {
    host: 'smtp.acme.test',
    port: 587,
    security: 'starttls' as const,
    username: 'bot',
    from_address: 'atlas@acme.test',
};
const row = () => testDb.selectFrom('org_settings').selectAll().executeTakeFirstOrThrow();
const audits = () => testDb.selectFrom('audit_log').select(['action', 'target_type', 'user_id', 'detail', 'ip']).orderBy('id').execute();

beforeEach(async () => {
    await truncateAll();
    actor = { user_id: (await createTestUser({ org_role: 'admin' })).user.id, ip: '10.0.0.1' };
});

afterAll(async () => {
    await closeTestDb();
});

describe('org mail-server settings', () => {
    it('a) a fresh install is not configured', async () => {
        expect(await getEmailSettings()).toEqual({
            host: null,
            port: 587,
            security: 'starttls',
            username: null,
            password_set: false,
            from_address: null,
            configured: false,
        });
        expect(await loadSmtp()).toBeNull();
    });

    it('b) save stores the password encrypted and loadSmtp returns it decrypted', async () => {
        const saved = await updateEmailSettings({ ...base, password: 's3cret' }, actor);
        expect(saved).toEqual({
            host: 'smtp.acme.test',
            port: 587,
            security: 'starttls',
            username: 'bot',
            password_set: true,
            from_address: 'atlas@acme.test',
            configured: true,
        });
        expect(JSON.stringify(saved)).not.toContain('s3cret');
        const r = await row();
        expect(r.smtp_password_enc).toBeTruthy();
        expect(r.smtp_password_enc).not.toContain('s3cret');
        expect(await loadSmtp()).toEqual({
            host: 'smtp.acme.test',
            port: 587,
            security: 'starttls',
            username: 'bot',
            password: 's3cret',
            from: 'atlas@acme.test',
        });
    });

    it('c) saving without a password keeps it; password: null clears it', async () => {
        await updateEmailSettings({ ...base, password: 's3cret' }, actor);
        const kept = await updateEmailSettings({ ...base, port: 2525 }, actor);
        expect(kept).toMatchObject({ port: 2525, password_set: true });
        expect(await loadSmtp()).toMatchObject({ port: 2525, password: 's3cret' });

        const cleared = await updateEmailSettings({ ...base, username: null, password: null }, actor);
        expect(cleared).toMatchObject({ username: null, password_set: false });
        expect((await row()).smtp_password_enc).toBeNull();
        expect(await loadSmtp()).toMatchObject({ username: null, password: null });
    });

    it('d) the audit row says password_changed and never holds the password', async () => {
        await updateEmailSettings({ ...base, password: 's3cret' }, actor);
        await updateEmailSettings(base, actor);
        const [first, second] = await audits();
        expect(JSON.stringify(first?.detail)).not.toContain('s3cret');
        expect(first).toMatchObject({
            action: 'email.update',
            target_type: 'org_settings',
            user_id: actor.user_id,
            detail: {
                host: 'smtp.acme.test',
                port: 587,
                security: 'starttls',
                username: 'bot',
                from_address: 'atlas@acme.test',
                password_changed: true,
            },
        });
        expect(second?.detail).toMatchObject({ password_changed: false });
    });

    it('refuses a username with no password stored or sent, and writes nothing', async () => {
        await expect(updateEmailSettings(base, actor)).rejects.toMatchObject({ status: 400 });
        expect(await getEmailSettings()).toMatchObject({ host: null, configured: false });
        expect(await audits()).toEqual([]);
        // A username with a password being cleared in the same save is refused too.
        await updateEmailSettings({ ...base, password: 's3cret' }, actor);
        await expect(updateEmailSettings({ ...base, password: null }, actor)).rejects.toMatchObject({ status: 400 });
    });

    it('an unauthenticated relay saves with no username and no password', async () => {
        const saved = await updateEmailSettings({ ...base, port: 25, security: 'none', username: null }, actor);
        expect(saved).toMatchObject({ security: 'none', username: null, password_set: false, configured: true });
        expect(await loadSmtp()).toEqual({ host: 'smtp.acme.test', port: 25, security: 'none', username: null, password: null, from: 'atlas@acme.test' });
    });
});
