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

    it('no longer carries a workspace folder (spec §7.2: each runner has its own)', async () => {
        expect(await getOrgSettings()).not.toHaveProperty('workspace_path');
    });
});
