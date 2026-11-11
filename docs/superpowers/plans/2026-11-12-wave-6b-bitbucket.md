# Wave 6b — Bitbucket Cloud and Bitbucket Data Center Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Task on a Bitbucket Cloud repo (`bitbucket.org`) or on one Bitbucket Data Center host ends in a pull request that Atlas opens on the server with the repo's credential, and whose state, build statuses and merge Atlas follows exactly as it does a GitHub PR.

**Architecture:** Two new `GitProvider` records, `git-providers/bitbucket.ts` (REST 2.0) and `git-providers/bitbucket-dc.ts` (REST 1.0 + build-status 1.0), sharing one small helper file (`bitbucket-common.ts`: request + status fold). There is no Bitbucket CLI, so both records open and read PRs only on the server; the runner only pushes, with its own git credential helper. Data Center needs Bearer auth on git too, and neither edition has a CLI, so the 6a interface is amended (four members, below) and no caller learns the word "Bitbucket".

**Tech Stack:** TypeScript strict, Fastify + Kysely + Postgres, Bitbucket REST over `fetch`, React + MUI, Vitest, Playwright. No new dependency, no runner binary.

**Spec:** `docs/superpowers/specs/2026-11-11-enterprise-ii-campaign.md` — Wave 6b, Wave 6 item 4 (and items 1, 5 for the interface and credentials), "Rules for every wave", "Not doing", "Verification". **Prerequisite plan:** `docs/superpowers/plans/2026-11-12-wave-6a-git-providers.md` (merged first). Every 6a name below is cited by its 6a task; the code does not exist until 6a lands, so read the merged 6a code before each task and stop and report if a cited name differs.

## What 6b plugs into (from the 6a plan)

| 6a name | Defined in 6a | 6b uses it for |
|---|---|---|
| `GitProvider`, `PullRequests`, `PrRead`, `PrRef`, `OpenPrInput`, `urlHost`, `providerFor`, `prProviderFor`, `prUrlShapes` (`services/git-providers/index.ts`) | Task 2 | the two records; amended in Task 2 here |
| `envHost(name, fallback, example)`, `testApiBase(name)` (`git-providers/host-env.ts`) — the guarded loopback test override | Task 2 | `ATLAS_BITBUCKET_DC_HOST`, `ATLAS_BITBUCKET_API_BASE`, `ATLAS_BITBUCKET_DC_API_BASE` |
| `gitlabHost()`, `assertGitHostsConfig()` boot step, `IOrgSettings.gitlab_host` | Task 3 | widened to four hosts; `bitbucket_dc_host` beside it |
| `credentials.host` **is** the provider column (6a Decision 2; migration 024 `credentials_host_check`), `CredentialHostSchema`, `GIT_PROVIDER_LABELS`, `GitProviderId` | Tasks 1, 4 | two new values |
| `assertCredentialFits(credentialId, gitUrl)`, `GitAuth.ghToken`, the Credentials page Host select | Task 4 | a Bitbucket credential only on its edition's repo |
| `RUNNER_PROTOCOL_VERSION` 4, `runnerFit(…, repoIds)`, `pr.cli`, `pr.serverOpensWithCredential`, `pr.runnerWire` | Task 5 | `runnerFit` asks for no CLI on a Bitbucket repo. **No protocol change in 6b, no bump.** |
| `gitProviderOf(url, settings)`, AddRepoDialog provider caption and credential filter, AddPrLinkDialog | Task 6 | two more providers |
| `generic` fallback for an unclaimed host | Task 7 | `bitbucket.org` and the DC host leave it |
| ADR 0042 `docs/adr/0042-git-providers.md` | Task 9 | amended with a Bitbucket section |

## Shared changes (approving this plan approves these)

`packages/shared/src/types/index.ts`
- `GitProviderId` (6a Task 1) `= 'github' | 'gitlab' | 'bitbucket' | 'bitbucket_dc' | 'generic'`. `CredentialHost` follows (it is `= GitProviderId`).
- `GIT_PROVIDER_LABELS` gains `bitbucket: 'Bitbucket Cloud', bitbucket_dc: 'Bitbucket Data Center'`.
- `IOrgSettings` gains `bitbucket_dc_host: string | null` (reflects `ATLAS_BITBUCKET_DC_HOST` at read time; null when unset; never persisted). Bitbucket Cloud's host is fixed, so it has no setting.

`packages/shared/src/schemas/index.ts`
- `CredentialHostSchema = z.enum(['github', 'gitlab', 'bitbucket', 'bitbucket_dc', 'generic'])`.
- The `CreateCredentialSchema` preprocess (6a Task 1) also sets `username: 'x-token-auth'` when `host === 'bitbucket'` and no `username` was sent. `bitbucket_dc` keeps the inner default (its git auth is Bearer, so the username is never sent).

Nothing else in shared changes: no `ExternalLinkKind` (Bitbucket gets no tracker, spec item 6), no runner-protocol change.

## Decisions made here (change any)

1. **Cloud credential = a repository, project or workspace access token**, kind `pat`. REST: `Authorization: Bearer <token>`. Git over HTTPS: basic `x-token-auth:<token>` (the existing `http.extraheader` line). Needed scopes: `repository:write`, `pullrequest:write` (write implies read). **Not app passwords:** none can be created since 2025-09-09 and they stopped working on 2026-06-09. **Not user API tokens:** REST takes them only as basic auth with the Atlassian account email, and git with yet another username, so they need a second credential shape for the same job; and an access token is not tied to a person who may leave. The spec says "a Bitbucket API token": this plan reads that as an access token. If you want user API tokens too, they are a `username` (email) on the same credential and a basic header in `bbRequest`; say so.
2. **Data Center credential = an HTTP access token** (personal, project or repository), kind `pat`, Repository write permission. `Authorization: Bearer <token>` for REST **and** git (`http.extraheader = AUTHORIZATION: Bearer <token>`), so the username never matters for any token type.
3. **No CLI: the server opens and reads every Bitbucket PR**, in local and runner mode, with the repo's credential. In runner mode the runner pushes with its own git credential helper (spec item 4) and never gets an `openPr` or a `gh.prView` for a Bitbucket repo. A Bitbucket repo with no credential is refused when added and when its credential is cleared (ADR 0039 decision 1 is the precedent). `readViaRunner` returns null.
4. **Interface amendment (ADR 0042, Bitbucket section).** Data Center does not fit 6a's interface as written in two places, and Cloud in one; each is fixed in the interface, not in a caller:
   - `PullRequests.cli: 'gh' | 'glab' | null`. `null` = this host has no CLI; its PRs are opened only on the server and a repo of it must have a credential.
   - New `opensOnServer(pr: PullRequests, repo: { credential_id: string | null }): boolean` in `index.ts` = `pr.cli === null || (pr.serverOpensWithCredential && repo.credential_id !== null)`. It replaces the inline `pr.serverOpensWithCredential && repo.credential_id` in `deliveryOps` (6a Task 2) and `runnerFit` (6a Task 5), and gives the remote terminal Stop (`cli-sessions-remote.ts`, which in 6a always asks the runner) the same choice. Side effect, intended and consistent with 6a Decision 3: a GitLab repo **with** a credential now opens its MR on the server on a terminal Stop too.
   - New `GitProvider.gitAuthHeader(username: string, token: string): string` — the value of the `http.extraheader` line `buildGitAuth` writes. Every 6a provider returns today's `AUTHORIZATION: basic <base64(username:token)>` byte for byte; Data Center returns `AUTHORIZATION: Bearer <token>`.
   - New `providerById(id: GitProviderId): GitProvider` in `index.ts`, for `buildGitAuth`, which knows the credential's `host` but no URL.
   - Not an interface change: `index.ts`'s provider list becomes a function so the DC record is listed only while `ATLAS_BITBUCKET_DC_HOST` is set (then `prUrlShapes()` and `providerFor` ignore it when unset).
5. **A second delivery on the same branch updates the open PR.** Before creating, both records look up the open PR from the branch; found → update its title and description → `alreadyExists: true`. If the update is refused (Cloud 403; DC 401/403, or 409 for a stale `version`), the description, which carries the run receipt, is posted as a **PR comment** instead, so the receipt still reaches the PR. The look-up-first order means one code path and no parsing of either edition's duplicate-PR error.
6. **PR state.** Cloud: `OPEN` → open, `MERGED` → merged, `DECLINED` / `SUPERSEDED` → closed. DC: `OPEN` / `MERGED` / `DECLINED` likewise. `headSha`: Cloud `source.commit.hash` (Cloud abbreviates it to 12 characters; it is stable per commit, which is all the handled-sha check in migration 023 needs), DC `fromRef.latestCommit`.
7. **CI = build statuses on the head commit** (Cloud `GET /repositories/{ws}/{slug}/commit/{hash}/statuses`; DC `GET /rest/build-status/1.0/commits/{sha}`), folded by one pure `bitbucketCi(statuses)`: any `FAILED`, `STOPPED` or `CANCELLED` → `failure`, `failing` = those, `name` (else `key`) → `name`, `description` (≤200 chars) → `detail`; else any `INPROGRESS` → `pending`; else any `SUCCESSFUL` → `success`; nothing counted → `null`. `UNKNOWN` and any other state are not counted. Read only while the PR is open, as GitHub. First page only (100): `ponytail:` comment, like `fetchGithubCi`.
8. **`pr.title()` → null** for both (no CLI, no token in that signature; `deliver` falls back to the title it opened with — 6a Decision 8).
9. **Hosts.** Cloud: host `bitbucket.org`, API `https://api.bitbucket.org/2.0`, test override `ATLAS_BITBUCKET_API_BASE`. DC: `ATLAS_BITBUCKET_DC_HOST` (bare host, optional port, **no default**: unset = no DC), API root `https://<host>` (paths carry `/rest/api/1.0` and `/rest/build-status/1.0`), test override `ATLAS_BITBUCKET_DC_API_BASE`. Both overrides go through 6a's `testApiBase`, so loopback and test-run only. Boot refuses two of `ATLAS_GITHUB_HOST`, `ATLAS_GITLAB_HOST`, `ATLAS_BITBUCKET_DC_HOST` and `bitbucket.org` being the same host.
10. **URL forms.** Cloud repo: `https://bitbucket.org/<workspace>/<repo>[.git][/]` or `git@bitbucket.org:<workspace>/<repo>.git`, exactly two segments; PR `https://bitbucket.org/<ws>/<repo>/pull-requests/<n>[/…|?…|#…]`. DC repo: `https://<host>/scm/<KEY>/<repo>[.git]` or the browse form `https://<host>/projects/<KEY>/repos/<repo>[/browse]`; a personal repo `…/scm/~<user>/<repo>.git` or `…/users/<user>/repos/<repo>`; PR `…/projects/<KEY>/repos/<repo>/pull-requests/<n>[tail]` or `…/users/<user>/repos/<repo>/pull-requests/<n>[tail]`. `PrRef.slug` = lower-cased `<key>/<repo>` (`~user` for personal), so a `/scm/proj/…` clone URL and a `/projects/PROJ/…` PR URL key the same credential; `PrRef.path` = `<KEY upper-cased, or ~user>/<repo>` for the API.
11. **6a-era `bitbucket.org` repos** were generic (push only) with a Generic git credential. After 6b, `providerFor` makes them Bitbucket Cloud (derived, nothing stored). No data migration: their push keeps working; opening a PR fails with `<label> is a Generic git credential; bitbucket.org repos now need a Bitbucket Cloud access token. Add one in Admin → Service credentials and attach it on the Repos tab.` (the record checks the credential's `host`). The install guide's upgrade note says the same.
12. **Out:** DC installed under a context path (`https://host/bitbucket/…`: refused by `assertRepoUrl`; add `ATLAS_BITBUCKET_DC_BASE_PATH` when a customer has one); two DC hosts; Cloud user API tokens (Decision 1); draft PRs, default reviewers, PR tasks; Bitbucket Pipelines logs; SSH remotes and Bitbucket issues (spec "Not doing").

## Global Constraints

- Branch `feat/wave-6b-bitbucket`, cut from `main` **after** 6a merged. One commit per task. ADR 0042 amended (not a new ADR). Migration: the next free number (`026` if 6a shipped `024` and `025`; check `ls packages/api/src/db/migrations`).
- `packages/shared/` changes are exactly the list above.
- **GitHub, GitLab and generic behaviour does not change.** Existing tests pass unedited, except: `routes/settings.test.ts`'s exact key list gains `bitbucket_dc_host` (Task 3); fixture factories may gain the new required field. Any other assertion edit: stop and report.
- Never write `bitbucket.org`, `api.bitbucket.org`, `/rest/api/1.0` or `/rest/build-status` outside `services/git-providers/` (and the web URL helper, Task 6). Callers branch on `opensOnServer(...)`, `provider.pr === null` or `pr.cli`, never on `provider.id === 'bitbucket…'`.
- A token is sent only to its provider's API base (`bitbucketApiBase()` / `bitbucketDcApiBase()`) or, for git, as the extraheader of a push to the repo's own URL; never to a host taken from a user URL.
- ADR 0041: no new module-level state (the hosts are read from env per call, as 6a does).
- No new npm dependency; no change to `deploy/runner/Dockerfile` or the runner package.
- No `any` or `!` without a WHY comment; named exports only; comments say why, not what.
- No new `/api` route (so no new `authz-routes.ts` rule). No route returns a token.
- `.agents/` docs change in the same commit as the behaviour.
- Tests: the changed files' tests plus the e2e named per task; full gates once, in Task 7. API unit tests: `DATABASE_URL=… TEST_DATABASE_URL=…/atlas_wave6b_test`. Playwright e2e one spec at a time, never in parallel with another agent's e2e (global-setup drops `atlas_e2e`). The e2e stack uses 6001/6010 and fakes 6091–6094 (6093 = GitLab); **the fake Bitbucket Cloud API is 6095 and the fake Data Center is 6096**. Never touch 4100/4101 (the user's dev servers) and never kill by port or process name.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with the `Co-Authored-By` trailer your harness specifies.

## Review Focus

1. **A token reaches only its own host.** In one project with a GitHub, a Bitbucket Cloud and a Bitbucket DC repo, each PR is read with its own repo's credential and header, a DC token never goes to `api.bitbucket.org` and the reverse; a Cloud credential on a DC repo is refused (Task 4 test i, Task 5 test h).
2. **Clone URLs copied from Bitbucket carry a username** (`https://jdoe@bitbucket.org/acme/api.git`, Cloud's own "Clone" button). The person expects to be told to remove `jdoe@`, not a bare "invalid URL" (Task 5 tests c, g).
3. **DC URL shapes:** `/scm/proj/api.git`, `/projects/PROJ/repos/api/browse`, a personal `~jdoe` repo, a PR URL with `/overview` or `?…`, upper- vs lower-case key, all key the same repo; a context-path URL is refused with the expected shape (Task 4 tests b, c).
4. **A continued run on the same branch** updates the open PR; when the token may not edit it, the receipt arrives as a PR comment instead of failing the delivery (Task 3 test e, Task 4 test e).
5. **An install upgraded from 6a** with `bitbucket.org` repos on Generic git credentials: pushes still work and the PR step says exactly which credential to add (Task 3 test g).

---

### Task 1: Shared contract and migration 026

**Files:**
- Create: `packages/api/src/db/migrations/026_bitbucket.ts`
- Modify: `packages/shared/src/types/index.ts`, `packages/shared/src/schemas/index.ts` (the shared list above), `packages/api/src/db/types.ts` (the credentials `host` union, if 6a left it a literal union), `packages/web/src/test-utils/factories.ts` (org settings `bitbucket_dc_host: null`)
- Test: `packages/shared/src/schemas/schemas.test.ts`, `packages/api/src/db/migrations.test.ts`
- Docs: `.agents/data-model.md` (credentials `host` values; `IOrgSettings.bitbucket_dc_host`), `.agents/api-surface.md` (migrations index row 026)

**Interfaces:**
- Produces the shared items above, and migration 026: `credentials_host_check` re-created as `CHECK (host = ANY (ARRAY['github','gitlab','bitbucket','bitbucket_dc','generic']))`; `credentials_app_host_check` (6a) untouched. `down`: `DELETE FROM credentials WHERE host IN ('bitbucket','bitbucket_dc')` (repos and sessions are `ON DELETE SET NULL`), then 6a's three-value check.

- [ ] **Step 1: Write the failing tests.**

```ts
// schemas.test.ts
it('a Bitbucket Cloud credential defaults its git username to x-token-auth; Data Center keeps the default', () => {
    expect(CreateCredentialSchema.parse({ label: 'bb', host: 'bitbucket', token: 'ATCTT3xFfGN0aaaa' })).toMatchObject({ host: 'bitbucket', kind: 'pat', username: 'x-token-auth' });
    expect(CreateCredentialSchema.parse({ label: 'dc', host: 'bitbucket_dc', token: 'MDM3aaaaaaaa' })).toMatchObject({ host: 'bitbucket_dc', username: 'x-access-token' });
});
it('a GitHub App is still GitHub only', () => {
    expect(CreateCredentialSchema.safeParse({ label: 'a', host: 'bitbucket', kind: 'github_app', bot_info_path: '/x', app_installation_owner: 'o' }).success).toBe(false);
});
// migrations.test.ts (the throwaway-DB pattern of the 019/024 cases)
it('026 allows bitbucket and bitbucket_dc PATs and still refuses a bitbucket App; down deletes them and restores the 6a check', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/shared exec vitest run src/schemas/schemas.test.ts` and `pnpm -F @atlas/api exec vitest run src/db/migrations.test.ts`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement the shared items, the migration and the factory field. `pnpm -r typecheck` names every `Record<GitProviderId, …>` and exhaustive switch 6a left; fill each with the obvious Bitbucket value (labels from `GIT_PROVIDER_LABELS`). If one is not obvious, stop and report.
- [ ] **Step 4:** Run Step 2's commands plus `pnpm -r typecheck`. Expected: PASS; `routes/credentials.test.ts` passes unedited.
- [ ] **Step 5:** Update docs. Commit: `feat(shared): Bitbucket Cloud and Data Center provider ids (migration 026)`.

---

### Task 2: Amend the `GitProvider` interface (no behaviour change)

**Files:**
- Modify: `packages/api/src/services/git-providers/index.ts` (`opensOnServer`, `providerById`, `PullRequests.cli`, `GitProvider.gitAuthHeader`, provider list as a function), `git-providers/github.ts`, `gitlab.ts`, `generic.ts` (`gitAuthHeader`), `packages/api/src/services/git-credentials.ts` (`buildGitAuth`'s extraheader line, ~`:108-111`), `packages/api/src/services/workflow-engine.ts` (`deliveryOps` runner `openPr`, 6a Task 2), `packages/api/src/services/runner-exec.ts` (`runnerFit`'s repo skip, 6a Task 5), `packages/api/src/services/cli-sessions-remote.ts` (`:357-381`, the `openPr` call)
- Test: `git-providers/git-providers.test.ts`, `packages/api/src/services/git-credentials.test.ts`, `packages/api/src/services/cli-sessions-remote.test.ts`
- Docs: `.agents/architecture.md` (delivery: "the PR is opened by the runner's CLI, or on the server when `opensOnServer`"), `AGENTS.md` (the 6a "Git hosts" bullet: add "`opensOnServer(pr, repo)` decides server vs runner")

**Interfaces:**
- Consumes: 6a Task 2 `index.ts`; 6a Task 4 `buildGitAuth`.
- Produces (exact):

```ts
// index.ts — PullRequests member change
/** The CLI a runner must be logged into to open this host's PRs itself; null when the host has none (PRs only on the server, credential required). */
cli: 'gh' | 'glab' | null;
// GitProvider member
/** The `http.extraheader` value git sends to this host. */
gitAuthHeader(username: string, token: string): string;
export function opensOnServer(pr: PullRequests, repo: { credential_id: string | null }): boolean;
export function providerById(id: GitProviderId): GitProvider;
/** Today's line, moved: `AUTHORIZATION: basic <base64(username:token)>`. */
export function basicGitAuth(username: string, token: string): string;
```

- `github`, `gitlab`, `generic`: `gitAuthHeader = (u, t) => \`AUTHORIZATION: basic ${Buffer.from(\`${u}:${t}\`, 'utf8').toString('base64')}\`` (move today's line into one exported helper `basicGitAuth(u, t)` in `index.ts`; the three records point at it). `buildGitAuth` writes `\textraheader = ${providerById(cred.host).gitAuthHeader(cred.username, token)}`.
- `deliveryOps` runner `openPr`: `opensOnServer(pr, repo) ? pr.open({ …, gitUrl: repo.git_url }) : runnerGitOp(…, { op: 'openPr', …, ...pr.runnerWire })`.
- `runnerFit`: skip a repo when `pr === null || opensOnServer(pr, repo)`; otherwise require `pr.cli` (non-null there by construction; narrow with a type guard, not `!`).
- `cli-sessions-remote.ts`: after the push, `const pr = providerFor(repo.git_url).pr`; `pr === null` → no PR (6a Task 7); `opensOnServer(pr, repo)` → `pr.open({ worktreePath: '', branch, base, title, body, credentialId: repo.credential_id, projectId: session.project_id, gitUrl: repo.git_url })` (a REST open never reads `worktreePath`); else today's `callRunner(… 'openPr' …)`. Link `externalRef` via `prProviderFor(url)?.ref.number`.

- [ ] **Step 1: Write the failing tests.**

```ts
// git-providers.test.ts
it('i) opensOnServer: GitHub never, GitLab only with a credential, a CLI-less host always', () => {
    const noCli = { ...gitlab.pr!, cli: null } as const;   // a stand-in until Task 3 adds Bitbucket
    expect(opensOnServer(github.pr!, { credential_id: 'c' })).toBe(false);
    expect(opensOnServer(gitlab.pr!, { credential_id: null })).toBe(false);
    expect(opensOnServer(gitlab.pr!, { credential_id: 'c' })).toBe(true);
    expect(opensOnServer(noCli, { credential_id: null })).toBe(true);
});
it('j) providerById returns each record', () => {
    for (const id of ['github', 'gitlab', 'generic'] as const) expect(providerById(id).id).toBe(id);
});
// git-credentials.test.ts
it('k) the extraheader line is byte-identical to before for GitHub, GitLab and generic credentials', ...);   // compare to the literal `AUTHORIZATION: basic <b64>`
// cli-sessions-remote.test.ts
it('l) Stop on a GitLab repo with a credential opens the MR on the server, not on the runner', ...);
```

(The `!` in the test file needs the WHY comment: `pr` is non-null on these records.)

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/git-providers src/services/git-credentials.test.ts src/services/cli-sessions-remote.test.ts`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, with no existing test edited: Step 2's command plus `src/services/runner-exec.test.ts src/services/workflow-engine-runner.test.ts src/services/workflow-engine.integration.test.ts src/services/external-links.test.ts src/routes/cli-sessions.test.ts`, then `pnpm -r typecheck`. Expected: PASS. A failing 6a assertion means the amendment changed behaviour (only test l's case is meant to change): fix the amendment, or stop and report if a 6a test pinned the old terminal-Stop path.
- [ ] **Step 5:** Update docs. Commit: `refactor(api): GitProvider learns CLI-less hosts and per-host git auth (ADR 0042 amendment)`.

---

### Task 3: The Bitbucket Cloud record (REST 2.0)

**Files:**
- Create: `packages/api/src/services/git-providers/bitbucket-common.ts`, `git-providers/bitbucket.ts`, `git-providers/bitbucket.test.ts`
- Modify: `git-providers/index.ts` (register `bitbucket` before the generic fallback), `git-providers/gitlab.ts` (`assertGitHostsConfig` also refuses `ATLAS_GITHUB_HOST` / `ATLAS_GITLAB_HOST` = `bitbucket.org`), `packages/api/src/services/external-links.test.ts` (new describe)
- Docs: `.agents/api-surface.md` (services: `git-providers/bitbucket.ts`, `bitbucket-common.ts`; `POST …/external-links` 400 text; `…/external-links/refresh` per provider)

**Interfaces:**
- Consumes: Task 2's interface; `testApiBase` (6a Task 2); `credentialsService.get` / `getToken`; `CiResult`; `OpenPullRequestResult`.
- Produces (`bitbucket-common.ts`):

```ts
export interface BbStatus { state?: unknown; key?: unknown; name?: unknown; description?: unknown }
/** Decision 7. Pure; both editions fold here. */
export function bitbucketCi(statuses: BbStatus[]): CiResult | null;
export type BbResult<T> = { ok: true; status: number; body: T } | { ok: false; status: number; message: string };
/** fetch(base + path) with `Authorization: Bearer`, `Accept`/`Content-Type: application/json`, `User-Agent: atlas/git-providers`, 10 s timeout.
 *  Never throws; a network error is `{ ok: false, status: 0 }`. `message` is the API's error text (≤500 chars), never the token. */
export async function bbRequest<T>(base: string, method: 'GET' | 'POST' | 'PUT', path: string, token: string, body?: unknown): Promise<BbResult<T>>;
/** The shared open flow of Decision 5: find → update → (refused) comment, else create. Each edition passes its four calls. */
export async function bbOpen(input: OpenPrInput, provider: GitProvider, calls: {
    findOpen(token: string): Promise<{ url: string; update(token: string): Promise<boolean>; comment(token: string): Promise<void> } | null>;
    create(token: string): Promise<BbResult<{ url: string }>>;
}): Promise<OpenPullRequestResult>;
```

- `bbOpen` credential handling, in order: no `credentialId` → 6a's `project credential_id is not configured — set it in Project Settings and re-run`; credential row missing or token unreadable → 6a's `project credential <id> not found or token unreadable — re-attach it in Project Settings`; `cred.host !== provider.id` → `` `${cred.label} is a ${GIT_PROVIDER_LABELS[cred.host]} credential; ${host} repos now need a ${provider.label} access token. Add one in Admin → Service credentials and attach it on the Repos tab.` `` (Decision 11); create refused → `` `${provider.label} refused the pull request (${status}): ${message}` ``.
- Produces (`bitbucket.ts`):

```ts
export const BITBUCKET_CLOUD_HOST = 'bitbucket.org';
export function bitbucketApiBase(): string;   // testApiBase('ATLAS_BITBUCKET_API_BASE') ?? 'https://api.bitbucket.org/2.0'
export interface BbPr { state?: unknown; source?: { commit?: { hash?: unknown } }; links?: { html?: { href?: unknown } } }
/** Pure: Decision 6 + CI only while open. */
export function bitbucketPrRead(pr: BbPr, statuses: BbStatus[] | null): PrRead;
export const bitbucket: GitProvider;
```

Rules: `id 'bitbucket'`, `label 'Bitbucket Cloud'`, `claims(h) = h === 'bitbucket.org'`; `repoSlug`/`assertRepoUrl`/`pr.parseUrl` per Decision 10 (400 `Use an https:// repository URL: https://bitbucket.org/<workspace>/<repo>`); `gitAuthHeader = basicGitAuth`; `pr`: `noun 'pull request'`, `urlShape() 'https://bitbucket.org/<workspace>/<repo>/pull-requests/<number>'`, `cli: null`, `serverOpensWithCredential: true`, `runnerWire: {}` (never sent: `opensOnServer` is always true), `title → null`, `readViaRunner → null`.
- REST (paths relative to `bitbucketApiBase()`, `ws`/`slug` each `encodeURIComponent`'d):
  - find: `GET /repositories/{ws}/{slug}/pullrequests?state=OPEN&q=${encodeURIComponent(`source.branch.name="${branch}"`)}` → first of `values`; update `PUT …/pullrequests/{id} { title, description }`; comment `POST …/pullrequests/{id}/comments { content: { raw: body } }`.
  - create: `POST /repositories/{ws}/{slug}/pullrequests { title, description, source: { branch: { name: branch } }, destination: { branch: { name: base } }, close_source_branch: false }` → 201 `links.html.href`.
  - read: `GET …/pullrequests/{id}`; while `OPEN`, `GET …/commit/{hash}/statuses?pagelen=100` → `values`. Before writing, check against Atlassian's REST 2.0 reference that `commit/{commit}` resolves the 12-character hash; if it does not, read `GET …/commit/{hash}` first and use its full `hash`. A failed statuses read → `ci: null`.

- [ ] **Step 1: Write the failing tests** in `bitbucket.test.ts` (`vi.stubGlobal('fetch', …)`, credentials through the real test DB):

```ts
it('a) bitbucket.org URLs are Bitbucket Cloud; userinfo, one segment and a tail are refused', () => {
    expect(providerFor('https://bitbucket.org/Acme/API.git').id).toBe('bitbucket');
    expect(providerFor('git@bitbucket.org:acme/api.git').id).toBe('bitbucket');
    expect(bitbucket.repoSlug('https://bitbucket.org/Acme/API.git')).toBe('acme/api');
    for (const bad of ['https://bitbucket.org/acme', 'https://bitbucket.org/acme/api/src/main', 'http://bitbucket.org/acme/api'])
        expect(() => bitbucket.assertRepoUrl(bad)).toThrow('Use an https:// repository URL: https://bitbucket.org/<workspace>/<repo>');
});
it('b) PR URLs parse with a tail', () => {
    expect(prProviderFor('https://bitbucket.org/acme/api/pull-requests/12/overview?tab=x')).toMatchObject({ provider: { id: 'bitbucket' }, ref: { slug: 'acme/api', path: 'acme/api', number: '12' } });
});
it('c) open POSTs the PR with Bearer to the API base and returns its html link', async () => {
    // fetch: GET find → { values: [] }; POST → 201 { id: 3, links: { html: { href: 'https://bitbucket.org/acme/api/pull-requests/3' } } }
    expect(post.url).toBe('https://api.bitbucket.org/2.0/repositories/acme/api/pullrequests');
    expect(post.headers.Authorization).toBe('Bearer ATCTT3-test');
    expect(JSON.parse(post.body)).toEqual({ title: '[T-1] x', description: 'body', source: { branch: { name: 'atlas/wf/T-1' } }, destination: { branch: { name: 'main' } }, close_source_branch: false });
    expect(result).toEqual({ opened: true, url: 'https://bitbucket.org/acme/api/pull-requests/3', alreadyExists: false });
});
it('d) an open PR on the branch is updated, not duplicated', ...);   // PUT …/pullrequests/3 { title, description }; no POST; alreadyExists true
it('e) when the update is refused (403) the description is posted as a PR comment', ...);   // POST …/3/comments { content: { raw: 'body' } }; result still alreadyExists with the URL
it('f) no credential, and a refused create, return the documented errors without the token', ...);
it('g) a Generic git credential on a bitbucket.org repo names the credential to add', async () => {
    expect(result.error).toBe('old-bb is a Generic git credential; bitbucket.org repos now need a Bitbucket Cloud access token. Add one in Admin → Service credentials and attach it on the Repos tab.');
    expect(fetchCalls).toHaveLength(0);
});
it('h) bitbucketCi folds every state; bitbucketPrRead maps every PR state', () => {
    expect(bitbucketCi([{ state: 'SUCCESSFUL', key: 'a' }, { state: 'FAILED', key: 'b', name: 'unit', description: 'exit 1' }, { state: 'STOPPED', key: 'c' }]))
        .toEqual({ state: 'failure', failing: [{ name: 'unit', detail: 'exit 1' }, { name: 'c', detail: null }] });
    expect(bitbucketCi([{ state: 'SUCCESSFUL' }, { state: 'INPROGRESS' }])?.state).toBe('pending');
    expect(bitbucketCi([{ state: 'SUCCESSFUL' }, { state: 'UNKNOWN' }])?.state).toBe('success');
    expect(bitbucketCi([])).toBeNull();
    for (const [s, out] of [['OPEN', 'open'], ['MERGED', 'merged'], ['DECLINED', 'closed'], ['SUPERSEDED', 'closed']] as const)
        expect(bitbucketPrRead({ state: s, source: { commit: { hash: 'abc123def456' } } }, null).state).toBe(out);
    expect(bitbucketPrRead({ state: 'MERGED', source: { commit: { hash: 'h' } } }, [{ state: 'FAILED' }]).ci).toBeNull();
});
it('i) ATLAS_GITHUB_HOST=bitbucket.org stops the boot', () => {
    vi.stubEnv('ATLAS_GITHUB_HOST', 'bitbucket.org');
    expect(() => assertGitHostsConfig()).toThrow('ATLAS_GITHUB_HOST and Bitbucket Cloud name the same host (bitbucket.org)');
});
// external-links.test.ts (new describe)
it('j) a Bitbucket PR is read with its repo\'s Bearer token; a failed build routes to CI follow-through; MERGED closes the Task', ...);
```

(`detail: null` above: match whatever `IExternalCiCheck.detail` is for "no detail" in `ci-routing.ts`; copy that, do not invent.)

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/git-providers src/services/external-links.test.ts`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement `bitbucket-common.ts`, `bitbucket.ts`, the registration and the boot check.
- [ ] **Step 4:** Run Step 2's command plus `src/routes/comments.test.ts src/services/ci-follow-through.test.ts`. Expected: PASS, GitHub and GitLab cases unedited.
- [ ] **Step 5:** Update docs. Commit: `feat(api): Bitbucket Cloud pull requests and build statuses over REST 2.0`.

---

### Task 4: The Bitbucket Data Center record (REST 1.0, `ATLAS_BITBUCKET_DC_HOST`)

**Files:**
- Create: `packages/api/src/services/git-providers/bitbucket-dc.ts`, `git-providers/bitbucket-dc.test.ts`
- Modify: `git-providers/index.ts` (list `bitbucketDc` only while `bitbucketDcHost()` is non-null), `git-providers/gitlab.ts` (`assertGitHostsConfig` covers the DC host), `packages/api/src/services/org-settings.ts:25` (`bitbucket_dc_host: bitbucketDcHost()`), `packages/api/src/routes/settings.test.ts` (sanctioned: the exact key list gains `'bitbucket_dc_host'`; add `expect(body.bitbucket_dc_host).toBeNull()`), `.env.example`, `.env.prod.example`, `deploy/.env.example`, `deploy/docker-compose.yml`, `deploy/docker-compose.ha.yml` (`ATLAS_BITBUCKET_DC_HOST: ${ATLAS_BITBUCKET_DC_HOST:-}` beside the GitLab line, with a one-line comment "unset = no Bitbucket Data Center")
- Docs: `.agents/api-surface.md` (services row; `GET /api/settings` gains `bitbucket_dc_host`), `.agents/architecture.md` (env list)

**Interfaces:**
- Consumes: Task 3's `bitbucket-common.ts`; 6a's `envHost`, `testApiBase`.
- Produces (`bitbucket-dc.ts`):

```ts
/** Null when ATLAS_BITBUCKET_DC_HOST is blank; else envHost('ATLAS_BITBUCKET_DC_HOST', '', 'bitbucket.example.com'). */
export function bitbucketDcHost(): string | null;
/** testApiBase('ATLAS_BITBUCKET_DC_API_BASE') ?? `https://${host}`; throws 'ATLAS_BITBUCKET_DC_HOST is not set' when there is no host. */
export function bitbucketDcApiBase(): string;
export interface DcPr { id?: unknown; version?: unknown; state?: unknown; fromRef?: { latestCommit?: unknown }; links?: { self?: { href?: unknown }[] } }
export function bitbucketDcPrRead(pr: DcPr, statuses: BbStatus[] | null): PrRead;
export const bitbucketDc: GitProvider;
```

Rules: `id 'bitbucket_dc'`, `label 'Bitbucket Data Center'`, `claims(h) = h === bitbucketDcHost()`; URL forms per Decision 10 (400 `Use an https:// repository URL: https://<host>/scm/<project>/<repo>.git`); `gitAuthHeader = (_u, t) => \`AUTHORIZATION: Bearer ${t}\``; `pr` as Cloud's except `urlShape() 'https://<host>/projects/<KEY>/repos/<repo>/pull-requests/<number>'`. `assertGitHostsConfig` refuses the DC host equal to `ATLAS_GITHUB_HOST`, `ATLAS_GITLAB_HOST` or `bitbucket.org`, with 6a's message shape `ATLAS_BITBUCKET_DC_HOST and <other> name the same host (<host>)`.
- REST (relative to `bitbucketDcApiBase()`; `R = /rest/api/1.0/projects/{enc(KEY)}/repos/{enc(repo)}`):
  - find: `GET R/pull-requests?state=OPEN&direction=OUTGOING&at=${enc('refs/heads/' + branch)}&limit=25` → first of `values`; update `PUT R/pull-requests/{id} { version, title, description }`; comment `POST R/pull-requests/{id}/comments { text: body }`.
  - create: `POST R/pull-requests { title, description, fromRef: { id: 'refs/heads/<branch>', repository: { slug, project: { key } } }, toRef: { id: 'refs/heads/<base>', repository: { slug, project: { key } } } }` → 201 `links.self[0].href`.
  - read: `GET R/pull-requests/{id}`; while `OPEN`, `GET /rest/build-status/1.0/commits/{latestCommit}?limit=100` → `values` → `bitbucketCi`.

- [ ] **Step 1: Write the failing tests** in `bitbucket-dc.test.ts` (`vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'bitbucket.example.com')` unless the case says otherwise):

```ts
it('a) unset host means no Data Center: its URLs are generic and the settings value is null', () => {
    vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', '');
    expect(bitbucketDcHost()).toBeNull();
    expect(providerFor('https://bitbucket.example.com/scm/proj/api.git').id).toBe('generic');
    expect(prUrlShapes()).not.toContain('/projects/<KEY>/');
});
it('b) clone, browse and personal URLs key the same repo as their PR URLs', () => {
    expect(bitbucketDc.repoSlug('https://bitbucket.example.com/scm/proj/api.git')).toBe('proj/api');
    expect(bitbucketDc.repoSlug('https://bitbucket.example.com/projects/PROJ/repos/api/browse')).toBe('proj/api');
    expect(bitbucketDc.repoSlug('https://bitbucket.example.com/scm/~jdoe/tools.git')).toBe('~jdoe/tools');
    expect(prProviderFor('https://bitbucket.example.com/projects/PROJ/repos/api/pull-requests/4/overview')?.ref).toEqual({ slug: 'proj/api', path: 'PROJ/api', number: '4' });
    expect(prProviderFor('https://bitbucket.example.com/users/jdoe/repos/tools/pull-requests/2')?.ref).toEqual({ slug: '~jdoe/tools', path: '~jdoe/tools', number: '2' });
});
it('c) a context path, userinfo or another host is refused with the expected shape', () => {
    for (const bad of ['https://bitbucket.example.com/bitbucket/scm/proj/api.git', 'https://u@bitbucket.example.com/scm/proj/api.git'])
        expect(() => bitbucketDc.assertRepoUrl(bad)).toThrow('Use an https:// repository URL: https://bitbucket.example.com/scm/<project>/<repo>.git');
});
it('d) open sends Bearer to the DC API root with both refs', async () => {
    expect(post.url).toBe('https://bitbucket.example.com/rest/api/1.0/projects/PROJ/repos/api/pull-requests');
    expect(post.headers.Authorization).toBe('Bearer MDM3-test');
    expect(JSON.parse(post.body).fromRef).toEqual({ id: 'refs/heads/atlas/wf/T-1', repository: { slug: 'api', project: { key: 'PROJ' } } });
});
it('e) an open PR is updated with its version; a 409 posts the description as a comment instead', ...);
it('f) read: OPEN with a FAILED build → failure naming it; DECLINED → closed with no build read', ...);
it('g) git auth for a DC credential is a Bearer extraheader', async () => {
    const auth = await buildGitAuth(dcCred.id);
    expect(readFileSync(auth!.configPath, 'utf8')).toContain('extraheader = AUTHORIZATION: Bearer MDM3-test');
});
it('h) the DC host may not equal another provider\'s host', () => {
    vi.stubEnv('ATLAS_BITBUCKET_DC_HOST', 'bitbucket.org');
    expect(() => assertGitHostsConfig()).toThrow('ATLAS_BITBUCKET_DC_HOST and Bitbucket Cloud name the same host (bitbucket.org)');
});
// external-links.test.ts
it('i) a project with GitHub, Bitbucket Cloud and DC repos reads each PR with its own credential; no DC token reaches api.bitbucket.org', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/git-providers src/services/external-links.test.ts src/services/git-credentials.test.ts`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement the record, the registry function, the boot check, `bitbucket_dc_host`, env examples and compose lines. Confirm Bearer on git over HTTPS in Atlassian's "HTTP access tokens" page for the oldest DC version the install guide names (8.x); if it is not there, stop and report (the fallback is basic auth with the token as password and a required username).
- [ ] **Step 4:** Run Step 2's command plus `src/routes/settings.test.ts`. Expected: PASS.
- [ ] **Step 5:** Update docs. Commit: `feat(api): Bitbucket Data Center pull requests and build status over REST 1.0 (ATLAS_BITBUCKET_DC_HOST)`.

---

### Task 5: Credentials and repos — a Bitbucket repo needs its edition's credential

**Files:**
- Modify: `packages/api/src/routes/projects.ts` (repos POST, both modes, and PATCH: after 6a's `assertCredentialFits`), `packages/web/src/pages/credentials/CredentialModal.tsx` (Host select options and per-provider copy, 6a Task 4), `packages/web/src/pages/credentials/CredentialsTable.tsx` (labels come from `GIT_PROVIDER_LABELS`; check only), `packages/web/src/pages/project/AddRepoDialog.tsx` and the `EditRepoDialog` in `ProjectReposCard.tsx` (credential required for a CLI-less provider; userinfo hint), `packages/web/src/utils/githubUrls.ts` (`gitProviderOf` knows both editions; Task 6 adds the PR regexes)
- Test: `packages/api/src/routes/projects.test.ts` (new cases), `CredentialModal.test.tsx`, `AddRepoDialog.test.tsx`, `ProjectReposCard.test.tsx`, `githubUrls.test.ts`
- Docs: `.agents/pages/20-credentials.md`, `.agents/pages/03-project-detail.md` (Add/Edit repo), `.agents/api-surface.md` (repos POST/PATCH 400s)

**Interfaces:**
- Consumes: `providerFor`, `pr.cli` (Task 2), `assertCredentialFits` (6a Task 4), `IOrgSettings.bitbucket_dc_host` (Task 1).
- Server rule, in `routes/projects.ts` (generic, never naming Bitbucket): `const pr = providerFor(url).pr; if (pr?.cli === null && !credentialId) throw new ApiError('validation_error', \`${p.label} repos need a ${p.label} credential: Atlas opens their pull requests on the server with it. Add one in Admin → Service credentials.\`, 400)`. On PATCH it runs when the body sets `credential_id: null` on such a repo.
- Web `gitProviderOf(url, settings: Pick<IOrgSettings, 'github_host' | 'gitlab_host' | 'bitbucket_dc_host'>)`: `bitbucket.org` → `bitbucket`; the DC host (when set) → `bitbucket_dc`; else 6a's rule.
- Copy:
  - CredentialModal Host select (add mode): `GitHub`, `GitLab`, `Bitbucket Cloud`, `Bitbucket Data Center` (rendered only when `settings.bitbucket_dc_host` is set — hidden, not greyed), `Generic git`.
    - Bitbucket Cloud: token label `Access token`, placeholder `ATCTT…`, helper `A repository, project or workspace access token with the repository:write and pullrequest:write scopes. App passwords no longer work.`
    - Bitbucket Data Center: token label `HTTP access token`, helper `An HTTP access token from <bitbucket_dc_host> (personal, project or repository) with Repository write permission.`
    - No Username field for either.
  - AddRepoDialog / EditRepoDialog, CLI-less provider: caption `Bitbucket Cloud` / `Bitbucket Data Center`; the credential select has no "None" option; with no credential of that provider: `Add a <Provider> credential in Admin → Service credentials first. Bitbucket has no CLI, so Atlas opens its pull requests with this credential.` and submit disabled.
  - Any provider, URL with userinfo: `Remove "<user>@" from the URL: Atlas signs in with the credential.` (replaces the generic invalid-URL helper for that case only).
  - AddRepoDialog helper (6a copy) becomes `HTTPS. <github_host>, <gitlab_host>, bitbucket.org[ and <bitbucket_dc_host>] get pull requests; any other host is push only.`

- [ ] **Step 1: Write the failing tests.**

```ts
// projects.test.ts
it('a) POST repos refuses a Bitbucket Cloud repo with no credential', async () => {
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Bitbucket Cloud repos need a Bitbucket Cloud credential: Atlas opens their pull requests on the server with it. Add one in Admin → Service credentials.');
});
it('b) PATCH refuses clearing the credential of a Data Center repo; a GitHub repo may still clear its own', ...);
it('h) a Bitbucket Cloud credential on a Data Center repo is refused with 6a\'s provider message', ...);
// githubUrls.test.ts
it('c) gitProviderOf: bitbucket.org is Cloud, the DC host is DC, the DC host is generic when unset', ...);
// CredentialModal.test.tsx
it('d) Bitbucket Cloud posts host bitbucket with no username field; Data Center is offered only when the host is set', ...);
// AddRepoDialog.test.tsx
it('e) a bitbucket.org URL lists only Bitbucket Cloud credentials and has no None option', ...);
it('f) with no Bitbucket credential, submit stays disabled and the line says why', ...);
it('g) https://jdoe@bitbucket.org/acme/api.git shows the remove-"jdoe@" hint', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/projects.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/credentials src/pages/project src/utils/githubUrls.test.ts`. Expected: new cases FAIL.
- [ ] **Step 3:** Implement. MUI and theme tokens only.
- [ ] **Step 4:** Run Step 2's commands and `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`. Expected: PASS, no existing assertion edited.
- [ ] **Step 5:** Update docs. Commit: `feat: Bitbucket credentials; a Bitbucket repo must carry one of its edition`.

---

### Task 6: PR links on the web and MCP; Bitbucket e2e and runner-e2e

**Files:**
- Modify: `packages/web/src/utils/githubUrls.ts` (`bitbucketPrUrlRe()`, `bitbucketDcPrUrlRe(host)`), `packages/web/src/components/AddPrLinkDialog.tsx` (accept both; error lists every configured shape), `packages/mcp/src/tools/items.ts` (`add_external_link` text), `e2e/global-setup.ts:46,305-309` (`ATLAS_BITBUCKET_API_BASE: http://127.0.0.1:6095`, `ATLAS_BITBUCKET_DC_HOST: bitbucket.e2e.test`, `ATLAS_BITBUCKET_DC_API_BASE: http://127.0.0.1:6096`), `e2e/helpers/api.ts` (`FAKE_BITBUCKET_API_PORT = 6095`, `FAKE_BITBUCKET_DC_API_PORT = 6096`), `packages/api/tests/runner-e2e/runner-process.e2e.ts` (one case)
- Create: `e2e/flows/bitbucket-delivery.spec.ts`
- Test: `githubUrls.test.ts`, `AddPrLinkDialog.test.tsx`, the MCP tool-description test if one pins the text
- Docs: `.agents/pages/07-task-detail.md` (Add PR link copy), `.agents/mcp.md` (`add_external_link`), `.agents/testing.md` (fakes 6095/6096, the three env vars)

**Interfaces:**
- Copy:
  - AddPrLinkDialog body: `Attach a pull request or merge request from a configured git host.`; error: `Enter a pull request URL — ` + the shapes joined by ` or `, one per configured provider (Bitbucket DC only when `bitbucket_dc_host` is set), using the server's `urlShape()` strings.
  - MCP `add_external_link`: `url (a pull request or merge request on one of your git hosts: GitHub …/pull/<number>, GitLab …/-/merge_requests/<number>, Bitbucket Cloud https://bitbucket.org/<workspace>/<repo>/pull-requests/<number>, Bitbucket Data Center https://<host>/projects/<KEY>/repos/<repo>/pull-requests/<number>)`.

- [ ] **Step 1: Write the failing unit tests.**

```ts
// githubUrls.test.ts
it('Bitbucket PR URLs match on bitbucket.org and on the configured DC host only', () => {
    expect(bitbucketPrUrlRe().test('https://bitbucket.org/acme/api/pull-requests/3/diff')).toBe(true);
    expect(bitbucketDcPrUrlRe('bitbucket.example.com').test('https://bitbucket.example.com/projects/PROJ/repos/api/pull-requests/4')).toBe(true);
    expect(bitbucketDcPrUrlRe('bitbucket.example.com').test('https://other.example.com/projects/PROJ/repos/api/pull-requests/4')).toBe(false);
});
// AddPrLinkDialog.test.tsx
it('accepts a Bitbucket Cloud PR URL; with no DC host the error lists no DC shape', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/utils/githubUrls.test.ts src/components/AddPrLinkDialog.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement the web, MCP and e2e-env changes. Run Step 2's command and `pnpm -F @atlas/mcp test`. Expected: PASS.
- [ ] **Step 4: e2e** `bitbucket-delivery.spec.ts` (project prefix `BBD`, cleaned up in `afterAll`), modelled on 6a's `gitlab-delivery.spec.ts`. Two `node:http` fakes record every call with its headers:
  - **6095 (Cloud):** `GET /repositories/:ws/:slug/pullrequests?state=OPEN…` → `{ values: [] }`; `POST …/pullrequests` → 201 `{ id: 1, links: { html: { href: 'https://bitbucket.org/atlas-e2e/bbc/pull-requests/1' } } }`; `GET …/pullrequests/1` → `{ state, source: { commit: { hash: 'abc123def456' } } }` (state from a variable); `GET …/commit/abc123def456/statuses` → `{ values }` from a variable.
  - **6096 (DC):** `GET /rest/api/1.0/projects/BBD/repos/bbd/pull-requests?…` → `{ values: [], isLastPage: true }`; `POST …/pull-requests` → 201 `{ id: 1, version: 0, links: { self: [{ href: 'https://bitbucket.e2e.test/projects/BBD/repos/bbd/pull-requests/1' }] } }`; `GET …/pull-requests/1` → `{ state, fromRef: { latestCommit: '<40 hex>' } }`; `GET /rest/build-status/1.0/commits/:sha` → `{ values }`.
  - **Test "Bitbucket Cloud":** add the credential **through the Credentials page** (Host `Bitbucket Cloud`, the copy above); insert a `gitFixture` clone with `git_url: 'https://bitbucket.org/atlas-e2e/bbc.git'` and that credential; queue a Task on a `raises_pr` chain workflow (AI off) → `in_review`; the fake got exactly one PR POST, `Authorization: Bearer <token>`, `source.branch.name` = the Task branch, `description` containing `## Run receipt`; the Task page's Related card shows the PR link; statuses `[{ state: 'FAILED', key: 'unit', name: 'unit' }]` + `POST …/external-links/refresh` → the card shows CI failing with `unit`; state `MERGED` + refresh → the Task is `done`.
  - **Test "Bitbucket Data Center":** credential over the API (`host: 'bitbucket_dc'`); repo `git_url: 'https://bitbucket.e2e.test/scm/bbd/bbd.git'`; the same flow against 6096, with `fromRef.id` = `refs/heads/<branch>`; a failed build status shows as CI failing; `MERGED` + refresh → `done` (DECLINED is unit-tested in Task 4 test f).
  - Run `pnpm exec playwright test e2e/flows/bitbucket-delivery.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 5: runner-e2e**, new case after 6a's GitLab case in `runner-process.e2e.ts`: "a Bitbucket Cloud Task in runner mode: the runner only pushes; the server opens the PR with the repo's credential and its merge closes the Task". An in-process `node:http` fake on `await freePort()` with `process.env.ATLAS_BITBUCKET_API_BASE` set to it (restored in `finally`); the test project's repo gets `git_url 'https://bitbucket.org/atlas-e2e-fake/repo.git'` and a `bitbucket` credential (both restored in `finally`, as 6a's GitLab case does). Assert: the Task is `in_review` with link `https://bitbucket.org/atlas-e2e-fake/repo/pull-requests/1`; the fake's POST description carries `## Run receipt`; the runner log has a `git.op push` job and **no** `openPr` and no `local.rpc` (`a.proc.count(/openPr/) === 0`); fake state `MERGED` + one `syncReviewedTaskPrs()` → `done`. Run `pnpm -F @atlas/api test:runner-e2e`. Expected: every case passes.
- [ ] **Step 6:** Update docs. Commit: `feat(web): Bitbucket PR links; Bitbucket Cloud and Data Center delivery e2e`.

---

### Task 7: ADR 0042 amendment, guides, release-readiness rows and the wave gate

**Files:**
- Modify: `docs/adr/0042-git-providers.md` (new section), `docs/adr/README.md` (0042 row: "amended: Bitbucket"), `docs/guide/install.md` (env row `ATLAS_BITBUCKET_DC_HOST`; new section **Bitbucket** after 6a's **GitLab**), `docs/guide/pilot-checklist.md` (rows in 6a's `P3b`), `.agents/functional-checklist.md` (golden-path row), `.agents/release-readiness.md` (section 6 row, E3 text, "The last 5%", "Last run")

- [ ] **Step 1: ADR 0042, section "Amendment: Bitbucket Cloud and Data Center (Wave 6b)"**, dated. Context: spec Wave 6b; no Bitbucket CLI exists. Decision: Decisions 1–12 of this plan, and the four interface changes of Decision 4 by name, stating that Data Center's Bearer git auth and both editions' missing CLI were absorbed by the interface and no caller branches on a Bitbucket id (the spec's condition). Consequences: Bitbucket repos always need a server credential; in runner mode the runner still needs its own git credentials for the host (it pushes); one DC host per install, no context path; DC unset = DC URLs are generic; `bitbucket.org` repos from a 6a install change provider by derivation (Decision 11); runner protocol unchanged.
- [ ] **Step 2: Install guide.** Bitbucket Cloud: create a repository (or project/workspace) access token with `repository:write` + `pullrequest:write`, add it under **Admin → Service credentials** as Bitbucket Cloud, attach it to the repo; app passwords no longer work. Upgrading from a release where `bitbucket.org` repos were push only: add that token and attach it (Decision 11 message). Data Center: set `ATLAS_BITBUCKET_DC_HOST` (bare host, optional port; it must differ from the GitHub and GitLab hosts) before boot; create an HTTP access token with Repository write; add it as Bitbucket Data Center. Runner mode, both editions: each runner needs git credentials for the host in its own credential helper (Atlas never sends the server token to a runner).
- [ ] **Step 3: Pilot checklist** rows in `P3b`, same three columns:
  - Bitbucket Cloud: add a repository access token and a repo; run a Task in local and in runner mode. Pass: a PR with the run receipt; a failed build status names its key; merging moves the Task to `done` within one scheduler tick; a continued run updates the same PR. Send: the server log's Bitbucket status line and the error text.
  - Bitbucket Data Center: set `ATLAS_BITBUCKET_DC_HOST`, add an HTTP access token and a `/scm/` repo; same run. Pass: as Cloud, plus the server clone and push work with the Bearer token. Send: the DC version, and the push or REST error.
- [ ] **Step 4: Functional checklist**, golden path, new row after 6a's `G9b`: `G9c | A Task on Bitbucket Cloud, and one on Bitbucket Data Center | member | each ends in a PR the server opened with the repo's credential (the runner only pushes) whose state Atlas follows: a failed build status → CI follow-through; merged → done | bitbucket.test.ts, bitbucket-dc.test.ts, external-links.test.ts, runner-process.e2e.ts (Bitbucket case), e2e/flows/bitbucket-delivery.spec.ts`. Add `Bitbucket Cloud (real workspace)` and `Bitbucket Data Center` to "Not testable in-house".
- [ ] **Step 5: Release readiness.** Section 6 row **Bitbucket Cloud and Data Center pull requests (ADR 0042 amendment)** — automated: the tests in G9c; by hand: a real `bitbucket.org` repo with an access token and a real DC (8.x or later) with an HTTP access token, one PR merged and one failed build followed on each. E3 text adds "a Bitbucket Task in runner mode (runner pushes, server opens the PR)". "The last 5%" adds real Bitbucket Cloud and Data Center.
- [ ] **Step 6: Wave gate.** On the branch: `pnpm -r typecheck && pnpm typecheck:e2e && pnpm -r lint && pnpm lint:knip`, then every gate in `.agents/release-readiness.md` once, in order (U1–U5 with their own test DB, B1–B2, `pnpm e2e` alone on the machine, `pnpm -F @atlas/api test:runner-e2e`, `scripts/docker-drill.sh` with `ATLAS_BITBUCKET_DC_HOST` unset). Expected: all green. Fill the "Last run" table with the real numbers.
- [ ] **Step 7:** Commit: `docs: ADR 0042 Bitbucket amendment, Bitbucket install guide, release-readiness rows`.
