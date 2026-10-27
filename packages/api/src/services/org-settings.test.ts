import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
        expect(s).toMatchObject({ org_name: '', scheduling_timezone: 'UTC', workspace_path: '', oidc_client_secret_set: true });
        expect(JSON.stringify(s)).not.toContain('sealed-secret');
    });

    it('updates org name and scheduling timezone', async () => {
        const s = await updateOrgSettings({ org_name: 'Acme', scheduling_timezone: 'Europe/London' });
        expect(s).toMatchObject({ org_name: 'Acme', scheduling_timezone: 'Europe/London' });
    });

    it('creates the workspace folder before saving it', async () => {
        const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ws-')), 'nested', 'ws');
        expect((await updateOrgSettings({ workspace_path: dir })).workspace_path).toBe(dir);
        expect(fs.existsSync(dir)).toBe(true);
    });

    it('rejects a relative workspace path with a 400 and saves nothing', async () => {
        await expect(updateOrgSettings({ workspace_path: 'relative/ws' })).rejects.toMatchObject({ status: 400, kind: 'validation_error' });
        expect((await getOrgSettings()).workspace_path).toBe('');
    });
});
