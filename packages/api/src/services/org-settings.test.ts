// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { getOrgSettings, updateOrgSettings } from './org-settings.js';

beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await closeTestDb();
});

describe('org settings', () => {
    it('reads the singleton and never exposes the OIDC client secret', async () => {
        await testDb.updateTable('org_settings').set({ oidc_client_secret_enc: 'sealed-secret' }).execute();
        const s = await getOrgSettings();
        expect(s).toMatchObject({ org_name: '', scheduling_timezone: 'UTC', oidc_client_secret_set: true });
        expect(JSON.stringify(s)).not.toContain('sealed-secret');
    });

    it('updates org name and scheduling timezone', async () => {
        const s = await updateOrgSettings({ org_name: 'Acme', scheduling_timezone: 'Europe/London' });
        expect(s).toMatchObject({ org_name: 'Acme', scheduling_timezone: 'Europe/London' });
    });

    it('no longer carries a workspace folder (each runner has its own)', async () => {
        expect(await getOrgSettings()).not.toHaveProperty('workspace_path');
    });

    it('reports when guardrails were published, as ISO', async () => {
        expect((await getOrgSettings()).guardrails_published_at).toBeNull();
        await testDb.updateTable('org_settings').set({ guardrails_published_at: '2026-10-01T12:00:00.000Z' } as never).execute();
        expect((await getOrgSettings()).guardrails_published_at).toBe('2026-10-01T12:00:00.000Z');
    });

    it('reports AI as enabled only when ATLAS_AI_ENABLED is exactly true', async () => {
        const before = process.env['ATLAS_AI_ENABLED'];
        try {
            process.env['ATLAS_AI_ENABLED'] = 'true';
            expect((await getOrgSettings()).ai_enabled).toBe(true);
            process.env['ATLAS_AI_ENABLED'] = '1';
            expect((await getOrgSettings()).ai_enabled).toBe(false);
        } finally {
            if (before === undefined) delete process.env['ATLAS_AI_ENABLED'];
            else process.env['ATLAS_AI_ENABLED'] = before;
        }
    });

    it('updates only the fields given, and an empty patch changes nothing', async () => {
        await updateOrgSettings({ org_name: 'Acme', scheduling_timezone: 'Asia/Kolkata' });
        expect(await updateOrgSettings({ scheduling_timezone: 'UTC' })).toMatchObject({ org_name: 'Acme', scheduling_timezone: 'UTC' });
        expect(await updateOrgSettings({ org_name: 'Beta' })).toMatchObject({ org_name: 'Beta', scheduling_timezone: 'UTC' });
        const { updated_at } = await testDb.selectFrom('org_settings').select('updated_at').executeTakeFirstOrThrow();
        expect(await updateOrgSettings({})).toMatchObject({ org_name: 'Beta' });
        const after = await testDb.selectFrom('org_settings').select('updated_at').executeTakeFirstOrThrow();
        expect(String(after.updated_at)).toBe(String(updated_at));
    });
});
