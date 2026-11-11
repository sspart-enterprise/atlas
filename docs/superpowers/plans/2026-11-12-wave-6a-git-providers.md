# Wave 6a — Git Providers: Interface, GitLab, Generic Git Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every "how do I talk to this git host" decision goes through one `GitProvider` record chosen from the repo URL, with GitHub unchanged, GitLab (gitlab.com or one self-managed host) delivering Tasks as merge requests whose state and pipeline Atlas follows, and any other https git host delivering to "branch pushed".

**Architecture:** `services/git-providers/` holds the interface (`index.ts`), one record per provider (`github.ts`, `gitlab.ts`, `generic.ts`) and the env-host helpers (`host-env.ts`). `providerFor(gitUrl)` picks a record from the URL's host; nothing about the provider is stored on a repo. GitHub's existing functions stay where they are and `github.ts` wraps them; GitLab is REST v4 on the server and `glab` on runners; generic git has `pr: null`, so every caller that would open or read a PR skips it. The credential's provider is the existing `credentials.host` column, widened.

**Tech Stack:** TypeScript strict, Fastify + Kysely + Postgres, GitLab REST v4 over `fetch`, `glab` (runner image only), React + MUI, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-11-enterprise-ii-campaign.md` — Wave 6a (items 1–3, 5–7), "Rules for every wave", "Not doing", "Verification". Reference plans: `2026-11-10-wave-4a-dialect-adapter.md` (interface extraction), `2026-11-10-wave-4b-github-issues-tracker.md` (tracker bridge). Reference ADRs: 0036 (one GitHub host, `credentials.host` is a provider name), 0039 (GitHub Issues bridge), 0041 (replicas).

## Shared changes (approving this plan approves these)

`packages/shared/src/types/index.ts`
- (Task 1) `export type GitProviderId = 'github' | 'gitlab' | 'generic';` and `CredentialHost` (line 124) becomes `= GitProviderId`. Wave 6b adds `bitbucket | bitbucket_dc`.
- (Task 1) `export const GIT_PROVIDER_LABELS: Record<GitProviderId, string> = { github: 'GitHub', gitlab: 'GitLab', generic: 'Generic git' };`
- (Task 1) `IProjectRepo` (line 336) gains `branch_url_template: string | null` (stored) and `provider: GitProviderId` (derived per read by `providerFor(git_url)`, never stored).
- (Task 1) `ExternalLinkKind` (line 1123) gains `'branch'`. `EXTERNAL_LINK_KINDS` stays `['pull_request']`.
- (Task 3) `IOrgSettings` (line 792) gains `gitlab_host: string` (reflects `ATLAS_GITLAB_HOST` at read time; never persisted). This is "the settings schema" the AGENTS.md env-var rule means: it is where `github_host` lives.
- (Task 8) `ExternalLinkKind` gains `'gitlab_issue'`; `export type IGitlabIssueSource = IGithubIssueSource; export type IGitlabIssuesSyncResult = IGithubIssuesSyncResult;`; outward event key `'gitlab.sync_failed'` beside `'github.sync_failed'` in the union, the ordered list and the label map (lines 1020, 1034, 1067): label `GitLab Issues sync failed`, sub `gitlab.sync_failed · a GitLab Issues sync pass errored (sent once per new failure)`.
- Comment-only: `ExternalPrState` / `IItemExternalLink.pr_state` / `IExternalCiCheck` doc comments say "the git host" instead of "GitHub".

`packages/shared/src/schemas/index.ts`
- (Task 1) `CredentialHostSchema` (line 589) `= z.enum(['github', 'gitlab', 'generic'])`. `CredentialKindSchema` (590) unchanged.
- (Task 1) `CreateGithubAppCredentialSchema.host` becomes `z.literal('github').default('github')` (a GitHub App is GitHub only).
- (Task 1) The `CreateCredentialSchema` preprocess also sets `username: 'oauth2'` when `host === 'gitlab'` and no `username` was sent. Every other case keeps the inner default `x-access-token`.
- (Task 1) `GithubRepoUrlSchema` (line 727, not exported) is renamed `RepoUrlSchema` and accepts two **or more** path segments: `/^https:\/\/[^/@?#\s]+\/[^?#\s]+\/[^/?#\s]+?(?:\.git)?\/?$/`, same message. GitLab nested groups and Azure Repos need it; the per-provider shape check moves to the server (`assertRepoUrl`).
- (Task 1) `UpdateProjectRepoSchema` (line 790) gains `branch_url_template: z.string().max(500).regex(/^https:\/\/[^/@\s?#]+\/\S*\{branch\}\S*$/, 'Use an https:// URL that contains {branch}').nullable().optional()`.

`packages/shared/src/runner-protocol/index.ts` (Task 5)
- `RUNNER_PROTOCOL_VERSION` 3 → 4 (once for the wave; if another merged wave already bumped it, +1 from there).
- `IRunnerCapabilities` gains `glab: boolean` and `logged_in: { gh: boolean | null; glab: boolean | null }`.
- `IGitOpPayload` `openPr` arm gains `provider?: 'gitlab'`; `ILocalRpcPayload` `gh.prView` arm gains `provider?: 'gitlab'`. Absent means GitHub (`gh`), so every GitHub frame stays byte-identical.

Nothing else in shared changes.

## Decisions made here (change any)

1. **`providerFor(gitUrl)` reads the host.** Equal to `githubHost()` → GitHub; equal to `gitlabHost()` → GitLab; any other parseable host (`https://`, `http://`, `ssh://`, `git@host:`) → generic. **No parseable host** (`''`, a local path, `file://`) → GitHub, which is what those repos do today (the test project and every `insertRepo` e2e fixture use `git_url ''`).
2. **The provider column already exists.** `credentials.host` is "a provider name" (ADR 0036 decision 10), CHECK `host = 'github'`. It is widened to the provider enum, not duplicated by a second `provider` column that could disagree with it. The wire field stays `host`.
3. **GitLab: REST v4 on the server, `glab` only on runners.** Local mode, and runner mode when the repo has a server credential, open and read MRs over REST with that credential (spec item 3 "local mode and server credential"). A GitLab repo with no credential, in runner mode, goes through the runner's `glab`. GitHub keeps today's paths exactly (runner mode always uses the runner's `gh`). So `runnerFit` requires a `glab` login only for a GitLab repo without a credential.
4. **The runner's GitLab read is `glab api`, not `glab mr view`.** It returns the same JSON the REST path gets, so one pure function (`gitlabPrRead`) folds both. `gh.prView` keeps its name and gains `provider`; renaming it would edit two GitHub assertions (`external-links.test.ts:656`, `ci-follow-through.test.ts:270`) for nothing.
5. **GitHub's functions stay where they are.** `github.ts` wraps `github-host.ts` (static import) and `external-links.ts`'s PR fetchers (dynamic `import('../external-links.js')`, the pattern `external-links.ts:320` already uses). Why: `workflow-engine.integration.test.ts:73` and `workflow-run-events.integration.test.ts:42` mock `fetchGithubPrTitle` on the `external-links` module; moving it would bypass that mock and spawn a real `gh`. The dynamic import also keeps `external-links → git-providers → github` free of a static cycle.
6. **GitLab credential:** a personal, project or group access token, kind `pat` only, sent as `PRIVATE-TOKEN`, git username `oauth2`. Needs scopes `api` + `write_repository` and the Developer role on the project. Fingerprint prefix `glpat_` for `glpat-` tokens.
7. **GitLab CI = the MR's `head_pipeline`.** `success` → success; `failed`, `canceled` → failure (as GitHub folds `cancelled`); `created`, `waiting_for_resource`, `preparing`, `pending`, `running`, `scheduled` → pending; `manual`, `skipped`, or no pipeline → `null` (no CI seen). Failing checks = the pipeline's failed jobs with `allow_failure: false`: `name` → `name`, `detail` → `<stage>: <failure_reason>`. Jobs are fetched only when the pipeline failed.
8. **GitLab MR title at link time is `null`** (no CLI on the server; `deliver` already falls back to the title it opened with, `workflow-engine.ts:1420`).
9. **Generic git, "Branch pushed".** The `branch` link exists only with a template (spec). The Task's "Branch pushed" row comes from that link, or, with no template, from `items.worktree_branch` while the Task is `in_review` and one of its repos is generic. The receipt (the would-be PR description) is posted as a system comment on the Task.
10. **A repo's credential must be of the repo's provider.** The token travels as an `http.extraheader` to that host, so a GitHub token on a generic repo would leak it. Refused on add and on edit. The PR-state credential fallback (`external-links.ts:203-221`) picks only a repo of the PR's provider. `GH_TOKEN` / `GITHUB_TOKEN` are set only from a GitHub credential.
11. **GitLab Issues mirror the GitHub Issues bridge.** Separate tables (`gitlab_issue_sources`, `gitlab_issues`), same columns and rules (ADR 0039). An author is trusted when their project membership `access_level ≥ 20` (Reporter, the lowest role that can label an issue). Notes with `system: true` are never imported. The Trackers tab card is shared through a `tracker` prop.
12. **Out:** a host per credential; two GitLab hosts; GitLab installed under a relative URL root (`https://example.com/gitlab`); SSH remotes; PR APIs for Gitea/Forgejo/Azure (spec "Not doing"); GitLab MR approvals and draft MRs.

## Global Constraints

- Branch `feat/wave-6a-git-providers`, cut from `main`. One commit per task. ADR 0042. Migrations: next free numbers (`024`, `025` today; check `ls packages/api/src/db/migrations`).
- `packages/shared/` changes are exactly the list above.
- **GitHub behaviour does not change.** Existing tests pass unedited, except exactly these (spec-mandated behaviour changes): `routes/projects.test.ts` case h (Task 7), the `…/tree/main` line in `shared/src/schemas/schemas.test.ts:1038` (Task 1), the expected objects in `runner/src/probe.test.ts:39-59` (Task 5), the helper-text line in `web/src/pages/project/AddRepoDialog.test.tsx:86` (Task 6), the exact key list in `api/src/routes/settings.test.ts:49-62` gains `gitlab_host` (Task 3). Fixture factories may gain the new required fields. Any other assertion edit: stop and report.
- Never write `github.com`, `gitlab.com`, `api.github.com` or `/api/v4` outside `services/github-host.ts` and `services/git-providers/`. Callers branch on `providerFor(...)` or `provider.pr === null`, never on a host string or `provider.id`, except `runnerFit`'s CLI lookup and the credential-match check, which read `provider.pr.cli` and `provider.id`.
- A token is only ever sent to its provider's API base (`githubApiBase()` / `gitlabApiBase()`), never to a host taken from a URL.
- ADR 0041: no new module-level state; GitLab Issues ticks use `tryWithAdvisoryLock('atlas:trackers:gitlab-issues', …)`.
- No new npm dependency. `glab` is a binary in `deploy/runner/Dockerfile` only, pinned (Task 5).
- No `any` or `!` without a WHY comment; named exports only; comments say why, not what.
- Every new `/api` route gets a rule in `services/authz-routes.ts`. No route returns a token.
- `.agents/` docs change in the same commit as the behaviour.
- Tests: the changed files' tests plus the one e2e named per task; full gates once at the end (Task 9). API unit tests: `DATABASE_URL=… TEST_DATABASE_URL=…/atlas_wave6a_test`. e2e one spec at a time, never in parallel with another agent's e2e (global-setup drops `atlas_e2e`). The e2e stack uses 6000/6001 and the fakes 6091–6094; the fake GitLab API is **6093**. Never touch 4100/4101 (the user's dev servers) and never kill by port or process name.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with the `Co-Authored-By` trailer your harness specifies.

## Review Focus

1. **A token reaches only its own host.** A project with a GitHub repo and a GitLab repo: a GitLab MR's state is read with the GitLab credential, never the first repo's GitHub one, and the reverse (Task 3 test g); a GitHub credential on a GitLab or generic repo is refused (Task 4 test c, Task 7 case h); a GitLab credential never becomes `GH_TOKEN` (Task 4 test e).
2. **Legacy and test repos stay GitHub.** `git_url ''`, a local path and `git@github.com:o/r.git` resolve to GitHub before and after generic exists (Task 2 test a, Task 7 test a).
3. **Bad host config stops the boot,** including `ATLAS_GITLAB_HOST` equal to `ATLAS_GITHUB_HOST` (Task 3 test a).
4. **GitLab URL shapes:** nested groups (`acme/platform/api`), `.git`, a trailing `/`, and MR URLs with a tail (`/-/merge_requests/5/diffs`, `?tab=pipelines`) parse; `/-/` inside a repo URL is refused (Task 3 tests b, c).
5. **A second delivery on the same branch updates the open MR** (continued run; multi-repo sibling pass) instead of failing: REST 409 path (Task 3 test e) and `glab` "already exists" path (Task 5 test c).

---

### Task 1: Shared contract, migration 024, GitHub repo-URL shape on the server

**Files:**
- Create: `packages/api/src/db/migrations/024_git_providers.ts`
- Modify: `packages/shared/src/types/index.ts`, `packages/shared/src/schemas/index.ts` (Task 1 items above), `packages/api/src/db/types.ts:322` (`host`), `:356-371` (`branch_url_template: string | null`), `:655` (`link_kind` + `'branch'`), `packages/api/src/services/project-repos.ts:59-73` (`fromRow`: `branch_url_template`, `provider: 'github'` until Task 2), `packages/api/src/services/github-host.ts:48-58` (`assertGithubUrl`), `packages/web/src/test-utils/factories.ts` (`makeProjectRepo` gains the two fields), `packages/web/src/api/api.ts:890,904` (`host?: CredentialHost`)
- Test: `packages/shared/src/schemas/schemas.test.ts`, `packages/api/src/db/migrations.test.ts`, `packages/api/src/services/github-host.test.ts`
- Docs: `.agents/data-model.md` (credentials `host` values; `project_repos.branch_url_template`; `IProjectRepo.provider` derived; link kinds), `.agents/api-surface.md` (migrations index row 024)

**Interfaces:**
- Produces the shared types/schemas above, and migration 024:
  - `credentials_host_check` → `CHECK (host = ANY (ARRAY['github','gitlab','generic']))`; new `credentials_app_host_check CHECK (kind <> 'github_app' OR host = 'github')`.
  - `ALTER TABLE project_repos ADD COLUMN branch_url_template text`.
  - `item_external_links_link_kind_check` re-created with `'branch'` added (as `019_github_issues.ts:47-50`).
  - `down`: `DELETE FROM item_external_links WHERE link_kind = 'branch'`; restore the link-kind CHECK; drop the column; `DELETE FROM credentials WHERE host <> 'github'` (repos and sessions referencing them are `ON DELETE SET NULL`), drop `credentials_app_host_check`, restore `host = 'github'`.
  - `assertGithubUrl(url)` additionally throws `ApiError('validation_error', 'Use an https:// repository URL: https://<host>/<owner>/<repo>', 400)` (host = `githubHost()`) when `githubRepoSlug(url)` is null, so `https://github.com/acme/web/tree/main` stays refused after the schema loosens.

- [ ] **Step 1: Write the failing tests.**

```ts
// schemas.test.ts
it('a GitLab credential defaults its git username to oauth2', () => {
    const out = CreateCredentialSchema.parse({ label: 'gl', host: 'gitlab', token: 'glpat-aaaaaaaa' });
    expect(out).toMatchObject({ host: 'gitlab', kind: 'pat', username: 'oauth2' });
});
it('a generic credential keeps the username it was given, else x-access-token', () => {
    expect(CreateCredentialSchema.parse({ label: 'g', host: 'generic', username: 'ci-bot', token: 'pw123456' })).toMatchObject({ username: 'ci-bot' });
    expect(CreateCredentialSchema.parse({ label: 'g', host: 'generic', token: 'pw123456' })).toMatchObject({ username: 'x-access-token' });
});
it('a GitHub App is GitHub only', () => {
    expect(CreateCredentialSchema.safeParse({ label: 'a', host: 'gitlab', kind: 'github_app', bot_info_path: '/x', app_installation_owner: 'o' }).success).toBe(false);
});
it('repo_url takes nested paths but still refuses http, userinfo and a single segment', () => {
    const ok = (repo_url: string) => CreateProjectRepoSchema.safeParse({ mode: 'clone', name: 'web', repo_url, credential_id: 'c1' }).success;
    expect(ok('https://gitlab.com/acme/platform/api.git')).toBe(true);
    expect(ok('https://dev.azure.com/acme/proj/_git/api')).toBe(true);
    for (const bad of ['http://gitlab.com/acme/api', 'https://u:p@gitlab.com/acme/api', 'https://gitlab.com/acme']) expect(ok(bad)).toBe(false);
});
it('branch_url_template is https, carries {branch}, ≤500 chars, or null', () => {
    const ok = (t: unknown) => UpdateProjectRepoSchema.safeParse({ branch_url_template: t }).success;
    expect(ok('https://git.example.com/{owner}/{repo}/src/branch/{branch}')).toBe(true);
    expect(ok(null)).toBe(true);
    for (const bad of ['http://h/{branch}', 'https://h/src/main', 'https://u:p@h/{branch}', `https://h/${'x'.repeat(500)}{branch}`]) expect(ok(bad)).toBe(false);
});
// github-host.test.ts
it('g) assertGithubUrl refuses a path that is not exactly owner/repo', () => {
    expect(() => assertGithubUrl('https://github.com/acme/web/tree/main')).toThrow('Use an https:// repository URL: https://github.com/<owner>/<repo>');
});
// migrations.test.ts (same throwaway-DB pattern as the 019 case at :543)
it('024 allows gitlab and generic PATs, refuses a gitlab App, adds branch links and the template column; down restores GitHub-only', ...);
```

Delete the `…/tree/main` `false` line from `schemas.test.ts:1038` (the server now owns that rule; test g above).

- [ ] **Step 2:** Run `pnpm -F @atlas/shared exec vitest run src/schemas/schemas.test.ts` and `pnpm -F @atlas/api exec vitest run src/db/migrations.test.ts src/services/github-host.test.ts`. Expected: the new cases FAIL.
- [ ] **Step 3:** Implement the shared items, the migration, the Kysely types, `fromRow`, `assertGithubUrl`, the web factory and `api.ts` types.
- [ ] **Step 4:** Run the same commands plus `pnpm -r typecheck`. Expected: PASS. `routes/projects.test.ts` and `routes/credentials.test.ts` pass unedited.
- [ ] **Step 5:** Update docs. Commit: `feat(shared): git provider ids, credential hosts, branch link kind (migration 024)`.

---

### Task 2: The `GitProvider` interface and the GitHub record (no behaviour change)

**Files:**
- Create: `packages/api/src/services/git-providers/index.ts`, `git-providers/github.ts`, `git-providers/host-env.ts`, `git-providers/git-providers.test.ts`
- Modify: `packages/api/src/services/github-host.ts:7-46` (host and test-override logic move to `host-env.ts`; the exported functions and their messages stay), `packages/api/src/services/external-links.ts:206-249` (`repoCredentials` / `tokenFor`), `:275-287` (read through the provider), `packages/api/src/routes/comments.ts:266-276`, `packages/api/src/routes/projects.ts:337`, `packages/api/src/routes/cli-sessions.ts:1216-1257`, `packages/api/src/services/cli-sessions-remote.ts:357-381`, `packages/api/src/services/workflow-engine.ts:1255-1329` (`deliveryOps`), `:1405-1432` (PR link), `packages/api/src/services/ci-follow-through.ts:22-27` (`checkLines`), `packages/api/src/services/project-repos.ts` (`fromRow.provider = providerFor(git_url).id`), `AGENTS.md` (Atlas Domain Rules: new "Git hosts" bullet)
- Docs: `.agents/api-surface.md` (services index: `git-providers/` row; `github-host.ts` row says it is read through `git-providers/github.ts`), `.agents/architecture.md:288` (`openPr` is the provider's)

**Interfaces:**
- Produces (`git-providers/index.ts`):

```ts
import type { GitProviderId, ExternalPrState } from '@atlas/shared';
import type { CiResult } from '../ci-routing.js';
import type { openPullRequest, OpenPullRequestResult } from '../worktree-orchestrator.js';

export interface PrRead { state: ExternalPrState; headSha: string | null; ci: CiResult | null }
/** `slug` is lower-cased (a map key); `path` keeps the host's case (an API path). */
export interface PrRef { slug: string; path: string; number: string }
export type OpenPrInput = Parameters<typeof openPullRequest>[0] & { gitUrl: string };

export interface PullRequests {
    /** 'pull request' | 'merge request' */
    noun: string;
    /** For a 400: `https://<host>/<owner>/<repo>/pull/<number>`. */
    urlShape(): string;
    parseUrl(url: string): PrRef | null;
    /** Best-effort title at link time; null on any failure. */
    title(url: string): Promise<string | null>;
    /** With a server credential's token. Null on any failure. */
    read(url: string, token: string): Promise<PrRead | null>;
    /** Through a runner's own CLI login. Null on any failure. */
    readViaRunner(runnerId: string, url: string): Promise<PrRead | null>;
    /** On the server: local mode, or runner mode when `serverOpensWithCredential` and the repo has a credential. */
    open(input: OpenPrInput): Promise<OpenPullRequestResult>;
    /** Spread into `git.op openPr` / `local.rpc gh.prView`: `{}` for GitHub, `{ provider: 'gitlab' }`. */
    runnerWire: { provider?: 'gitlab' };
    /** The CLI a runner must be logged into to open this host's PRs itself. */
    cli: 'gh' | 'glab';
    serverOpensWithCredential: boolean;
}

export interface GitProvider {
    id: GitProviderId;
    label: string;                                   // GIT_PROVIDER_LABELS[id]
    /** True for a host this provider owns. Generic owns none. */
    claims(host: string): boolean;
    /** 400 validation_error unless this provider accepts `url` as a repo URL. */
    assertRepoUrl(url: string): void;
    /** Lower-cased repo path for an https or `git@host:` URL on this provider's host; null otherwise. */
    repoSlug(gitUrl: string | null): string | null;
    /** Null: the host has no pull-request support in Atlas. */
    pr: PullRequests | null;
}

/** Lower-cased `host[:port]` of an https/http/ssh/`git@host:` URL; null when there is none. Default ports dropped. */
export function urlHost(url: string | null): string | null;
export function providerFor(gitUrl: string | null): GitProvider;
/** The provider whose `pr.parseUrl` accepts `url`, with the parsed ref. */
export function prProviderFor(url: string): { provider: GitProvider & { pr: PullRequests }; ref: PrRef } | null;
/** Every provider's URL shape, for the comments route's 400. */
export function prUrlShapes(): string;
```

- Produces (`host-env.ts`), moved from `github-host.ts:7-39` with the env name as a parameter so `github-host.test.ts` passes unedited:

```ts
/** `process.env[name]` trimmed + lower-cased, `fallback` when blank; throws `<name> must be a bare hostname, for example <example>`. */
export function envHost(name: string, fallback: string, example: string): string;
/** The loopback-only, test-run-only API override in `name`; null when unset; throws `<name> is a test-only override: …` otherwise. */
export function testApiBase(name: string): string | null;
```

- `github.ts` exports `github: GitProvider`: `claims(h) = h === githubHost()`; `assertRepoUrl = assertGithubUrl`; `repoSlug = githubRepoSlug`; `pr.urlShape() = 'https://<githubHost()>/<owner>/<repo>/pull/<number>'`; `pr.parseUrl` wraps `parseGithubPrUrl` (slug lower-cased owner/repo, path as written); `title`, `read` (= `fetchGithubPr` then `fetchGithubCi` when open, exactly `external-links.ts:279-282`) and `readViaRunner` call the `external-links` exports through `await import('../external-links.js')` (Decision 5); `open({ gitUrl: _, ...opts }) = openPullRequest(opts)` (the same object `cli-sessions.test.ts` asserts); `runnerWire: {}`; `cli: 'gh'`; `serverOpensWithCredential: false`.
- `providerFor` in this task: a host GitHub claims → `github`; anything else → `github` (no other record yet; Task 3 adds GitLab, Task 7 changes the fallback for a parseable unclaimed host to `generic`).

Call-site rewiring (each keeps its GitHub output byte-identical):
- `comments.ts:266-276`: `const hit = prProviderFor(parsed.url)`; null → 400 `pull_request URL must be a GitHub PR (https://<host>/<owner>/<repo>/pull/<number>)` while GitHub is the only provider (Task 3 switches it to `prUrlShapes()`); `externalRef = hit.ref.number`; title via `hit.provider.pr.title`.
- `projects.ts:337`: `providerFor(body.repo_url).assertRepoUrl(body.repo_url)`.
- `cli-sessions.ts:1217` and `cli-sessions-remote.ts:359-376`: open through `providerFor(stopRepo.git_url).pr` (`null` → skip, Task 7); link `externalRef` from `prProviderFor(url)?.ref.number`; remote payload spreads `pr.runnerWire`.
- `workflow-engine.ts` `deliveryOps` (`pr` is never null here: Task 7 skips the call for push-only repos; until then `providerFor` returns no such record — throw `Error('no pull-request support')` to satisfy the type): local `openPr` → `providerFor(repo.git_url).pr.open({ …same fields…, gitUrl: repo.git_url })`; runner `openPr` → `pr.serverOpensWithCredential && repo.credential_id ? pr.open(…) : runnerGitOp(run, repo.id, { op: 'openPr', base, title, body, ...pr.runnerWire })`. PR link at 1414-1420 through `prProviderFor`.
- `external-links.ts`: `repoCredentials` keys `byRepo` by `` `${provider.id}:${slug}` `` and keeps a `fallback` per provider id = the credential of the first repo (position, created_at order) **of that provider** (Decision 10; for an all-GitHub project this is `repos[0]`, as today). `tokenFor(url)` uses `prProviderFor(url)`. The per-link read is `token ? provider.pr.read(url, token) : provider.pr.readViaRunner(runnerId, url)`. Links whose URL no provider parses are skipped (as `fetchGithubPr` returning null does today).
- `ci-follow-through.ts:25`: `` `- (${prProviderFor(pr.url)?.provider.label ?? 'The git host'} did not name the failing check)` `` — GitHub URLs still print `GitHub`.
- `AGENTS.md`, Atlas Domain Rules, new bullet: "Git hosts: GitHub, GitLab and generic git are `GitProvider` records in `packages/api/src/services/git-providers/`, chosen by `providerFor(git_url)` / `prProviderFor(url)`. Branch on the record (`provider.pr === null` for push-only), never on a host string. A new host is a new record (ADR 0042)."

- [ ] **Step 1: Write the failing tests** in `git-providers.test.ts`:

```ts
it('a) a URL GitHub claims, and a URL with no host, are GitHub', () => {
    for (const u of ['https://github.com/acme/web.git', 'git@github.com:acme/web.git', '', '/srv/clones/web', 'file:///srv/web.git'])
        expect(providerFor(u).id).toBe('github');
});
it('b) urlHost lower-cases, drops default ports and reads scp-style remotes', () => {
    expect(urlHost('https://GHE.Example.com:443/a/b')).toBe('ghe.example.com');
    expect(urlHost('git@gitlab.example.com:a/b.git')).toBe('gitlab.example.com');
    expect(urlHost('ssh://git@h.example:2222/a/b')).toBe('h.example:2222');
    expect(urlHost('')).toBeNull();
});
it('c) prProviderFor parses a GitHub PR on the configured host only', () => {
    expect(prProviderFor('https://github.com/Acme/Web/pull/7')).toMatchObject({ provider: { id: 'github' }, ref: { slug: 'acme/web', path: 'Acme/Web', number: '7' } });
    vi.stubEnv('ATLAS_GITHUB_HOST', 'ghe.example.com');
    expect(prProviderFor('https://github.com/acme/web/pull/7')).toBeNull();
});
it('d) github.pr.open passes openPullRequest exactly its own fields', ...);   // vi.mock('../worktree-orchestrator.js'); no gitUrl key
it('e) testApiBase keeps the GitHub message for ATLAS_GITHUB_API_BASE', () => {
    vi.stubEnv('ATLAS_GITHUB_API_BASE', 'http://evil.example');
    expect(() => testApiBase('ATLAS_GITHUB_API_BASE')).toThrow('ATLAS_GITHUB_API_BASE is a test-only override');
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/git-providers/git-providers.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `host-env.ts`, `index.ts`, `github.ts`, then rewire the call sites listed. No GitHub string changes.
- [ ] **Step 4:** Run, with no test file edited: `pnpm -F @atlas/api exec vitest run src/services/git-providers src/services/github-host.test.ts src/services/external-links.test.ts src/services/ci-follow-through.test.ts src/routes/comments.test.ts src/routes/projects.test.ts src/routes/cli-sessions.test.ts src/services/cli-sessions-remote.test.ts src/services/workflow-engine.integration.test.ts src/services/workflow-engine-runner.test.ts src/services/workflow-run-events.integration.test.ts src/services/github-issues-sync.test.ts`. Expected: PASS. A failing GitHub assertion means the refactor changed behaviour: fix the refactor.
- [ ] **Step 5:** `pnpm -r typecheck && pnpm lint:knip`. Expected: clean (`github-host.ts` keeps exporting what `github-issues-*.ts` and `github-app-tokens.ts` import).
- [ ] **Step 6:** Update docs and `AGENTS.md`. Commit: `refactor(api): git hosts behind a GitProvider record; GitHub is the first`.

---

### Task 3: The GitLab record (server side, REST v4)

**Files:**
- Create: `packages/api/src/services/git-providers/gitlab.ts`, `git-providers/gitlab.test.ts`
- Modify: `git-providers/index.ts` (register `gitlab` before the fallback; `prUrlShapes()` lists both), `packages/api/src/routes/comments.ts` (the 400 uses `prUrlShapes()`), `packages/api/src/main.ts:80-82` (boot step), `packages/api/src/services/org-settings.ts:25` (`gitlab_host`), `packages/shared/src/types/index.ts` (`IOrgSettings.gitlab_host`), `packages/web/src/test-utils/factories.ts:207` (`gitlab_host: 'gitlab.com'`), `.env.example:73`, `.env.prod.example:58`, `deploy/.env.example:34`, `deploy/docker-compose.yml:51`, `deploy/docker-compose.ha.yml:36` (`ATLAS_GITLAB_HOST: ${ATLAS_GITLAB_HOST:-gitlab.com}` beside the GitHub line)
- Docs: `.agents/api-surface.md` (services `git-providers/gitlab.ts`; `GET /api/settings` row `gitlab_host`; `POST …/external-links` 400 text; `…/external-links/refresh` row: per provider), `.agents/data-model.md` (`IOrgSettings.gitlab_host`), `.agents/architecture.md:22` (env list)

**Interfaces:**
- Consumes: `envHost`, `testApiBase` (Task 2), `credentialsService.getToken`, `callRunner`, `CiResult`.
- Produces (`gitlab.ts`):

```ts
export function gitlabHost(): string;      // envHost('ATLAS_GITLAB_HOST', 'gitlab.com', 'gitlab.example.com')
export function gitlabApiBase(): string;   // testApiBase('ATLAS_GITLAB_API_BASE') ?? `https://${gitlabHost()}/api/v4`
/** Boot: gitlabHost() parses, and differs from githubHost(). */
export function assertGitHostsConfig(): void;   // throws 'ATLAS_GITLAB_HOST and ATLAS_GITHUB_HOST name the same host (<host>)'
export interface GlMr { state?: unknown; sha?: unknown; web_url?: unknown; head_pipeline?: { id?: unknown; status?: unknown } | null }
export interface GlJob { name?: unknown; stage?: unknown; failure_reason?: unknown; allow_failure?: unknown }
/** Decision 7. Pure: the REST and the runner path both end here. */
export function gitlabPrRead(mr: GlMr, failedJobs: GlJob[] | null): PrRead;
export const gitlab: GitProvider;
```

Rules:
- `claims(h) = h === gitlabHost()`. `repoSlug(url)`: `^(?:https://<host>/|git@<host>:)(.+?)(?:\.git)?/?$` with ≥2 segments and no `/-/` segment → lower-cased path. `assertRepoUrl`: https, host = `gitlabHost()`, `repoSlug` non-null, else 400 `Use an https:// repository URL: https://<host>/<group>/<project>`.
- `pr.parseUrl`: `^https?://([^/@?#\s]+)/(.+?)/-/merge_requests/(\d+)(?:[/?#].*)?$`, group 1 must equal `gitlabHost()`. `urlShape() = 'https://<host>/<group>/<project>/-/merge_requests/<number>'`. `noun: 'merge request'`, `cli: 'glab'`, `serverOpensWithCredential: true`, `runnerWire: { provider: 'gitlab' }`, `title` → `null` (Decision 8).
- REST helper `glGet(path, token)` / `glSend(method, path, token, body)`: `fetch(gitlabApiBase() + path)`, headers `PRIVATE-TOKEN`, `Accept: application/json`, `User-Agent: atlas/git-providers`, 10 s timeout; `glGet` returns null on any failure (drain the body, as `external-links.ts:68-83`). Project id = `encodeURIComponent(ref.path)`.
- `pr.read(url, token)`: `GET /projects/:id/merge_requests/:iid`; when `head_pipeline.status === 'failed'`, `GET /projects/:id/pipelines/:pid/jobs?scope[]=failed&per_page=100`; a failed jobs read → `ci: null`. `gitlabPrRead`: `merged` → `merged`, `closed` → `closed`, `opened`/`locked` → `open`; `headSha = sha`; `ci` only while open.
- `pr.readViaRunner(runnerId, url)`: `callRunner(runnerId, 'local.rpc', { op: 'gh.prView', provider: 'gitlab', url, fields: [] }, { timeoutMs: 60_000 })` → `JSON.parse(json)` as `{ mr: GlMr; failed_jobs: GlJob[] | null }` → `gitlabPrRead`. Null on any failure. (The runner half lands in Task 5.)
- `pr.open(input)`: no credential → `{ opened: false, url: null, alreadyExists: false, error: 'project credential_id is not configured — set it in Project Settings and re-run' }` (the GitHub text, `worktree-orchestrator.ts:1073-1075`); token mint failure → that function's `credential … not found or token unreadable` text. `POST /projects/:id/merge_requests { source_branch, target_branch, title, description }` (project id from `repoSlug`'s case-preserving path of `input.gitUrl`): 201 → `{ opened: true, url: web_url }`. 409 → `GET /projects/:id/merge_requests?state=opened&source_branch=<branch>` → `PUT /projects/:id/merge_requests/:iid { title, description }` → `{ opened: false, url: web_url, alreadyExists: true }`. Other status → `{ opened: false, url: null, alreadyExists: false, error: 'GitLab refused the merge request (<status>): <message, ≤500 chars>' }`. The token never appears in an error.
- `main.ts`: `await bootStep('ATLAS_GITLAB_HOST check', async () => assertGitHostsConfig())` after the GitHub step.

- [ ] **Step 1: Write the failing tests** in `gitlab.test.ts` (`vi.stubEnv`, `vi.stubGlobal('fetch', …)`; credentials through the real test DB):

```ts
it('a) gitlabHost defaults to gitlab.com, takes a bare host, and refuses a URL or the GitHub host', () => {
    expect(gitlabHost()).toBe('gitlab.com');
    vi.stubEnv('ATLAS_GITLAB_HOST', ' GitLab.Example.com ');
    expect(gitlabHost()).toBe('gitlab.example.com');
    vi.stubEnv('ATLAS_GITLAB_HOST', 'https://gitlab.example.com');
    expect(() => gitlabHost()).toThrow('ATLAS_GITLAB_HOST must be a bare hostname, for example gitlab.example.com');
    vi.stubEnv('ATLAS_GITLAB_HOST', 'github.com');
    expect(() => assertGitHostsConfig()).toThrow('ATLAS_GITLAB_HOST and ATLAS_GITHUB_HOST name the same host (github.com)');
});
it('b) repo URLs: nested groups and .git pass, /-/ and another host do not', () => {
    expect(providerFor('https://gitlab.com/Acme/Platform/API.git').id).toBe('gitlab');
    expect(gitlab.repoSlug('https://gitlab.com/Acme/Platform/API.git')).toBe('acme/platform/api');
    expect(() => gitlab.assertRepoUrl('https://gitlab.com/acme/api/-/tree/main')).toThrow('Use an https:// repository URL: https://gitlab.com/<group>/<project>');
});
it('c) MR URLs parse with a tail and only on the configured host', () => {
    expect(prProviderFor('https://gitlab.com/acme/platform/api/-/merge_requests/5/diffs?tab=pipelines')?.ref).toEqual({ slug: 'acme/platform/api', path: 'acme/platform/api', number: '5' });
    expect(prProviderFor('https://gitlab.example.com/acme/api/-/merge_requests/5')).toBeNull();
});
it('d) open POSTs the MR with PRIVATE-TOKEN to the API base and returns web_url', async () => {
    // fetch → 201 { web_url: 'https://gitlab.com/acme/api/-/merge_requests/3' }
    expect(call.url).toBe('https://gitlab.com/api/v4/projects/acme%2Fapi/merge_requests');
    expect(call.headers['PRIVATE-TOKEN']).toBe('glpat-test');
    expect(JSON.parse(call.body)).toEqual({ source_branch: 'atlas/wf/T-1', target_branch: 'main', title: '[T-1] x', description: 'body' });
});
it('e) open on 409 finds the open MR, PUTs title and description, and returns alreadyExists', ...);
it('f) gitlabPrRead maps every pipeline status and lists failed jobs that may not fail', () => {
    expect(gitlabPrRead({ state: 'opened', sha: 's', head_pipeline: { status: 'failed' } }, [
        { name: 'test', stage: 'test', failure_reason: 'script_failure', allow_failure: false },
        { name: 'lint', stage: 'test', failure_reason: 'script_failure', allow_failure: true },
    ])).toEqual({ state: 'open', headSha: 's', ci: { state: 'failure', failing: [{ name: 'test', detail: 'test: script_failure' }] } });
    for (const [s, ci] of [['success', 'success'], ['canceled', 'failure'], ['running', 'pending'], ['manual', null], ['skipped', null]] as const)
        expect(gitlabPrRead({ state: 'opened', sha: 's', head_pipeline: { status: s } }, []).ci?.state ?? null).toBe(ci);
    expect(gitlabPrRead({ state: 'merged', sha: 's', head_pipeline: { status: 'failed' } }, null)).toEqual({ state: 'merged', headSha: 's', ci: null });
});
// external-links.test.ts (new describe; existing cases untouched)
it('g) a project with a GitHub and a GitLab repo reads each PR with its own provider\'s credential', async () => {
    // repos: [github repo with cred-gh (position 0), gitlab repo with cred-gl]; links: one github PR, one gitlab MR on a third, unknown gitlab project
    expect(githubCall.headers.Authorization).toBe('Bearer ghp_…');
    expect(gitlabCalls.every((c) => c.headers['PRIVATE-TOKEN'] === 'glpat-…')).toBe(true);
    expect(gitlabCalls.some((c) => c.headers.Authorization)).toBe(false);
});
it('h) a merged MR closes the Task in review, as a merged PR does', ...);
// comments.test.ts
it('i) POST external-links accepts a GitLab MR URL with external_ref = iid; another URL gets both shapes in the 400', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/git-providers src/services/external-links.test.ts src/routes/comments.test.ts`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement `gitlab.ts`, register it, the boot step, `gitlab_host`, env examples and compose lines.
- [ ] **Step 4:** Run Step 2's command plus `src/routes/settings.test.ts` (sanctioned: its exact key list at :49-62 gains `'gitlab_host'`; add `expect(body.gitlab_host).toBe('gitlab.com')` beside :69). Expected: PASS.
- [ ] **Step 5:** Update docs. Commit: `feat(api): GitLab merge requests and pipelines over REST v4 (ATLAS_GITLAB_HOST)`.

---

### Task 4: Credentials per provider

**Files:**
- Modify: `packages/api/src/services/credentials.ts:27-58` (`CredentialCreateInput.host: CredentialHost`, `username` optional on `pat` with the schema's value), `packages/api/src/services/crypto.ts:81-88` (`glpat-` → `glpat_`), `packages/api/src/services/git-credentials.ts:40-58,197-208,229-241,305-311` (new `ghToken`), `packages/api/src/routes/projects.ts:337-385` (credential match on add) and the repo PATCH handler (credential match on edit), `packages/api/src/routes/cli-sessions.ts:564,789,922,1137` and `packages/api/src/services/agent-runner.ts:1374,1390` (`.token` → `.ghToken` where it becomes `GH_TOKEN`), `packages/web/src/pages/credentials/CredentialModal.tsx:172-200,495-515` (the Host select), `packages/web/src/pages/credentials/CredentialsTable.tsx:198-224`, `packages/web/src/pages/projects/RepoFormParts.tsx:150-163` (`GitHub · {label}` → the credential's provider label and host)
- Test: `packages/api/src/services/git-credentials.test.ts`, `packages/api/src/routes/projects.test.ts` (new cases), `packages/api/src/services/crypto.test.ts`, `packages/web/src/pages/credentials/CredentialModal.test.tsx`, `CredentialsTable.test.tsx`, `e2e/flows/credentials-crud.spec.ts` (one new test)
- Docs: `.agents/pages/20-credentials.md`, `.agents/api-surface.md` (credentials POST row; repos POST/PATCH 400), `.agents/pages/03-project-detail.md` (AddRepo / EditRepo credential lists show only the repo's provider)

**Interfaces:**
- Consumes: `providerFor` (Task 2), the Task 1 schemas.
- Produces:
  - `GitAuth.ghToken: string | null` and `MultiRepoGitAuth.ghToken: string | null` — the token when the credential's `host` is `'github'`, else null (`MultiRepoGitAuth`: the first GitHub repo's). `token` keeps its meaning; only `GH_TOKEN` callers switch.
  - `assertCredentialFits(credentialId: string, gitUrl: string): Promise<void>` in `routes/projects.ts` (or `project-repos.ts` if the PATCH handler lives there) → 400 `validation_error` `<label> is a <Provider> credential; <url host> is a <Provider> repo. Pick a <Provider> credential.` Called on POST repos (both modes) after `assertRepoUrl`, and on PATCH when `credential_id` changes.
- UI copy (CredentialModal, PAT branch): the existing disabled **Host** select (`:497-515`) is enabled in add mode with `GitHub`, `GitLab`, `Generic git` (disabled in edit mode and on the App branch). GitLab: token placeholder `glpat-…`, helper `A personal, project or group access token with the api and write_repository scopes.` Generic git: an extra required **Username** field (helper `Your account on the git host. Leave it as x-access-token for a token that ignores the username.`), token label `Token or password`. The PAT card caption (`:401`) becomes `GitHub · GitLab · any git host`. CredentialsTable shows `GIT_PROVIDER_LABELS[c.host]` with the GitHub icon only for GitHub.

- [ ] **Step 1: Write the failing tests.**

```ts
// git-credentials.test.ts
it('a) a GitLab PAT authenticates git as oauth2:<token> and has no ghToken', async () => {
    const auth = await buildGitAuth(glCred.id);
    expect(readFileSync(auth!.configPath, 'utf8')).toContain(Buffer.from('oauth2:glpat-aaaaaaaa').toString('base64'));
    expect(auth).toMatchObject({ token: 'glpat-aaaaaaaa', ghToken: null });
});
it('b) a GitHub PAT has ghToken = token', ...);
// projects.test.ts
it('c) POST repos refuses a GitHub credential on a GitLab URL, naming both providers', async () => {
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('gh-pat is a GitHub credential; gitlab.com is a GitLab repo. Pick a GitLab credential.');
});
it('d) PATCH repos refuses swapping in a credential of another provider', ...);
// agent-runner / cli-sessions: the existing GH_TOKEN tests keep passing; one new case
it('e) a run on a GitLab repo gets no GH_TOKEN', ...);   // agent-runner-spawn.test.ts, beside the existing GH_TOKEN case
// crypto.test.ts
it('f) a glpat- token fingerprints as glpat_••••…<last 4>', ...);
// CredentialModal.test.tsx
it('g) picking GitLab posts host gitlab with no username; picking Generic git requires a username', ...);
// CredentialsTable.test.tsx
it('h) a GitLab credential row reads GitLab', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/git-credentials.test.ts src/routes/projects.test.ts src/services/crypto.test.ts src/services/agent-runner-spawn.test.ts src/routes/cli-sessions.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/credentials`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement. `credentialsService.create` stores `input.host` (it already does, `credentials.ts:349,375`).
- [ ] **Step 4:** Run Step 2's commands. Expected: PASS, no existing assertion edited.
- [ ] **Step 5: e2e.** Add to `e2e/flows/credentials-crud.spec.ts`: "adds a GitLab access token and a generic credential; the table names each provider; neither can be revealed by a member". Run `pnpm exec playwright test e2e/flows/credentials-crud.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Update docs. Commit: `feat: credentials for GitLab and generic git hosts; a repo takes only its provider's credential`.

---

### Task 5: Runner side — `glab`, protocol 4, `runnerFit` per provider

**Files:**
- Modify: `packages/shared/src/runner-protocol/index.ts` (Task 5 items), `packages/runner/src/probe.ts:37-69`, `packages/runner/src/git.ts:167-183,218-219`, `packages/runner/src/local-rpc.ts:78-83`, `packages/api/src/services/runner-exec.ts:150-216`, `packages/api/src/services/workflow-queue.ts:31-34` (cache key + `task.repo_ids`), `packages/api/src/services/workflow-engine.ts:137-141` (`loadItem` selects `repo_ids`), `:326`, `:1915`, `:1957-1960` (pass repo ids), `packages/web/src/pages/Runners.tsx` (show `glab` with the other probed CLIs), `deploy/runner/Dockerfile`, `scripts/docker-drill.sh:424-445` (`glab --version` at the pinned version), `packages/runner/AGENTS.md`
- Create: `packages/api/tests/runner-e2e/fake-glab.cjs`
- Modify (tests and fixtures): `packages/runner/src/probe.test.ts:39-59` (sanctioned), `packages/runner/src/git.test.ts`, `packages/runner/src/local-rpc.test.ts`, `packages/api/src/services/runner-exec.test.ts`, `packages/api/tests/_fake-runner.ts` + other capability fixtures (`grep -rln logged_in packages e2e`), `packages/api/tests/runner-e2e/_harness.ts:52-110` (install `glab` beside `gh`), `packages/api/tests/runner-e2e/runner-process.e2e.ts` (one new case)
- Docs: `.agents/architecture.md:330,341` (`openPr (gh | glab)`, `gh.prView` per provider, protocol 4), `.agents/api-surface.md` (`runner-exec.ts` row: wait reasons), `.agents/pages/42-runners.md`

**Interfaces:**
- Consumes: `providerFor`, `pr.cli`, `pr.serverOpensWithCredential`, `pr.runnerWire` (Task 2/3), `gitlabPrRead`'s input shape `{ mr, failed_jobs }` (Task 3).
- Produces:
  - `RUNNER_WAIT.glab = 'GitLab CLI not logged in'` beside `gh` (`runner-exec.ts:153`).
  - `runnerFit(userId, workflow, projectId, repoIds: string[] | null = null)` and `pickRunner(…, repoIds = null)`. When `raises_pr && push_code`, the logins needed are `{ provider.pr.cli }` over `projectReposService.forTask({ project_id, repo_ids: repoIds ?? [] })`, skipping `pr === null` and skipping a repo whose `pr.serverOpensWithCredential && credential_id`. No project or no repos → `{ 'gh' }` (today). Missing login reason checked in the order `gh`, `glab`.
  - Runner `openPr(path, branch, base, title, body, provider?: 'gitlab')`: GitHub unchanged. GitLab: `glab mr create --source-branch <branch> --target-branch <base> --title <title> --description <body> --yes` (cwd = checkout, env `gitEnv()` + `NO_PROMPT=true`); URL = the last `https?://…/-/merge_requests/<n>` in stdout. On `/already exists/i`: `glab mr update <branch> --title <title> --description <body>` then `glab mr view <branch> --output json` → `web_url`. Check the flags against the pinned `glab --help` before writing; `fake-glab.cjs` accepts exactly these argv.
  - Runner `gh.prView` with `provider: 'gitlab'`: refuse anything but `^https://([^/@?#\s]+)/(.+?)/-/merge_requests/(\d+)` (`Not a merge request URL`); `glab api --hostname <host> projects/<encodeURIComponent(path)>/merge_requests/<iid>`; when `head_pipeline.status === 'failed'`, `glab api --hostname <host> "projects/<enc>/pipelines/<id>/jobs?scope[]=failed&per_page=100"`; return `{ json: JSON.stringify({ mr, failed_jobs }) }` (`failed_jobs: null` when not fetched or it failed). No shell, argv only.
  - `probeCapabilities`: `version('glab')`; when found, `glab auth status` exit 0 → `logged_in.glab = true`, else false; not found → `glab: false`, `logged_in.glab: null`; `versions.glab` when found.
  - `deploy/runner/Dockerfile`: `ARG GLAB_VERSION=<the latest stable glab release on the day you implement, exact x.y.z>`; download `glab_${GLAB_VERSION}_linux_$(dpkg --print-architecture).deb` from the GitLab CLI release page, verify it against that release's `checksums.txt` with `sha256sum -c`, `apt-get install ./glab_….deb`. Update the header comment ("git, gh, glab and the AI CLIs are baked in"). Drill: `glab --version` contains `$GLAB_VERSION` (read with `sed` like `AI_CLI_PACKAGES`).

- [ ] **Step 1: Write the failing tests.**

```ts
// runner/src/git.test.ts (child_process mocked as the file already does)
it('a) openPr with provider gitlab runs glab mr create with source and target branch', async () => {
    expect(execCalls[0]).toEqual(['glab', ['mr', 'create', '--source-branch', 'atlas/wf/T-1', '--target-branch', 'main', '--title', 'T', '--description', 'B', '--yes']]);
    expect(result).toEqual({ url: 'https://gitlab.com/acme/api/-/merge_requests/3' });
});
it('b) openPr without provider still runs gh (the existing payload, unchanged)', ...);
it('c) an existing MR is updated, then its URL read', ...);
// runner/src/local-rpc.test.ts
it('d) gh.prView for gitlab reads the MR and, on a failed pipeline, its failed jobs through glab api', async () => {
    expect(calls.map((c) => c[1])).toEqual([
        ['api', '--hostname', 'gitlab.com', 'projects/acme%2Fplatform%2Fapi/merge_requests/5'],
        ['api', '--hostname', 'gitlab.com', 'projects/acme%2Fplatform%2Fapi/pipelines/77/jobs?scope[]=failed&per_page=100'],
    ]);
});
it('e) gh.prView for gitlab refuses a non-MR URL', ...);   // '--hostname=evil' → 'Not a merge request URL'
// runner/src/probe.test.ts — add `glab` to the mocked binaries
it('f) reports glab and its login separately from gh', ...);
// api runner-exec.test.ts
it('g) a GitLab repo with no credential needs a logged-in glab; with a credential it needs none', async () => {
    expect(await runnerFit(user, wf, project, ['repo-gl'])).toEqual({ reason: 'GitLab CLI not logged in' });
    // set credential_id on repo-gl
    expect(await runnerFit(user, wf, project, ['repo-gl'])).toEqual({ runner_id: runner });
});
it('h) a GitHub repo still needs gh, and so does a project with no repos', ...);
```

`runner-process.e2e.ts`, new case after the GitHub merge case: "closes a Task whose MR merged on a GitLab repo with no server credential: the owner's runner opens and reads it with glab". Set the test project's repo `git_url` to `https://gitlab.com/atlas-e2e-fake/repo.git` (restore `''` in `finally`), run a `raises_pr` Task: the link is `https://gitlab.com/atlas-e2e-fake/repo/-/merge_requests/7`, the Task is `in_review`, the fake's saved `--description` carries `## Run receipt`; `~/fake-glab.json` `{ "state": "merged" }` + one `syncReviewedTaskPrs()` → `done`. `fake-glab.cjs` mirrors `fake-gh.cjs` (same Windows preload trick): `--version`, `auth status`, `mr create|update` (saves `--description` to `~/fake-glab-mr-body.md`, prints the URL), `mr view <branch> --output json`, `api --hostname gitlab.com projects/…/merge_requests/7` (state from `~/fake-glab.json`, default `opened`, `sha`, `head_pipeline: null`).

- [ ] **Step 2:** Run `pnpm -F @atlas/runner exec vitest run src/git.test.ts src/local-rpc.test.ts src/probe.test.ts` and `pnpm -F @atlas/api exec vitest run src/services/runner-exec.test.ts src/routes/workflow-queue.test.ts`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement the protocol change and bump, the runner, `runnerFit`, its callers, the Runners page line, the Dockerfile, the drill check.
- [ ] **Step 4:** Run Step 2's commands, then `pnpm -r typecheck`. Expected: PASS. In `probe.test.ts` only the expected capability objects gained `glab` / `logged_in.glab`.
- [ ] **Step 5: e2e.** `pnpm -F @atlas/api test:runner-e2e`. Expected: every case passes, the new one included. `scripts/docker-drill.sh runner` (needs Docker): `glab --version` passes.
- [ ] **Step 6:** Update docs. Commit: `feat(runner): glab for GitLab merge requests; runnerFit asks for the Task's host CLI (protocol 4)`.

---

### Task 6: Web — repos and PR links on any provider; the GitLab golden path in a browser

**Files:**
- Modify: `packages/web/src/utils/githubUrls.ts` (add `gitlabMrUrlRe(host)`, `repoUrlRe` (https, no userinfo, ≥2 segments) and `gitProviderOf(url, settings): GitProviderId` — the server's Decision 1 rule on `github_host` / `gitlab_host`; existing exports unchanged), `packages/web/src/pages/project/AddRepoDialog.tsx:55-87` (URL check, provider caption, credential list filtered to `c.host === provider`), `packages/web/src/pages/project/AddRepoDialog.test.tsx:86` (sanctioned helper-text line), `packages/web/src/components/AddPrLinkDialog.tsx:28-41,73,97`, `packages/web/src/components/RelatedItemsCard.tsx:107-113,661`, `packages/web/src/pages/FleetPerformance.tsx:67`, `packages/mcp/src/tools/items.ts:166,210`, `e2e/global-setup.ts:46,305-309` (`ATLAS_GITLAB_API_BASE: http://127.0.0.1:6093`), `e2e/helpers/api.ts:9` (`FAKE_GITLAB_API_PORT = 6093`)
- Create: `e2e/flows/gitlab-delivery.spec.ts`
- Test: `packages/web/src/utils/githubUrls.test.ts`, `AddRepoDialog.test.tsx`, `AddPrLinkDialog.test.tsx`, `RelatedItemsCard.test.tsx`, the MCP tool-description test if one pins the text (`grep -rn "pull request on your GitHub host" packages/mcp`)
- Docs: `.agents/pages/03-project-detail.md` (Add repo dialog), `.agents/pages/07-task-detail.md` (Add PR link; unlink copy), `.agents/mcp.md` (`add_external_link`), `.agents/testing.md:185-192` (the fake GitLab API on 6093, `ATLAS_GITLAB_API_BASE`)

**Interfaces:**
- Consumes: `IOrgSettings.gitlab_host`, `ICredential.host`, `GIT_PROVIDER_LABELS`.
- Copy:
  - AddRepoDialog helper: `HTTPS. <github_host> and <gitlab_host> get pull requests; any other host is push only.` Under a valid URL, a caption: `GitHub`, `GitLab`, or `Generic git: push only (no pull requests)`. No credential of that provider: `Add a <Provider> credential in Admin → Service credentials first.` and submit disabled.
  - AddPrLinkDialog: title `Add PR link` unchanged; body `Attach a GitHub pull request or a GitLab merge request to this item.`; error `Enter a pull request URL — https://<github_host>/<owner>/<repo>/pull/<number> or https://<gitlab_host>/<group>/<project>/-/merge_requests/<number>`; input `aria-label` `Pull request URL`.
  - RelatedItemsCard unlink dialog: `…nothing is closed, merged or deleted on the git host…`. FleetPerformance caption: `Merged as last checked on the git host.…`.
  - MCP `add_external_link`: `url (a pull request on your GitHub host, https://<host>/<owner>/<repo>/pull/<number>, or a merge request on your GitLab host, https://<host>/<group>/<project>/-/merge_requests/<number>)`; `external_links — off-platform refs (e.g. PR and MR URLs)`.

- [ ] **Step 1: Write the failing tests.**

```ts
// githubUrls.test.ts
it('gitProviderOf follows the configured hosts; an unknown https host is generic', () => {
    const s = { github_host: 'github.com', gitlab_host: 'gitlab.example.com' };
    expect(gitProviderOf('https://GitLab.Example.com/a/b/c.git', s)).toBe('gitlab');
    expect(gitProviderOf('https://git.example.com/a/b', s)).toBe('generic');
});
// AddRepoDialog.test.tsx
it('a GitLab URL lists only GitLab credentials and names the provider', ...);
it('a generic URL says push only, and with no generic credential submit stays disabled', ...);
// AddPrLinkDialog.test.tsx
it('accepts a GitLab MR URL on the configured host and refuses one on another host', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/utils/githubUrls.test.ts src/pages/project/AddRepoDialog.test.tsx src/components/AddPrLinkDialog.test.tsx src/components/RelatedItemsCard.test.tsx`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement. MUI and theme tokens only.
- [ ] **Step 4:** Run Step 2's command, `pnpm -F @atlas/mcp test`, `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`. Expected: PASS; the two existing "non-github URL" AddRepoDialog cases pass unedited (no matching credential keeps submit disabled).
- [ ] **Step 5: e2e** `gitlab-delivery.spec.ts` (project prefix `GLD`, cleaned up in `afterAll`), modelled on `github-issues-bridge.spec.ts`: a `node:http` fake GitLab API on 6093 records calls and serves `POST /projects/:id/merge_requests` → 201 `web_url`, `GET /projects/:id/merge_requests/1` (state and `head_pipeline` from a variable), `GET …/pipelines/:id/jobs` (one failed job `unit`). Repo: `gitFixture` clone inserted with `git_url: 'https://gitlab.com/atlas-e2e/gld.git'` and a GitLab credential created over the API. Flow: queue a Task on a `raises_pr` chain workflow (AI off) → it reaches `in_review`; the fake got one MR POST with `source_branch` = the Task branch and a description containing `## Run receipt`; the Task page's Related card shows the MR link; set the pipeline `failed` and `POST …/external-links/refresh` → the card shows CI failing with `unit`; set state `merged`, refresh → the Task is `done`. Run `pnpm exec playwright test e2e/flows/gitlab-delivery.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Update docs. Commit: `feat(web): add repos and PR links on GitLab; GitLab delivery e2e`.

---

### Task 7: Generic git — push only, "Branch pushed", branch link template

**Files:**
- Create: `packages/api/src/services/git-providers/generic.ts`
- Modify: `git-providers/index.ts` (fallback for a parseable, unclaimed host → `generic`), `packages/api/src/services/workflow-engine.ts:1225-1232` (`DeliveryResult.branches`), `:1404-1432`, `:1495-1515` (status, notification), `packages/api/src/services/project-repos.ts` (`update` stores `branch_url_template`; `branchUrl`), `packages/api/src/routes/cli-sessions.ts:1216` and `packages/api/src/services/cli-sessions-remote.ts:357` (skip the PR for `pr === null`), `packages/api/src/routes/projects.test.ts` case h (sanctioned), `packages/web/src/pages/project/ProjectReposCard.tsx:150-215` (row chip) and its `EditRepoDialog` (template field), `packages/web/src/pages/project/SetupTab.tsx:247` (chip), `packages/web/src/components/DetailsRailCard.tsx:413-444` (Branch pushed row), `packages/web/src/pages/TaskDetail.tsx:374` (pass the Task's repos' providers), `packages/web/src/components/StopSessionModal.tsx:295-310` (no PR toggle for a generic repo)
- Create: `e2e/flows/generic-git-delivery.spec.ts`
- Test: `git-providers.test.ts`, `workflow-engine.integration.test.ts` (new describe), `project-repos.test.ts`, `runner-exec.test.ts`, `cli-sessions.test.ts`, `ProjectReposCard.test.tsx`, `DetailsRailCard.test.tsx`, `StopSessionModal.test.tsx`
- Docs: `.agents/api-surface.md` (`workflow-engine.ts` row: generic delivery; repos PATCH `branch_url_template`), `.agents/pages/03-project-detail.md` (repo chip, Edit field), `.agents/pages/07-task-detail.md` (Branch pushed row), `.agents/pages/24a-terminal-session.md` (Stop modal), `.agents/data-model.md` (`branch` link kind meaning)

**Interfaces:**
- Produces:

```ts
// generic.ts
export const generic: GitProvider;   // id 'generic', label 'Generic git', claims() false, pr: null,
                                     // assertRepoUrl: https, no userinfo, ≥2 segments, host claimed by no other provider,
                                     // else 400 'Use an https:// repository URL: https://<host>/<owner>/<repo>'
                                     // repoSlug: lower-cased path of an https URL, `.git` stripped
// project-repos.ts
/** `{owner}` = every path segment but the last, `{repo}` = the last without `.git`, `{branch}` = each segment encodeURIComponent'd, joined by '/'. Null without a template or when the result is not https. */
export function branchUrl(repo: Pick<IProjectRepo, 'git_url' | 'branch_url_template'>, branch: string): string | null;
// workflow-engine.ts
interface DeliveryResult { /* … */ branches: { repo: string; branch: string; url: string | null }[] }
```

Delivery rules (`deliver`, inside the per-repo loop, after a successful push, in place of the PR block when `providerFor(repo.git_url).pr === null` and the workflow would have opened one — `opts.openPr && raises_pr && push_code && !push_to_default && pushOk`):
- log `` `${tag}branch pushed: ${branch}` ``; push `{ repo: repo.name, branch, url: branchUrl(repo, branch) }` onto `result.branches`;
- with a URL and an item: `externalLinks.create({ itemId, url, linkKind: 'branch', title: `${repo.name}: ${branch}`, externalRef: branch, createdByRunId: null, actorAgentId: null })`; never `items.pr_url`.
- After the loop, an item and any `branches`: one system comment (`commentsService.create({ author: 'agent', agent_id: null, issue_type: 'task', issue_id, body, system: true })`, as `ci-follow-through.ts:130`) with body `` `**Branch pushed** (this git host has no pull-request support in Atlas):\n\n${lines}\n\n${prBody}` `` where `lines` are `` - <repo>: `<branch>` `` plus ` — <url>` when there is one, and `prBody` is the description `deliver` built (title line, run receipt).
- `finishRun`: `finalStatus = delivery.prUrl || delivery.branches.length || openSubtask ? 'in_review' : 'done'`; notification suffix ` Branch pushed: <branch>` when there is no PR; kind `needs_you` like a PR.
- Terminal Stop: `pr === null` → no PR, `finalize_pr_url` null; the push still happens.
- `runnerFit` already skips `pr === null` (Task 5).

UI copy:
- Repo row (Repos tab) and Setup tab repo header: a chip `Generic git: push only` when `repo.provider === 'generic'`.
- EditRepoDialog, generic repos only: **Branch link** text field, placeholder `https://git.example.com/{owner}/{repo}/src/branch/{branch}`, helper `Optional. Where a pushed branch opens on your git host. Without it Atlas shows only the branch name.`; sends `branch_url_template` only when changed; blank sends `null`.
- DetailsRailCard: a row **Branch pushed** in place of the PR, shown when the Task has a `branch` link (link text = the branch, href = the link) or, with none, when the Task is `in_review`, has a `worktreeBranch` and one of its repos is generic (plain mono text). Under it: `This git host has no pull-request support in Atlas: open the PR on the host and mark the Task done when it merges.`
- StopSessionModal: the **Open a pull request for this branch** checkbox is not rendered for a generic repo (hidden, not disabled).

- [ ] **Step 1: Write the failing tests.**

```ts
// git-providers.test.ts
it('a) an unclaimed https host is generic; no host is still GitHub', () => {
    expect(providerFor('https://git.example.com/acme/api.git').id).toBe('generic');
    expect(providerFor('https://dev.azure.com/acme/proj/_git/api').id).toBe('generic');
    for (const u of ['', '/srv/web', 'git@github.com:acme/web.git']) expect(providerFor(u).id).toBe('github');
});
// project-repos.test.ts
it('b) branchUrl fills owner, repo and an encoded branch', () => {
    expect(branchUrl({ git_url: 'https://git.example.com/acme/team/api.git', branch_url_template: 'https://git.example.com/{owner}/{repo}/src/branch/{branch}' }, 'atlas/wf/T 1'))
        .toBe('https://git.example.com/acme/team/api/src/branch/atlas/wf/T%201');
    expect(branchUrl({ git_url: 'https://git.example.com/a/b', branch_url_template: null }, 'x')).toBeNull();
});
// workflow-engine.integration.test.ts (local mode, a generic repo, raises_pr workflow)
it('c) a generic repo pushes, opens no PR, stores the branch link, comments the receipt and goes to review', async () => {
    expect(prLinks).toHaveLength(0);   // no pull_request link, no gh call
    expect(task.status).toBe('in_review');
    expect(task.pr_url).toBeNull();
    expect(links).toEqual([expect.objectContaining({ link_kind: 'branch', url: 'https://git.example.com/acme/api/src/branch/atlas/wf/T-1', external_ref: 'atlas/wf/T-1' })]);
    expect(comment.body).toContain('**Branch pushed**');
    expect(comment.body).toContain('## Run receipt');
    expect(run.log).toContain('branch pushed: atlas/wf/T-1');
});
it('d) without a template there is no link, and the Task still goes to review', ...);
// projects.test.ts case h (sanctioned rewrite): a ghe.example.com repo is accepted as generic with a generic credential, and refused with a GitHub one (Task 4 message)
// runner-exec.test.ts
it('e) a generic repo needs no host CLI login', ...);
// cli-sessions.test.ts
it('f) Stop on a generic repo pushes and opens no PR', ...);
// DetailsRailCard.test.tsx
it('g) shows Branch pushed with the link and the no-PR sentence; nothing for a GitHub Task', ...);
// StopSessionModal.test.tsx
it('h) a generic repo session has no "Open a pull request" checkbox', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/git-providers src/services/project-repos.test.ts src/services/workflow-engine.integration.test.ts src/services/runner-exec.test.ts src/routes/projects.test.ts src/routes/cli-sessions.test.ts` and `pnpm -F @atlas/web exec vitest run src/components/DetailsRailCard.test.tsx src/components/StopSessionModal.test.tsx src/pages/project`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run Step 2's commands. Expected: PASS; only case h of `projects.test.ts` changed.
- [ ] **Step 5: e2e** `generic-git-delivery.spec.ts` (prefix `GGD`): a `gitFixture` clone inserted with `git_url: 'https://git.e2e.test/acme/ggd.git'`; the Repos tab row shows `Generic git: push only`; set the Branch link template in Edit; run a `raises_pr` Task (AI off) → `in_review`; the Task page shows **Branch pushed** linking `https://git.e2e.test/acme/ggd/src/branch/<branch>` and the no-PR sentence; its comments hold the receipt; the bare origin has the branch (`git for-each-ref`). Run `pnpm exec playwright test e2e/flows/generic-git-delivery.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Update docs. Commit: `feat: generic git hosts deliver to "branch pushed" with an optional branch link`.

---

### Task 8: GitLab Issues as a tracker (cut this first if the wave runs long)

The GitHub Issues bridge (ADR 0039, `services/github-issues-sync.ts`) is the reference: same source shape, rules, wording, poll interval, push rules and tick contract. Only the differences below are new.

**Files:**
- Create: `packages/api/src/db/migrations/025_gitlab_issues.ts`, `packages/api/src/services/gitlab-issues-api.ts` (+ test), `packages/api/src/services/gitlab-issues-sync.ts` (+ test), `packages/api/src/routes/gitlab-issues.ts` (+ test), `packages/web/src/hooks/useGitlabIssues.ts`, `e2e/flows/gitlab-issues-bridge.spec.ts`
- Modify: shared (Task 8 items), `packages/api/src/db/types.ts`, `packages/api/src/server.ts`, `packages/api/src/services/authz-routes.ts` (beside the GitHub Issues rows), `packages/api/src/services/agent-schedule-registry.ts:84-93` (`[jiraSync, githubIssuesSync, gitlabIssuesSync]`), `packages/web/src/api/api.ts` (`gitlabIssues` beside `githubIssues`, `:444-455`), `packages/web/src/pages/project/ProjectGithubIssuesCard.tsx` (a `tracker: 'github' | 'gitlab'` prop picks hooks and copy; the default export stays GitHub so its tests pass unedited), `packages/web/src/pages/ProjectDetail.tsx` (render it a second time with `tracker="gitlab"`), `packages/web/src/components/RelatedItemsCard.tsx:117-121` (`['GitLab issue', 'gitlab_issue']`), `packages/web/src/pages/notifications/EventTypeIcon.tsx:36` (`gitlab_sync`), `AGENTS.md` ("No invented data", first bullet)
- Docs: `.agents/api-surface.md` (routes, services, scheduler row, migration 025), `.agents/data-model.md` (two tables, link kind), `.agents/pages/03-project-detail.md` (Trackers tab), `.agents/architecture.md` (one sentence beside the GitHub Issues bridge)

**Interfaces:**
- Migration 025: `gitlab_issue_sources` and `gitlab_issues`, column for column as `019_github_issues.ts` with `gitlab_project` (lower-cased path) in place of `github_repo` and `iid` in place of `number` (`UNIQUE (gitlab_project, iid)`); the same FK indexes; link-kind CHECK adds `'gitlab_issue'`; `down` reverses (deleting `gitlab_issue` links first).
- Routes, rules and result shapes are the GitHub ones with `github` → `gitlab`: `GET/POST /api/projects/:projectId/gitlab-issue-sources`, `PATCH/DELETE …/:id`, `POST /api/projects/:projectId/gitlab-issues-sync`; bodies validated with `CreateGithubIssueSourceSchema` / `UpdateGithubIssueSourceSchema` (same shape, no new schema). `createSource` refuses a repo whose `providerFor(git_url).id !== 'gitlab'` with `<repo name> is not a GitLab repo`, and no credential with `Attach a GitLab credential to <repo name> on the Repos tab first`; the probe failure text is `GitLab refused <path> with this repo's credential. It needs the api scope and the Reporter role or higher.`
- `gitlab-issues-api.ts` (REST v4 at `gitlabApiBase()`, `PRIVATE-TOKEN`), errors as `github-issues-api.ts`'s `ghRequest` (429 or `retry-after` → `rate_limited` `GitLab rate limit reached; the next sync retries`; 401/403 → `credentials_invalid`; 404 → `not_found`; ≥500 or network → `upstream_unavailable` `GitLab is unreachable: …`):

```ts
export interface GlIssue { iid: number; title: string; description: string | null; web_url: string; state: 'opened' | 'closed';
    author: { id: number; username: string } | null; labels: string[]; user_notes_count: number; updated_at: string }
export interface GlNote { id: number; body: string; system: boolean; author: { id: number; username: string } | null; created_at: string }
export const GL_MAX_PAGES = 5;   // ponytail: 500 issues per source per sync, as GitHub
export async function listIssues(token: string, project: string, q: { labels: string[]; since: string | null }): Promise<{ issues: GlIssue[]; capped: boolean }>;
//   GET /projects/:id/issues?labels=<csv>&order_by=updated_at&sort=desc&per_page=100, plus state=opened when since is null,
//   else updated_after=<since>; next page from the x-next-page header
export async function listNotes(token: string, project: string, iid: number): Promise<GlNote[]>;   // first 100, sort=asc
export async function accessLevel(token: string, project: string, userId: number): Promise<number>; // GET /projects/:id/members/all/:user_id; 404 → 0
export async function postNote(token: string, project: string, iid: number, body: string): Promise<number>;
export async function closeIssue(token: string, project: string, iid: number): Promise<void>;     // PUT { state_event: 'close' }
```

- Differences from the GitHub bridge: trusted = `accessLevel ≥ 20`, cached per pass by user id; notes with `system: true` and authors below 20 are left out; `state` `opened` maps to the row's `open`; titles `[<repo name>#<iid>]`; link `linkKind: 'gitlab_issue'`, `externalRef: '<repo name>#<iid>'`; notification `event_type: 'gitlab_sync'`, failure `event_key: 'gitlab.sync_failed'`; lock `atlas:trackers:gitlab-issues`; `export const gitlabIssuesSync = { … } satisfies TrackerBridge & …`.
- AGENTS.md bullet becomes: "…The exceptions are the `jira_issue` external link, which only the Jira bridge writes (ADR 0016), and the `github_issue` and `gitlab_issue` external links, which only the GitHub Issues and GitLab Issues bridges write (ADR 0039, ADR 0042)".
- Card copy with `tracker="gitlab"`: title `GitLab Issues`; empty `No GitLab Issues sources yet.`; dialog `Add GitLab Issues source`; no-repo line `Attach a GitLab credential to a repo on the Repos tab first.`; label helper `An issue must carry all of these. Only Reporters and above can label issues, so the label is the approval.`

- [ ] **Step 1: Write the failing tests** — the GitHub suites' cases, ported, plus:

```ts
// gitlab-issues-api.test.ts
it('a) pages on x-next-page, stops at GL_MAX_PAGES with capped, sends state=opened or updated_after', ...);
it('b) 429 → rate_limited; 403 → credentials_invalid; the token is in no message', ...);
// gitlab-issues-sync.test.ts
it('c) imports a labelled issue by a Developer as a queued Task with a gitlab_issue link', ...);
it('d) a Guest author\'s issue is imported once and never refreshed; a Guest\'s note and a system note are left out', ...);
it('e) done posts the final note and closes with state_event close; the next poll moves nothing', ...);
it('f) a GitHub repo cannot be a GitLab Issues source', ...);
// migrations.test.ts
it('025 allows gitlab_issue links and the two tables; down removes them', ...);
// ProjectGithubIssuesCard.test.tsx
it('g) tracker="gitlab" lists GitLab sources with the GitLab copy', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/gitlab-issues-api.test.ts src/services/gitlab-issues-sync.test.ts src/routes/gitlab-issues.test.ts src/db/migrations.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/project/ProjectGithubIssuesCard.test.tsx src/components/RelatedItemsCard.test.tsx`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement, with the route-coverage test that refuses an unclassified route passing (`grep -rln "unclassified" packages/api/src --include='*.test.ts'`).
- [ ] **Step 4:** Run Step 2's commands plus `src/services/github-issues-sync.test.ts src/services/jira-sync.test.ts` and the scheduler test. Expected: PASS, GitHub and Jira unedited.
- [ ] **Step 5: e2e** `gitlab-issues-bridge.spec.ts`, the port of `github-issues-bridge.spec.ts` on the 6093 fake (also answering `members/all/:id` with `access_level: 30`): add a source on the Trackers tab → **Sync now** → the Task `[<repo>#1] …` exists and links the issue → after the Task is set Done, the next sync makes the fake receive one note containing `done.` and one `PUT …/issues/1` with `state_event: 'close'`. Run `pnpm exec playwright test e2e/flows/gitlab-issues-bridge.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Update docs and AGENTS.md. Commit: `feat: GitLab Issues as a tracker`.

---

### Task 9: ADR 0042, guides, release-readiness rows and the wave gate

**Files:**
- Create: `docs/adr/0042-git-providers.md`
- Modify: `docs/adr/README.md` (row 0042), `AGENTS.md` (Design list: ADR 0042), `docs/guide/install.md:47` (env row `ATLAS_GITLAB_HOST`) and two new sections after "GitHub Enterprise Server" (`:263`): **GitLab** and **Other git hosts (push only)**, `docs/guide/pilot-checklist.md` (new section after P3), `.agents/functional-checklist.md:60-90` (golden-path row), `.agents/release-readiness.md` (section 4 E3 text, section 6 rows, "The last 5%", "Last run")

- [ ] **Step 1: ADR 0042 "Git Providers"**, Status `Accepted`, relates to 0036 and 0039. Context: GitHub-only refused GitLab/other shops (spec Wave 6). Decision: the `GitProvider` interface as shipped (name every member), Decisions 1–12 of this plan, and the generic-git rules (push only; `branch` link from `branch_url_template`; receipt as a comment; no merge detection, so the owner marks the Task done). Consequences: a repo's provider can change only by changing `ATLAS_GITHUB_HOST` / `ATLAS_GITLAB_HOST` or its URL; one GitLab host per install; GitLab in runner mode needs either a server credential or `glab auth login` on each runner; Gitea/Forgejo/Azure Repos PR APIs and SSH remotes are not built; Wave 6b adds Bitbucket by adding records and amends this ADR.
- [ ] **Step 2: Install guide.** GitLab: set `ATLAS_GITLAB_HOST` (bare host, default `gitlab.com`) before first boot; it must differ from `ATLAS_GITHUB_HOST`; create a personal, project or group access token with `api` + `write_repository` and Developer role, add it under **Admin → Service credentials** as GitLab; runners without a server credential need `glab auth login --hostname <host>`. Other hosts: any https URL on another host is push only; use a token, or a username and password, as a Generic git credential; optional branch link template per repo with `{owner}`, `{repo}`, `{branch}`; SSH remotes are not supported.
- [ ] **Step 3: Pilot checklist**, new section `P3b GitLab or another git host (skip on GitHub only)`, same three columns:
  - Set `ATLAS_GITLAB_HOST`, add a GitLab credential and a repo (nested group if you use them). Pass: the repo clones; a GitHub credential is refused on it with the provider message. Send: the exact error.
  - Run a Task on it, once with the credential (MR over REST) and once in runner mode without it (`glab`). Pass: an MR with the run receipt; a red pipeline shows its failed job names; merging moves the Task to `done` within one scheduler tick. Send: the `glab` version and its error text, or the server log's GitLab status line.
  - On any other git host: add a repo with a Generic git credential and a branch link template, run a Task. Pass: the branch is on the host, the Task is in review with **Branch pushed** and the link, and its comments hold the receipt. Send: the host product and version, and the push error.
- [ ] **Step 4: Functional checklist**, golden path, new row after G9: `G9b | A Task on GitLab, and one on a generic git host | member | the GitLab Task ends in an MR whose state and pipeline Atlas follows (red pipeline → CI follow-through; merged → done); the generic Task ends at "Branch pushed" with its link and the receipt as a comment | gitlab.test.ts, git-providers.test.ts, workflow-engine.integration.test.ts (generic), runner-process.e2e.ts (glab case), e2e/flows/gitlab-delivery.spec.ts, e2e/flows/generic-git-delivery.spec.ts`. Add `GitLab self-managed` to "Not testable in-house".
- [ ] **Step 5: Release readiness.** Section 6 rows: **GitLab merge requests (ADR 0042)** (automated: the tests above + `gitlab-issues-*.test.ts` + `e2e/flows/gitlab-issues-bridge.spec.ts`; by hand: a real GitLab project, pinned `glab`, an MR merged and a red pipeline followed) and **Generic git, push only** (automated: Task 7's tests + `generic-git-delivery.spec.ts`; by hand: a Gitea or Azure Repos repo). E3's text adds "a GitLab Task through the runner's `glab`". "The last 5%" adds real GitLab (gitlab.com and self-managed) and a real `glab`.
- [ ] **Step 6: Wave gate.** On the branch: `pnpm -r typecheck && pnpm typecheck:e2e && pnpm -r lint && pnpm lint:knip`, then every gate in `.agents/release-readiness.md` once, in order (U1–U5 with their own test DB, B1–B2, `pnpm e2e` alone on the machine, `pnpm -F @atlas/api test:runner-e2e`, `scripts/docker-drill.sh` with `ATLAS_GITLAB_HOST` unset). Expected: all green. Fill the "Last run" table with the real numbers.
- [ ] **Step 7:** Commit: `docs: ADR 0042 git providers, GitLab and generic git guides, release-readiness rows`.
