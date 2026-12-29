// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { API, apiPost } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';

// Admin → Config repo end to end (ADR 0056): back up to a local bare repo
// (the e2e API allows file:// URLs), see the commit and the status, then change
// a project and restore it from the repo through the confirm dialog.

const PREFIX = 'CFR';
let remote: string;
const commits = () => Number(execFileSync('git', ['-C', remote, 'rev-list', '--count', 'main']).toString().trim());

async function cleanup(request: import('@playwright/test').APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = '${PREFIX}'`)) await request.delete(`${API}/api/projects/${id}`);
    await request.put(`${API}/api/admin/config-repo`, { data: { repo_url: null, credential_id: null, branch: 'main', interval_minutes: 60 } });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    remote = mkdtempSync(join(tmpdir(), 'atlas-e2e-config-repo-'));
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
});

test.afterAll(async ({ request }) => {
    await cleanup(request);
    rmSync(remote, { recursive: true, force: true });
});

test('back up the configuration to git, then restore a changed project from it', async ({ page, request }) => {
    test.setTimeout(90_000);
    await apiPost(request, '/api/projects', { name: 'Config repo demo', issue_key_prefix: PREFIX });
    const res = await request.put(`${API}/api/admin/config-repo`, {
        data: { repo_url: `file://${remote}`, credential_id: null, branch: 'main', interval_minutes: 60 },
    });
    expect(res.status(), await res.text()).toBe(200);

    await page.goto('/admin/config-repo', { waitUntil: 'load' });
    await expect(page.getByLabel('Repository URL')).toHaveValue(`file://${remote}`);
    await page.getByRole('button', { name: 'Back up now' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /Backed up as [0-9a-f]{7} ·/ })).toBeVisible();
    expect(commits()).toBe(1);
    const files = execFileSync('git', ['-C', remote, 'ls-tree', '-r', '--name-only', 'main']).toString();
    expect(files).toContain('manifest.json');
    expect(files).toContain('tables/projects.json');

    // Nothing changed: no second commit.
    await page.getByRole('button', { name: 'Back up now' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Up to date ·' })).toBeVisible();
    expect(commits()).toBe(1);

    sql(`UPDATE projects SET name = 'Changed after backup' WHERE issue_key_prefix = '${PREFIX}'`);
    await page.getByRole('button', { name: 'Restore from repo' }).click();
    const dialog = page.getByRole('dialog', { name: 'Restore configuration?' });
    await expect(dialog).toContainText('ATLAS_MASTER_KEY');
    await dialog.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByText(/Restored \d+ rows from [0-9a-f]{7}/).first()).toBeVisible();
    expect(one(`SELECT name FROM projects WHERE issue_key_prefix = '${PREFIX}'`)).toBe('Config repo demo');
    expect(one(`SELECT count(*) FROM audit_log WHERE action IN ('config_repo.backup', 'config_repo.restore')`)).not.toBe('0');
});
