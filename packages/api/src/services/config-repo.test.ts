import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createTestUser } from '../../tests/_auth.js';
import { insertProject } from '../../tests/_items.js';
import { backupNow, getConfigRepo, restoreNow, tickConfigRepo, updateConfigRepo } from './config-repo.js';
import { decrypt, encrypt } from './crypto.js';

// Back up to a local bare repo, then restore into an emptied database.
let actor: { user_id: string; ip: string | null };
let remote: string;
const KEY = process.env['ATLAS_MASTER_KEY'];
const commits = () => Number(execFileSync('git', ['-C', remote, 'rev-list', '--count', 'main']).toString().trim());

beforeEach(async () => {
    process.env['ATLAS_CONFIG_REPO_ALLOW_FILE_URLS'] = '1';
    await truncateAll();
    actor = { user_id: (await createTestUser({ org_role: 'admin', email: 'lead@acme.test' })).user.id, ip: null };
    remote = mkdtempSync(join(tmpdir(), 'atlas-config-remote-'));
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    await updateConfigRepo({ repo_url: `file://${remote}`, credential_id: null, branch: 'main', interval_minutes: 5 }, actor);
});

afterEach(() => {
    process.env['ATLAS_MASTER_KEY'] = KEY;
    rmSync(remote, { recursive: true, force: true });
});

afterAll(async () => {
    await closeTestDb();
});

describe('config repo', () => {
    it('backs up, skips an unchanged config, and commits a change', async () => {
        await insertProject('p1', 'ATL');
        const first = await backupNow(actor);
        expect(first.last_ok).toBe(true);
        expect(first.last_commit).toMatch(/^[0-9a-f]{40}$/);
        expect(commits()).toBe(1);

        // The tick is due (the interval is measured from the last sync), but nothing changed.
        expect(await tickConfigRepo(new Date(Date.now() + 10 * 60_000))).toBeNull();
        expect(commits()).toBe(1);

        await testDb.updateTable('projects').set({ name: 'Renamed' }).where('id', '=', 'p1').execute();
        expect(await tickConfigRepo(new Date(Date.now() + 10 * 60_000))).toMatch(/^Backed up as /);
        expect(commits()).toBe(2);
    });

    it('restores projects and sealed secrets into an emptied server, stepping a same-email account aside', async () => {
        await insertProject('p1', 'ATL');
        await testDb.insertInto('environment_secrets').values({ id: 'es1', key: 'API_TOKEN', value_encrypted: encrypt('s3cret'), updated_at: new Date().toISOString() }).execute();
        await backupNow(actor);

        // A new server: fresh install, first admin with the same email but a new id.
        await truncateAll();
        const fresh = (await createTestUser({ org_role: 'admin', email: 'lead@acme.test' })).user.id;
        await updateConfigRepo({ repo_url: `file://${remote}`, credential_id: null, branch: 'main', interval_minutes: 5 }, { user_id: fresh, ip: null });

        const { message } = await restoreNow({ user_id: fresh, ip: null });
        expect(message).toMatch(/^Restored \d+ rows/);
        expect((await testDb.selectFrom('projects').select('name').where('id', '=', 'p1').executeTakeFirst())?.name).toBeDefined();
        const secret = await testDb.selectFrom('environment_secrets').select('value_encrypted').where('key', '=', 'API_TOKEN').executeTakeFirstOrThrow();
        expect(decrypt(secret.value_encrypted)).toBe('s3cret');
        const users = await testDb.selectFrom('users').select(['id', 'email', 'status']).orderBy('email').execute();
        expect(users.find((u) => u.email === 'lead@acme.test')?.id).toBe(actor.user_id);
        expect(users.find((u) => u.id === fresh)?.status).toBe('deactivated');
        // The restore keeps this server's own repo settings.
        expect((await getConfigRepo()).repo_url).toBe(`file://${remote}`);
    });

    it('refuses a backup sealed under another master key, writing nothing', async () => {
        await insertProject('p1', 'ATL');
        await backupNow(actor);
        await testDb.deleteFrom('projects').execute();
        process.env['ATLAS_MASTER_KEY'] = Buffer.from('another-master-key-for-atlas-ok!').toString('base64');
        await expect(restoreNow(actor)).rejects.toThrow(/different ATLAS_MASTER_KEY/);
        expect(await testDb.selectFrom('projects').select('id').execute()).toEqual([]);
    });
});
