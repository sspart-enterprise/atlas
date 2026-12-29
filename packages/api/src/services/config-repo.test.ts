// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createTestUser } from '../../tests/_auth.js';
import { insertProject, insertProjectRepo } from '../../tests/_items.js';
import { backupNow, getConfigRepo, restoreNow, tickConfigRepo, updateConfigRepo } from './config-repo.js';
import { decrypt, encrypt } from './crypto.js';
import { withAdvisoryLock } from './cluster-lock.js';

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

/** Edit the backup the way another Atlas version would have written it, and push it. */
function editRemote(edit: (dir: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-config-edit-'));
    try {
        execFileSync('git', ['clone', '-q', remote, dir]);
        edit(dir);
        execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'edit']);
        execFileSync('git', ['-C', dir, 'push', '-q', 'origin', 'HEAD:main']);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>[];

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

    it('refuses a backup from a newer Atlas schema, writing nothing', async () => {
        await insertProject('p1', 'ATL');
        await backupNow(actor);
        editRemote((dir) => {
            const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
            writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...m, schema_version: '999_future', atlas_version: '9.0.0' }));
        });
        await testDb.deleteFrom('projects').execute();
        await expect(restoreNow(actor)).rejects.toThrow(/newer Atlas \(9\.0\.0\)/);
        expect(await testDb.selectFrom('projects').select('id').execute()).toEqual([]);
    });

    it('restores an older backup that lacks a table and a column, keeping their defaults', async () => {
        await insertProject('p1', 'ATL');
        await backupNow(actor);
        editRemote((dir) => {
            rmSync(join(dir, 'tables', 'budgets.json'));
            const path = join(dir, 'tables', 'projects.json');
            writeFileSync(path, JSON.stringify(readJson(path).map(({ branch_prefix: _drop, ...rest }) => rest)));
        });
        await testDb.deleteFrom('projects').execute();
        const { message } = await restoreNow(actor);
        expect(message).toMatch(/^Restored/);
        const p = await testDb.selectFrom('projects').select(['id', 'branch_prefix']).executeTakeFirstOrThrow();
        expect(p.id).toBe('p1');
        expect(p.branch_prefix).not.toBeUndefined();
    });

    it('backs up a GitHub App credential without its hourly installation token, but with its key', async () => {
        await testDb
            .insertInto('credentials')
            .values({
                id: 'app1',
                label: 'Atlas App',
                kind: 'github_app',
                app_id: '123',
                app_private_key_encrypted: encrypt('-----BEGIN KEY-----'),
                app_installation_owner: 'acme',
                token_encrypted: encrypt('ghs_hourly'),
                expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            })
            .execute();
        await backupNow(actor);
        const out = execFileSync('git', ['-C', remote, 'show', 'main:tables/credentials.json']).toString();
        const row = (JSON.parse(out) as Record<string, unknown>[]).find((r) => r['id'] === 'app1')!;
        expect(row['token_encrypted']).toBeNull();
        expect(row['expires_at']).toBeNull();
        expect(decrypt(row['app_private_key_encrypted'] as string)).toBe('-----BEGIN KEY-----');
    });

    it('refuses on save a credential for another git host, and a backup or restore with no repo set', async () => {
        await testDb.insertInto('credentials').values({ id: 'gl1', label: 'GitLab bot', host: 'gitlab', token_encrypted: encrypt('glpat-xxxxxxxx'), token_fingerprint: 'glpat_xxxx' }).execute();
        await expect(
            updateConfigRepo({ repo_url: 'https://github.com/acme/config.git', credential_id: 'gl1', branch: 'main', interval_minutes: 60 }, actor),
        ).rejects.toThrow(/GitLab credential/);
        await updateConfigRepo({ repo_url: null, credential_id: null, branch: 'main', interval_minutes: 60 }, actor);
        await expect(backupNow(actor)).rejects.toThrow(/Set the config repo first/);
        await expect(restoreNow(actor)).rejects.toThrow(/Set the config repo first/);
        expect((await getConfigRepo()).last_message).toBeNull();
    });

    it('restores a project\'s default workflow, which points back at the project', async () => {
        await insertProject('p1', 'ATL');
        await testDb.insertInto('workflows').values({ id: 'wf1', project_id: 'p1', name: 'Delivery', graph: '{}' } as never).execute();
        await testDb.updateTable('projects').set({ default_workflow_id: 'wf1' }).where('id', '=', 'p1').execute();
        // An identity id: the restore moves its sequence past the restored rows.
        await testDb.insertInto('budgets').values({ scope: 'org', monthly_usd: 100 } as never).execute();
        await backupNow(actor);
        await testDb.deleteFrom('budgets').execute();
        await testDb.updateTable('projects').set({ default_workflow_id: null }).execute();
        await testDb.deleteFrom('workflows').execute();
        await testDb.deleteFrom('projects').execute();
        await restoreNow(actor);
        expect((await testDb.selectFrom('projects').select('default_workflow_id').executeTakeFirstOrThrow()).default_workflow_id).toBe('wf1');
        const restored = await testDb.selectFrom('budgets').select('id').executeTakeFirstOrThrow();
        const next = await testDb.insertInto('budgets').values({ scope: 'project', project_id: 'p1', monthly_usd: 5 } as never).returning('id').executeTakeFirstOrThrow();
        expect(next.id).toBeGreaterThan(restored.id);
    });

    it('a second forced backup with nothing changed pushes nothing', async () => {
        await backupNow(actor);
        expect((await backupNow(actor)).last_message).toBe('Up to date');
        expect(commits()).toBe(1);
    });

    it('answers 409 while another backup or restore holds the lock', async () => {
        await withAdvisoryLock('config-repo', async () => {
            await expect(backupNow(actor)).rejects.toThrow(/already running/);
            await expect(restoreNow(actor)).rejects.toThrow(/already running/);
        });
    });

    it('records an unreachable repo as a failed backup, and the tick skips with no repo set', async () => {
        await updateConfigRepo({ repo_url: `file://${remote}-missing`, credential_id: null, branch: 'main', interval_minutes: 5 }, actor);
        await expect(backupNow(actor)).rejects.toMatchObject({ status: 502 });
        expect((await getConfigRepo()).last_ok).toBe(false);
        await updateConfigRepo({ repo_url: null, credential_id: null, branch: 'main', interval_minutes: 5 }, actor);
        expect(await tickConfigRepo()).toBeNull();
    });

    it('refuses a backup whose repo name would climb out of a run workspace, writing nothing', async () => {
        await insertProject('p1', 'ATL');
        await insertProjectRepo('p1');
        const before = (await testDb.selectFrom('project_repos').select('name').executeTakeFirstOrThrow()).name;
        await backupNow(actor);
        editRemote((dir) => {
            const path = join(dir, 'tables', 'project_repos.json');
            writeFileSync(path, JSON.stringify(readJson(path).map((r) => ({ ...r, name: '../../etc' }))));
        });
        await expect(restoreNow(actor)).rejects.toThrow(/not a safe folder name/);
        expect((await testDb.selectFrom('project_repos').select('name').executeTakeFirstOrThrow()).name).toBe(before);
    });

    it('refuses a restore from a missing branch, a repo with no backup, or a damaged table file', async () => {
        await updateConfigRepo({ repo_url: `file://${remote}`, credential_id: null, branch: 'other', interval_minutes: 5 }, actor);
        await expect(restoreNow(actor)).rejects.toThrow(/no other branch/);
        await updateConfigRepo({ repo_url: `file://${remote}`, credential_id: null, branch: 'main', interval_minutes: 5 }, actor);
        await backupNow(actor);
        editRemote((dir) => writeFileSync(join(dir, 'tables', 'teams.json'), '{"not":"a list"}'));
        await expect(restoreNow(actor)).rejects.toThrow(/tables\/teams.json is not a list of rows/);
        editRemote((dir) => writeFileSync(join(dir, 'manifest.json'), 'nope'));
        await expect(restoreNow(actor)).rejects.toThrow(/no Atlas backup/);
    });

    it('never reads a branch as a git option', async () => {
        const marker = join(remote, 'pwned');
        await updateConfigRepo({ repo_url: `file://${remote}`, credential_id: null, branch: `--upload-pack=touch ${marker}`, interval_minutes: 5 }, actor);
        await expect(restoreNow(actor)).rejects.toThrow(/invalid refspec/);
        expect(() => readFileSync(marker)).toThrow();
    });

    it('refuses an http:// URL and a deleted credential on save', async () => {
        await expect(updateConfigRepo({ repo_url: 'http://github.com/acme/c.git', credential_id: 'x', branch: 'main', interval_minutes: 5 }, actor)).rejects.toThrow(/https:/);
        await expect(updateConfigRepo({ repo_url: 'https://github.com/acme/c.git', credential_id: 'gone', branch: 'main', interval_minutes: 5 }, actor)).rejects.toThrow(/no longer exists/);
    });

    it('the tick backs up on the first run and waits out the interval after', async () => {
        await insertProject('p1', 'ATL');
        expect(await tickConfigRepo()).toMatch(/^Backed up as /);
        await testDb.updateTable('projects').set({ name: 'Changed' }).execute();
        expect(await tickConfigRepo()).toBeNull();
        expect(commits()).toBe(1);
    });

    it('restores a backup without users or projects files', async () => {
        await backupNow(actor);
        editRemote((dir) => {
            rmSync(join(dir, 'tables', 'users.json'));
            rmSync(join(dir, 'tables', 'projects.json'));
        });
        expect((await restoreNow(actor)).message).toMatch(/^Restored/);
    });

    it('needs a credential for an https repo', async () => {
        await expect(updateConfigRepo({ repo_url: 'https://github.com/acme/c.git', credential_id: null, branch: 'main', interval_minutes: 5 }, actor)).rejects.toThrow(/Pick a service credential/);
    });

    it('pushes with a stored credential, redacts it from a failure, and says when it was deleted', async () => {
        await testDb.insertInto('credentials').values({ id: 'gen1', label: 'Repo bot', token_encrypted: encrypt('ghp_generic-secret-token'), token_fingerprint: 'ghp_xxxx' }).execute();
        await updateConfigRepo({ repo_url: `file://${remote}`, credential_id: 'gen1', branch: 'main', interval_minutes: 5 }, actor);
        expect((await backupNow(actor)).last_ok).toBe(true);
        await updateConfigRepo({ repo_url: `file://${remote}-missing`, credential_id: 'gen1', branch: 'main', interval_minutes: 5 }, actor);
        const err = await backupNow(actor).catch((e: Error) => e);
        expect(String((err as Error).message)).not.toContain('generic-secret-token');
        await testDb.deleteFrom('credentials').where('id', '=', 'gen1').execute();
        await testDb.updateTable('org_settings').set({ config_repo_credential_id: 'gen1' }).execute();
        await expect(backupNow(actor)).rejects.toThrow(/credential was deleted/);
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
