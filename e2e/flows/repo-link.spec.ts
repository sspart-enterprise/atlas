// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_GITHUB_API_PORT } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { createProject, deleteProject } from '../helpers/projects.js';
import { fakeGithubCredential, fakeGithubRepo, removeFakeGithubRepo } from '../helpers/fake-github.js';

// Link-only repos (the Add repo default): the picker lists the credential's
// repos from a fake GitHub REST API (ATLAS_GITHUB_API_BASE, global-setup.ts),
// search narrows it, picking one fills the name, and Link repo checks the
// remote with ls-remote (the fake github.com git rewrite) and clones nothing.
// Project prefix RLK; the project, credential and fake repo are removed.

const NAME = 'Rhea Links';
const CRED = 'e2e-repo-link';
const REPO = 'rlk-engine';
// The in-process executor's folder: ATLAS_WORKSPACE_PATH from global-setup.
const WORKSPACE = fileURLToPath(new URL('../../e2e-logs/data/workspace', import.meta.url));

const listing = (name: string) => ({
    owner: { login: 'atlas-e2e' },
    name,
    full_name: `atlas-e2e/${name}`,
    clone_url: `https://github.com/atlas-e2e/${name}.git`,
    default_branch: 'main',
    private: true,
});

const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url?.startsWith('/user/repos')) {
        res.end(JSON.stringify([listing(REPO), listing('rlk-docs')]));
        return;
    }
    res.statusCode = 404;
    res.end('{}');
});

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'RLK'`)) await deleteProject(request, id ?? '');
    for (const [id] of sql(`SELECT id FROM credentials WHERE label = '${CRED}'`)) await request.delete(`${API}/api/credentials/${id}`);
    removeFakeGithubRepo(REPO);
}

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    await new Promise<void>((r) => server.listen(FAKE_GITHUB_API_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async ({ request }) => {
    server.close();
    await cleanup(request);
});

test.describe('Add repo, link (default)', () => {
    test('search the credential’s repos, pick one, link it: Ready at once and nothing is cloned', async ({ page, request }) => {
        const project = await createProject(request, NAME, 'RLK', 'Link-only repos');
        await fakeGithubCredential(request, CRED);
        fakeGithubRepo(REPO);

        await goto(page, `/projects/${project.id}?tab=repos`);
        await page.getByRole('button', { name: 'Add repo' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('combobox', { name: 'Git credential' }).click();
        await page.getByRole('option', { name: new RegExp(CRED) }).click();

        await dialog.getByLabel('Search repositories').fill('engine');
        await expect(dialog.getByRole('button', { name: /^rlk-docs/ })).toHaveCount(0);
        await dialog.getByRole('button', { name: new RegExp(`^${REPO}`) }).click();
        await expect(dialog.getByLabel(/^Name/)).toHaveValue(REPO);

        await dialog.getByRole('button', { name: 'Link repo' }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByText(REPO, { exact: true })).toBeVisible();
        await expect(page.getByText('Ready').last()).toBeVisible();

        expect(one(`SELECT git_path FROM project_repos WHERE project_id = '${project.id}' AND name = '${REPO}'`)).toBe('');
        expect(existsSync(join(WORKSPACE, REPO))).toBe(false);
    });
});
