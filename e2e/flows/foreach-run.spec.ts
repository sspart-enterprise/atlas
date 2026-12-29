// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { one } from '../helpers/db.js';
import { fakeGhCalls, fakeGithubBranches } from '../helpers/fake-github.js';
import { createWf, dropForeachProject, getRun, graphOf, liveChildren, makeForeachProject, statusOf, waitRun, type ForeachProject } from '../helpers/foreach.js';

// ADR 0059 — a For-each batch end to end, in the e2e API's in-process executor:
// a project of three repos, two of which target net8.0 (one in a .csproj, one
// through Directory.Build.props' TargetFrameworks) and one netstandard2.0. The
// loop workflow is the template's shape with Scripts in place of the Coder and
// dotnet: the filter skips the third repo, a Script makes the change and
// publishes a variable through $ATLAS_OUTPUT, a build Script reads it back as
// ATLAS_VAR_*, and End pushes and opens one PR per repo through the fake gh.
// Project prefix FEH.

const PREFIX = 'FEH';
const REPOS = [
    { name: 'feh-api', files: { 'src/Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n' } },
    { name: 'feh-web', files: { 'Directory.Build.props': '<Project><PropertyGroup><TargetFrameworks>net6.0;net8.0</TargetFrameworks></PropertyGroup></Project>\n', 'src/Web/Web.csproj': '<Project Sdk="Microsoft.NET.Sdk"/>\n' } },
    { name: 'feh-lib', files: { 'src/Lib/Lib.csproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>netstandard2.0</TargetFramework></PropertyGroup></Project>\n' } },
];
// The template's filter, verbatim (migrate-all-repos-loop.json).
const FILTER = "grep -rqE '<TargetFrameworks?>[^<]*net8\\.0' --include=*.csproj --include=*.props .";

let project: ForeachProject;
let loopId = '';
let parentId = '';

test.beforeAll(async ({ request }) => {
    project = await makeForeachProject(request, PREFIX, REPOS);
    loopId = (
        await createWf(request, {
            name: 'FEH migrate one repo',
            project_id: project.id,
            input_kind: 'repo',
            push_code: true,
            raises_pr: true,
            graph: graphOf(
                [
                    { id: 'start', type: 'start' },
                    { id: 'filter', type: 'script', label: 'filter', command: FILTER },
                    { id: 'change', type: 'script', label: 'change', command: 'sleep 2 && echo "net9.0" > MIGRATED.md && echo "status=migrated" >> "$ATLAS_OUTPUT"' },
                    { id: 'build', type: 'script', label: 'build', command: 'test -f MIGRATED.md && test "$ATLAS_VAR_CHANGE_STATUS" = migrated && test "$ATLAS_VAR_STATUS" = migrated' },
                    { id: 'end', type: 'end' },
                    { id: 'end-skipped', type: 'end', result: 'skipped' },
                ],
                [
                    { source: 'start', target: 'filter' },
                    { source: 'filter', target: 'change' },
                    { source: 'filter', target: 'end-skipped', kind: 'fail' },
                    { source: 'change', target: 'build' },
                    { source: 'build', target: 'end' },
                ],
            ),
        })
    ).id;
    parentId = (
        await createWf(request, {
            name: 'FEH migrate all repos',
            project_id: project.id,
            input_kind: 'none',
            graph: graphOf(
                [
                    { id: 'start', type: 'start' },
                    { id: 'each', type: 'foreach', label: 'Every repo', sub_workflow_id: loopId, max_parallel: 2 },
                    { id: 'end', type: 'end' },
                ],
                [
                    { source: 'start', target: 'each' },
                    { source: 'each', target: 'end' },
                ],
            ),
        })
    ).id;
});

test.afterAll(async ({ request }) => {
    await dropForeachProject(request, PREFIX, REPOS.map((r) => r.name));
});

test('Run now on a project workflow: two repos migrate and open PRs, one is skipped, the parent completes', async ({ page, request }) => {
    test.setTimeout(180_000);
    const prsBefore = fakeGhCalls().length;

    await goto(page, `/workflows/${parentId}`);
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.waitForURL(new RegExp(`/workflows/${parentId}/runs/[0-9a-f-]+$`));
    const runId = page.url().split('/').pop() ?? '';

    const done = await waitRun(request, runId, statusOf, 'completed', 150_000);
    expect(done.vars).toMatchObject({ 'foreach.each.completed': '2', 'foreach.each.skipped': '1', 'foreach.each.failed': '0' });
    expect(done.foreach).toEqual([expect.objectContaining({ node_id: 'each', total: 3, completed: 2, skipped: 1, running: 0, needs_attention: 0, pending: 0 })]);

    const kids = liveChildren(done);
    expect(Object.keys(kids).sort()).toEqual(['feh-api', 'feh-lib', 'feh-web']);
    expect(kids['feh-lib']).toMatchObject({ status: 'completed', result: 'skipped', pr_url: null });
    for (const name of ['feh-api', 'feh-web']) {
        expect(kids[name]).toMatchObject({ status: 'completed', result: null, pr_url: `https://github.com/atlas-e2e/${name}/pull/1` });
        // Each child works on its own branch, pushed to its own repo.
        expect(fakeGithubBranches(name)).toContain(kids[name]?.branch);
    }
    // The skipped repo pushed nothing.
    expect(fakeGithubBranches('feh-lib')).toEqual(['main']);
    const prs = fakeGhCalls().slice(prsBefore);
    expect(prs.map((p) => p.repo).sort()).toEqual(['atlas-e2e/feh-api', 'atlas-e2e/feh-web']);
    expect(prs.every((p) => p.base === 'main')).toBe(true);

    // max_parallel 2: the third child began only after one of the first two ended.
    const starts = one(
        `SELECT string_agg(to_char(started_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || coalesce(to_char(finished_at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), ''), ',' ORDER BY started_at) FROM workflow_runs WHERE parent_workflow_run_id = '${runId}'`,
    )
        .split(',')
        .map((s) => s.split('|'));
    expect(starts).toHaveLength(3);
    const [first, second, third] = starts as [string[], string[], string[]];
    expect(third[0]! >= [first[1]!, second[1]!].sort()[0]!).toBe(true);

    // The run page: the For-each panel's counts, filter tabs, PR and run links.
    const panel = page.getByRole('region', { name: 'For each: Every repo' });
    await expect(panel.getByText('Every repo · 3 repos')).toBeVisible();
    await expect(panel.getByText('2 completed · 1 skipped · 0 running · 0 need attention · 0 pending')).toBeVisible();
    await expect(panel.getByRole('tab', { name: 'Completed 2' })).toBeVisible();
    await expect(panel.getByRole('tab', { name: 'Skipped 1' })).toBeVisible();
    // No bulk actions once the run is over.
    await expect(panel.getByRole('button', { name: /Retry failed|Cancel all waiting/ })).toHaveCount(0);
    const api = panel.getByTestId(`foreach-row-${project.repos[0]?.id}`);
    await expect(api.getByText('completed', { exact: true })).toBeVisible();
    await expect(api.getByRole('link', { name: 'PR' })).toHaveAttribute('href', 'https://github.com/atlas-e2e/feh-api/pull/1');
    const lib = panel.getByTestId(`foreach-row-${project.repos[2]?.id}`);
    await expect(lib.getByText('skipped', { exact: true })).toBeVisible();
    await expect(lib.getByRole('link', { name: 'PR' })).toHaveCount(0);
    await panel.getByRole('tab', { name: 'Skipped 1' }).click();
    await expect(panel.getByTestId(/^foreach-row-/)).toHaveCount(1);
    await panel.getByRole('tab', { name: 'All 3' }).click();

    // The parent's Variables: the For-each counts.
    await page.getByRole('button', { name: /^Variables · \d+$/ }).click();
    await expect(page.getByText('foreach.each.completed', { exact: true })).toBeVisible();

    // A child run page: its own variables (the repo it ran on and what the Scripts said).
    await api.getByRole('link', { name: 'Open run' }).click();
    await page.waitForURL(new RegExp(`/workflows/${loopId}/runs/${kids['feh-api']?.id}$`));
    // A For-each child is titled with its repo and links back to the project run.
    await expect(page.getByRole('heading', { level: 1, name: 'feh-api' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'part of the For-each run' })).toHaveAttribute('href', new RegExp(`/runs/${runId}$`));
    await page.getByRole('button', { name: /^Variables · \d+$/ }).click();
    for (const k of ['repo_name', 'change.status', 'status']) await expect(page.getByText(k, { exact: true })).toBeVisible();
    await expect(page.getByText('feh-api', { exact: true }).first()).toBeVisible();
    const child = await getRun(request, kids['feh-api']?.id ?? '');
    expect(child.vars).toMatchObject({ repo_id: project.repos[0]?.id, repo_name: 'feh-api', repo_url: project.repos[0]?.url, 'change.status': 'migrated', status: 'migrated' });
    // Child outputs stay on the child (call 9).
    expect(done.vars['status']).toBeUndefined();
});
