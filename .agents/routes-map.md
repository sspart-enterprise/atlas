# Routes Map

One row per web route. Cross-link to `pages/*.md` for detail. Sources: `packages/web/src/App.tsx:98-272`, `packages/web/src/components/Sidenav.tsx:24-69`.

---

## Top-level routes

| Route | Page component | Key hooks | Main API endpoints | Modals / drawers | Coming-soon items |
|---|---|---|---|---|---|
| `/setup` | `Setup` (outside the shell; 5-step Stepper) | `useCompleteSetup`, `useNavigate`, `useLocation` (`#token=` prefill) | `POST /setup` (`license?` from step 3) | — | — Doc: [`pages/37-setup.md`](pages/37-setup.md) |
| `/login` | `Login` (outside the shell) | `useSetupStatus`, `useAuthConfig`, `useLogin`, `useSearchParams` | `GET /setup/status`, `GET /auth/config`, `POST /auth/login`, link to `GET /auth/oidc/start` or `GET /auth/saml/start` | — | — Doc: [`pages/38-login.md`](pages/38-login.md) |
| `/` | `Dashboard` | `useSettings`, `useProjects`, `useDashboard`, `useAgentSummaries`, `useActiveRuns` | `GET /projects`, `GET /dashboard`, `GET /agents?view=summary`, `GET /run?status=queued,in_progress` | `NewProjectModal` (from empty state) | â€” |
| `/projects` | `Projects` | `useProjects`, `useProjectsPaged`, `useAllRepos`, `useTasks`, `useAgents`, `useSettings` | `GET /projects`, `GET /projects/paged`, `GET /repos`, `GET /tasks`, `GET /agents?view=summary` | `NewProjectModal`, `DeleteProjectModal` | Reclone / reveal moved to Project Detail's Repos tab (ADR 0018) |
| `/projects/:id` | `ProjectDetail` (8 tabs: Overview, Tasks, Guard-rails, Repos, Trackers (`?tab=jira`, admins: GitHub Issues, GitLab Issues, Linear, Asana, Azure DevOps and Jira cards; members: the Jira card, and the Linear and Azure DevOps cards when the project has personal sources, each with My query only), Setup (admins), Members, History) | `useProject`, `useIssues({projectId})`, `useProjectCounts`, `useAgents`, `useSettings`, `useProjectEnv`, `useSaveProjectEnv`, `useProjectRepos`, `useCloneProjectRepo`, `useConnectProjectRepo`, `useUpdateProjectRepo`, `useRemoveProjectRepo`, `useCloneJob`, `useCredentials`, `useWorkflows` + `useUpdateProject` (Setup tab `DefaultWorkflowCard`), `githubIssueHooks` / `gitlabIssueHooks` (`issueSourceHooks`) | `GET /projects/:id`, `PATCH /projects/:id` (`default_workflow_id`), `GET /workflows`, `GET /issues/tree?project_id=…`, `GET /counts/project/:id`, `GET /run?project_id=…`, `GET/PUT /projects/:id/env`, `GET/PUT /projects/:id/repos/:repoId/env` (Setup tab per-repo Secrets), `GET/POST /projects/:id/repos`, `PATCH/DELETE /projects/:id/repos/:repoId`, `GET/POST /projects/:id/github-issue-sources`, `PATCH/DELETE /projects/:id/github-issue-sources/:sourceId`, `POST /projects/:id/github-issues-sync`, the same under `gitlab-issue-sources` / `gitlab-issues-sync`; Linear (`/linear/connection`, `linear-*`), Asana (`/asana/connection`, `asana-projects`, `asana-projects/:gid/sections`, `asana-sources`, `asana-sync`) and Azure DevOps (`/azdo/connection`, `azdo-projects`, `azdo-areas`, `azdo-states`, `azdo-sources`, `azdo-sync`) from their lazy cards | `DeleteProjectModal`, `ProjectEnvSecretsModal`, `AddRepoDialog`, `EditRepoDialog`, remove-repo `ConfirmActionModal` | — |
| `/projects/:id/guard-rails` (alias: `/projects/:id/guardrails`) | `ProjectGuardrails` (redirects to `/projects/:id?tab=guardrails`) | `useProjectGuardrails`, `useCreateProjectGuardrail`, `useToggleProjectGuardrail` | `GET/POST/PATCH /projects/:projectId/guardrails`, `PATCH â€¦/toggle` | `AddRuleDialog` | â€” |
| `/tasks` | `Tasks` | `useTasks`, `useTaskStats`, `useTransitionTask`, `useProjects`, `useAgents`, `useSettings`, `useWorkflows` (only while Tasks are selected), `useQueueItems` | `GET /tasks`, `GET /tasks/stats`, `PATCH /tasks/:id/status` (Kanban), `GET /workflows?project_id=`, `POST /workflows/:id/queue` | — | — |
| `/tasks/new` | `TaskNew` | `useCreateTask`, `useTransitionTask`, `useProjects`, `useProjectRepos`, `useWorkflows`, `useAgents`, `useSettings`, `useDraftGuard` | `GET /projects/:id/repos`, `GET /workflows`, `POST /tasks` (`workflow_id` on Submit), `PATCH /tasks/:id/status` (Submit with no workflow) | — | — |
| `/tasks/:id` | `TaskDetail` | `useTaskFull`, `useTransitionTask`, `useAssignTask`, `useUpdateTask`, `useDeleteTask`, `useCreateSubTask`, `useItemAgentRuns`, `useProjectLabels`, `useProjectRepos` (rail Repos row); rail `ItemWorkflowPanel` (`useWorkflows`, `useItemWorkflowRuns`, `useSetItemWorkflow`, `useStartWorkflowRun`) | `GET /tasks/:id/full`, `PATCH /tasks/:id` (incl. `repo_ids`) + `/{status,assign}`, `DELETE /tasks/:id`, `POST /tasks/:id/sub-tasks`, `GET /projects/:id/repos`, `PUT /items/:id/workflow`, `GET /items/:id/workflow-runs`, `POST /workflows/:id/runs` | `LinkPickerDialog`, `ConfirmDeleteModal`, inline Add sub-task form | — |
| `/sub-tasks/:id` | `SubTaskDetail` | `useSubTaskFull`, `useDeleteSubTask`, `useItemAgentRuns`, `useProjectLabels` | `GET /sub-tasks/:id/full`, `PATCH /sub-tasks/:id` + `/{status,assign}`, `DELETE /sub-tasks/:id`, `POST /tasks/:taskId/sub-tasks` (Clone) | `LinkPickerDialog` (tested_by picker restricted to the same Task), `ConfirmDeleteModal` | — |
| `/queue` | `Queue` | `useWorkflowQueue`, `useProjects`, `useAgents`, `useUpdateWorkflow`, `useStartWorkflowRun`, `useSetItemWorkflow` | `GET /workflow-queue?project_id=`, `PATCH /workflows/:id`, `POST /workflows/:id/runs`, `PUT /items/:id/workflow` | — | — |
| `/search` | `Search` | `useSearch`, `useTranscriptSearch`, `useAgentsWithPrompts`, `useProjects`, `useSettings`, `useProjectLabels` | `GET /search?q=&type=&project_id=&status=&updated=&labels=` (server-side Postgres FTS; `type` is `task` / `sub_task`), `GET /search/transcripts?q=&kind=` (Agent run and Terminal session hits) | — | — |
| `/workflows` | `Workflows` | `useWorkflows`, `useProjects`, `useWorkflowTemplates`, `useCreateWorkflow`, `useCreateWorkflowFromTemplate`, `useImportWorkflow`, `useAgents` | `GET /workflows`, `GET /workflows/templates`, `POST /workflows`, `POST /workflows/from-template`, `POST /workflows/import` | `NewWorkflowDialog`, `ImportWorkflowDialog` | Doc: [`pages/33-workflows.md`](pages/33-workflows.md) |
| `/workflows/:id` | `WorkflowBuilder` (2 tabs: Builder, Runs) | `useWorkflow`, `useWorkflows`, `useUpdateWorkflow`, `useDeleteWorkflow`, `useStartWorkflowRun`, `useWorkflowRuns`, `useAgents`, `useProjects`, `useIssues`, `useDraftGuard` | `GET/PATCH/DELETE /workflows/:id`, `GET /workflows`, `GET/POST /workflows/:id/runs`, `GET /workflows/:id/export` (Export link), `POST /workflows/:id/publish` (Publish), `GET /issues/tree?project_id=` | `RunWorkflowDialog` (ready Tasks), delete `ConfirmActionModal` | Lazy `@xyflow/react` canvas. Doc: [`pages/34-workflow-detail.md`](pages/34-workflow-detail.md) |
| `/workflows/:id/runs/:runId` | `WorkflowRunDetail` | `useWorkflowRun`, `useStopWorkflowRun`, `useResumeWorkflowRun`, `useWorkflows`, `useAgents`, `useIssues` | `GET /workflow-runs/:id`, `GET /workflow-runs/:id/{gate-results,diff,diff/file}`, `POST /workflow-runs/:id/{stop,resume}` | — | Changes section reviews the run's code per repo; lists a Task run's sub-task runs; a sub-task run links back to its Task run. Doc: [`pages/35-workflow-run.md`](pages/35-workflow-run.md) |
| `/agents` | `Agents` | `useAgentsWithPrompts`, `useUpdateAgent`, `useAgentFavorites`, `useQuery(['runs','agents-page'])` | `GET /agents`, `GET /run?limit=500`, `GET /cli/availability`, `POST /agents`, `PATCH /agents/:id`, `DELETE /agents/:id`, `POST /agents/:id/duplicate` | `DuplicateAgentModal`, Add-Agent dialog | â€” |
| `/agents/:id` | `AgentDetail` (6 tabs: Overview, Prompt, **Tests**, **Performance**, Runs, Memory — Handoffs was removed by ADR 0014, Test Run by the agent-qualification work) | `useAgent`, `useUpdateAgent`, `useAgentMemory`, `useSetAgentMemory`, `useRegenerateAgentMemory`, `useAgentTests`, `useAgentTestRuns`, `useAgentCostEstimate`, `useQuery(['runs', agentId])`, plus per-tab hooks | `GET /agents/:id`, `PATCH /agents/:id`, `GET/PUT /agents/:id/memory`, `POST /agents/:id/memory/regenerate`, `GET/POST /agents/:id/tests`, `GET /agents/:id/cost-estimate`, `GET /agents/:id/performance`, `GET /agent-tests/:testId/batches`, `POST /agent-tests/:testId/run`, `DELETE /agent-tests/:testId`, `GET /agents/:id/runs`, `GET /cli/availability`, `POST /run` (Run now dialog) | `DuplicateAgentModal`, `RunNowDialog`, `GlyphPickerModal` | — |
| `/agents/performance` | `FleetPerformance` (window toggle 30/90 days in `?days=`) | `useFleetPerformance`, `useSearchParams`, `useNavigate`, `useEvalScorecards`, `useEvalScorecard` (lazy `GoldenSetSection`) | `GET /agents/performance?days=`, `GET /evals/scorecards`, `GET /evals/scorecards/:id` | — | — Doc: [`pages/36-fleet-performance.md`](pages/36-fleet-performance.md). Linked from the Agents header; no sidenav entry (Agents stays highlighted by prefix). Row click → `/agents/:id?tab=performance`. |
| `/agents/:id/runs/:runId` | `AgentRunDetail` | `useAgent`, `useAgentRun`, `useMutation(api.run.trigger)` | `GET /agents/:id`, `GET /run/:runId`, `POST /run` (Re-run with same inputs) | â€” | â€” |
| `/agents/marketplace` | `Marketplace` (2 tabs: Agents, Workflows) | `useQuery(['marketplace','list',q,category])`, `useTabParam`, `useWorkflowTemplates`, `usePublishedWorkflows`, `useMarketplaceCatalog`, `useNavigate`, `useToast` | `GET /api/marketplace/agents?q&category&limit` (via `api.marketplace.list`), `POST /api/marketplace/agents/:id/install` (bulk, via `runBulkInstall`), `GET /api/marketplace/agents/:id` + `GET /agents?view=summary` (paired-agent hint for the selection), `GET /api/workflows/templates` + `GET /api/marketplace/workflows` (Workflows tab: Starter workflows, Published by you) | `BulkInstallBar` (sticky) | Doc: [`pages/27-marketplace.md`](pages/27-marketplace.md). Bulk install reports the failing ids + server reason and STAYS on the page with them selected; only a clean sweep navigates to `/agents`. |
| `/agents/marketplace/:id` | `MarketplaceAgentDetail` | `useQuery(['marketplace','agent',id])`, `useQuery(['marketplace','list'])`, `useQueryClient`, `useToast`, `useNavigate` | `GET /marketplace/:id` (via `api.marketplace.get`), `GET /marketplace?limit=100`, `POST /marketplace/:id/install`, `GET /marketplace/:id/export.zip`, `GET /cli/availability`, `GET /agents?view=summary` | `AddFromMarketplaceModal` | Doc: [`pages/28-marketplace-detail.md`](pages/28-marketplace-detail.md) |
| `/agents/marketplace/workflows/:templateId` | `MarketplaceWorkflowDetail` | `useWorkflowTemplates`, `useAgents`, `useMarketplaceCatalog`; dialog `useProjects`, `useCreateWorkflowFromTemplate` | `GET /workflows/templates`, `GET /agents?view=summary`, `GET /marketplace/agents?limit=100`, `GET /workflows/templates/:id/export` (link), `POST /workflows/from-template` | `NewWorkflowDialog` (template pre-selected) | Lazy read-only canvas preview (`WorkflowGraphPreview`). Doc: [`pages/28a-marketplace-workflow-detail.md`](pages/28a-marketplace-workflow-detail.md) |
| `/agents/marketplace/workflows/published/:publishedId` | `MarketplaceWorkflowDetail` | `usePublishedWorkflow`, `useUnpublishWorkflow`, `useAgents`, `useMarketplaceCatalog`; dialog `useProjects`, `useImportPublishedWorkflow` | `GET /marketplace/workflows/:id`, `GET /agents?view=summary`, `GET /marketplace/agents?limit=100`, `GET /marketplace/workflows/:id/export` (link), `POST /marketplace/workflows/:id/use`, `DELETE /marketplace/workflows/:id` | `UsePublishedWorkflowDialog` (project picker), `ConfirmActionModal` (Unpublish) | A workflow you published from a builder. Same page as the starter route. Doc: [`pages/28a-marketplace-workflow-detail.md`](pages/28a-marketplace-workflow-detail.md) |
| `/agents/mcp-tools` | `McpTools` | `useQuery(['tool-catalog'])` | `GET /tool-catalog` (via `api.toolCatalog.get`) | â€” | Doc: [`pages/29-mcp-tools.md`](pages/29-mcp-tools.md) |
| `/analytics?tab&window` | `Analytics` (+ lazy `analytics/{Overview,Delivery,Workflows,Spend}Tab`) | `useAnalyticsSpend` / `useAnalyticsDelivery` / `useAnalyticsWorkflows` (`hooks/useAnalytics.ts`; each tab calls only its own) | `GET /analytics?tz&window`, `GET /analytics/delivery?tz&window`, `GET /analytics/workflows?tz&window` (via `api.analytics.get` / `.delivery` / `.workflows`) | — | Doc: [`pages/30-analytics.md`](pages/30-analytics.md) |
| `/analytics/project/:projectId` | `AnalyticsProject` | `useQuery(['analytics-project', projectId])`, `useQuery(['analytics-project-tasks', …])` | `GET /analytics/project/:projectId`, `GET /analytics/project/:projectId/tasks?page&limit` (via `api.analytics.project` / `api.analytics.projectTasks`) | — | Doc: [`pages/31-analytics-project.md`](pages/31-analytics-project.md) |
| `/analytics/task/:taskId` | `AnalyticsTask` | `useQuery(['analytics-task', taskId])`, `useQuery(['analytics-task-children', …])` | `GET /analytics/task/:taskId`, `GET /analytics/task/:taskId/children?page&limit&type` (via `api.analytics.task` / `api.analytics.taskChildren`) | — | Doc: [`pages/32-analytics-task.md`](pages/32-analytics-task.md) |
| `/notifications` | `Notifications` (2 tabs: external notification, InApp) | `useNotifications`, `useMarkAllRead`, `useResendNotification`, `useCancelNotification`, `useAgents`, `useNow` | `GET /notifications`, `POST /notifications/:id/{resend,cancel}`, `POST /notifications/mark-all-read`, `GET /me/preferences`, `POST /me/preferences/notify-test` | â€” | â€” |
| `/guardrails` | `Guardrails` | `useGuardrails`, `useCreateGuardrail`, `useUpdateGuardrail`, `useDeleteGuardrail`, `useSaveGuardrails`, `useNow` | `GET/POST/PATCH/DELETE /guardrails`, `POST /guardrails/save` | `GuardrailModal` | Discard button only clears session dirty counter, doesn't roll back edits |
| `/settings` | `Settings`, titled **Preferences** (4 personal tabs: Profile, Notifications, Connections, Jira; old `?tab=secrets\|models` redirect to `/admin/<tab>`, `?tab=help` to `/about`; `/admin/jira` redirects to `?tab=jira`) | `useSettings`, `useCurrentUser`, `usePreferences`, `useUpdatePreferences`, `useJiraConfig`, `useUpdateJiraConfig`, `useTestJira`, `useSyncJira`, `useRevealJiraToken`, `useDisconnectJira`, `useConnections`, `useDisconnect` | `GET /settings`, `GET/PATCH /me/preferences`, `POST /me/preferences/{notify-test,reveal-token,reveal-webhook}`, `GET/PUT/DELETE /me/jira`, `POST /me/jira/{test,sync,reveal-token}`, `GET /me/connections`, `DELETE /me/connections/:provider`, `GET /me/connections/:provider/start` (navigation) | — | Doc: [`pages/19-settings.md`](pages/19-settings.md). Sidenav → Preferences; user menu → Preferences. |
| `/about` | `About`, titled **Help & About** (everyone) — server version, commit, build date, database schema, runner protocol, Node; docs, source, Get started checklist, Report a bug, credits | `useAbout` | `GET /about` | — | Doc: [`pages/48-about.md`](pages/48-about.md). Sidenav → Help & About (last row) → Release info. |
| `/admin` | `AdminLayout` (org admins; members get Not found) — the Admin hub: page header + section tab row above an `<Outlet/>` that renders every `/admin/*` page below; the index redirects to `/admin/org` | — | — | — | Doc: [`pages/47-admin-hub.md`](pages/47-admin-hub.md). Sidenav → Admin. |
| `/admin/secrets`, `/admin/models` | `AdminSettings section=…` (org admins; members get Not found) — Shared secrets, Model registry (moved out of Settings) | `useEnvironmentSecrets`, `useSaveEnvironmentSecrets`, `useCliModels`, `useCreateCliModel`, `useRemoveCliModel` | `GET/PUT /environment-secrets`, `GET/POST/DELETE /cli-models` | `ConfirmRemoveModelDialog` | Doc: [`pages/45-admin-org-settings.md`](pages/45-admin-org-settings.md). Sidenav → Admin → hub → Shared secrets / Model registry. |
| `/admin/org` | `AdminOrg` (org admins; members get Not found) — Org settings: organisation name + scheduling timezone (no licence/SSO, they have their own pages) | `useCurrentUser`, `useSettings`, `useUpdateOrgSettings` | `GET /settings`, `PATCH /settings` | — | Doc: [`pages/45-admin-org-settings.md`](pages/45-admin-org-settings.md). Sidenav → Admin → hub → Org settings. |
| `/admin/license` | `AdminLicense` (org admins; members get Not found) | `useCurrentUser`, `useLicenseStatus`, `useUploadLicense` | `GET /license`, `PUT /admin/license`, link to `GET /admin/license/usage-report` | — | — Doc: [`pages/39-admin-license.md`](pages/39-admin-license.md). Sidenav → Admin → hub → License. |
| `/admin/sso` | `AdminSso` (org admins; members get Not found) | `useCurrentUser`, `useSettings`, `useUpdateSso`, `useScimTokens`, `useCreateScimToken`, `useRevokeScimToken` | `GET /settings`, `PUT /admin/sso`, `GET/POST /admin/scim-tokens`, `DELETE /admin/scim-tokens/:id` | `ScimTokens` new-token dialog, `ConfirmActionModal` (revoke) | Doc: [`pages/44-admin-sso.md`](pages/44-admin-sso.md). Sidenav → Admin → hub → SSO. |
| `/admin/email` | `AdminEmail` (org admins; members get Not found) | `useCurrentUser`, `useEmailSettings`, `useUpdateEmailSettings`, `useSendTestEmail` | `GET/PUT /admin/email`, `POST /admin/email/test` | — | Doc: [`pages/50-admin-email.md`](pages/50-admin-email.md). Sidenav → Admin → hub → Email. |
| `/admin/oauth-apps` | `AdminOAuthApps` (org admins; members get Not found) | `useCurrentUser`, `useOAuthApps`, `useUpdateOAuthApps` | `GET/PUT /admin/oauth-apps` | — | Doc: [`pages/53-admin-oauth-apps.md`](pages/53-admin-oauth-apps.md). Sidenav → Admin → hub → OAuth apps. ADR 0057. |
| `/admin/config-repo` | `AdminConfigRepo` (org admins; members get Not found) | `useCurrentUser`, `useCredentials`, `useConfigRepo`, `useUpdateConfigRepo`, `useBackupConfigRepo`, `useRestoreConfigRepo` | `GET/PUT /admin/config-repo`, `POST /admin/config-repo/backup`, `POST /admin/config-repo/restore` | — | Doc: [`pages/52-admin-config-repo.md`](pages/52-admin-config-repo.md). Sidenav → Admin → hub → Config repo. |
| `/admin/assistant` | `AdminAssistant` (org admins; members get Not found) | `useCurrentUser`, `useAssistantSettings`, `useSaveAssistantSettings`, `useClearAssistantKey`, `useTestAssistant` | `GET/PUT/DELETE /admin/assistant`, `POST /admin/assistant/test` | — | ADR 0050. Sidenav → Admin → hub → AI Assistant. |
| `/admin/users` | `AdminUsers` (org admins; members get Not found) | `useCurrentUser`, `useAdminUsers`, `useCreateUser`, `useUpdateUser`, `useLicenseStatus` | `GET /admin/users`, `POST /admin/users`, `PATCH /admin/users/:id`, `GET /license` | `AddUserDialog` | Doc: [`pages/40-admin-users.md`](pages/40-admin-users.md) |
| `/admin/teams` | `AdminTeams` (org admins; members get Not found) | `useCurrentUser`, `useAdminTeams`, `useAdminUsers`, `useCreateTeam`, `useUpdateTeam`, `useDeleteTeam`, `useSetTeamMember`, `useRemoveTeamMember` | `GET /admin/teams`, `GET /admin/users`, `POST /admin/teams`, `PATCH/DELETE /admin/teams/:id`, `PUT/DELETE /admin/teams/:id/members/:userId` | `TeamNameDialog` (create / edit: name + IdP group), `ConfirmActionModal` (delete) | Doc: [`pages/46-admin-teams.md`](pages/46-admin-teams.md). Sidenav → Admin → hub → Teams. |
| `/admin/budgets` | `AdminBudgets` (org admins; members get Not found) | `useCurrentUser`, `useBudgets`, `useSetBudget`, `useProjects`, `useAdminUsers` | `GET /budgets`, `PUT /budgets`, `GET /projects`, `GET /admin/users` | `BudgetDialog` (add / edit, lazy) | Doc: [`pages/49-admin-budgets.md`](pages/49-admin-budgets.md). Sidenav → Admin → hub → Budgets. |
| `/admin/audit` | `AdminAudit` (org admins; members get Not found) | `useCurrentUser`, `useAuditLog`, `useAdminUsers`, `useLogSinks` | `GET /admin/audit?action&before`, `GET /admin/users`, `/admin/log-sinks` (list, create, PATCH/DELETE `:id`, `:id/test`, `:id/dead-letters` GET/POST) | — | Doc: [`pages/41-admin-audit.md`](pages/41-admin-audit.md) |
| `/runners` | `Runners` (My runners) | `useCurrentUser`, `useRunners('mine')`, `useRevokeRunner` | `GET /runners` (10 s poll), `DELETE /runners/:id` | — | Doc: [`pages/42-runners.md`](pages/42-runners.md) |
| `/admin/runners` | `Runners scope="all"` (org admins; members get Not found) | `useRunners('all')`, `useRevokeRunner`, `useUpdateRunner` | `GET /admin/runners`, `PATCH /admin/runners/:id`, `DELETE /runners/:id` | `EditRunnerDialog` (in `Runners.tsx`) | Doc: [`pages/42-runners.md`](pages/42-runners.md) |
| `/runners/connect` | `RunnerConnect` | `useRunnerConnectRequest`, `useApproveRunner`, `useRunners('all')` (Shared runner ticked) | `GET /runners/connect-requests/:code`, `POST /runners/approve` (`shared`, `labels` for org admins), `GET /admin/runners` | — | Doc: [`pages/43-runner-connect.md`](pages/43-runner-connect.md) |
| `/runners/:id` | `RunnerDetail` (lazy; owner or org admin, else Not found) | `useCurrentUser`, `useRunner` (5 s poll during a re-check, else 10 s), `useUpdateOwnRunnerLabels`, `useProbeRunner` (`hooks/useRunnerDetail.ts`) | `GET /runners/:id`, `PATCH /runners/:id` (labels, owner), `POST /runners/:id/probe` | — | Doc: [`pages/51-runner-detail.md`](pages/51-runner-detail.md) |
| `/admin/credentials` | `Credentials`, titled **Service credentials** (org admins; members get Not found; `/settings/credentials` redirects here) | `useCredentials`, `useMutation(deleteCredential)` | `GET/POST/PATCH/DELETE /credentials` | `CredentialModal` (3-view: kind picker â†’ form â†’ saved), Delete confirm dialog, `CredentialRowMenu` | The kind picker offers PAT and GitHub App. *(corrected 2026-09-22 — "Check expiries", "Verify now" and the App password radio do not exist.)* |
| `/reminders` | `Reminders` | `useReminders`, `useCreateReminder`, `useCancelReminder`, `useToast` | `GET /reminders`, `POST /reminders`, `DELETE /reminders/:id` | `NewReminderModal`, cancel-confirm `Dialog` | â€” |
| `/scratch-pad` | `ScratchPad` | `useScratchPadList`, `useCreateScratchPad`, `useUpdateScratchPad`, `useDeleteScratchPad`, `useToast` | `GET /scratch-pad`, `POST /scratch-pad`, `PATCH /scratch-pad/:id`, `DELETE /scratch-pad/:id` | `ScratchPadEditor` (markdown editor modal) | â€” |
| `/chat` | `Chat` | `useAssistantSettings`, `useConversations`, `useConversation` (SSE `chat_*`), `useCreateConversation`, `useDeleteConversation`, `useSendChatMessage`, `useDecideApproval` | `GET /admin/assistant`, `GET/POST /chat/conversations`, `GET/DELETE /chat/conversations/:id`, `POST /chat/conversations/:id/messages`, `POST /chat/approvals/:id` | `MarkdownBody` | ADR 0050. Not set up → empty state (admins get a link to `/admin/assistant`). |
| `/terminal` | `Terminal` | `useCliSessions`, `useProjects`, `useCreateCliSession` (via dialog), `useToast` | `GET /cli/sessions`, `POST /cli/sessions` | `StartSessionDialog` | Multi-pane workspace entry (`/terminal/layout`); transcript history link on closed/errored cards (`/terminal/:id/history`) |
| `/terminal/standalone` | `TerminalStandalone` | `useCliSessions({standalone:true})`, `useCredentials`, `useCreateStandaloneCliSession` (via dialog), `useToast` | `GET /cli/sessions?standalone=true`, `POST /cli/sessions/standalone`, `GET /runners/:id/fs` (via `FolderPicker`, runner mode) | `StartStandaloneSessionDialog`, `ConfirmActionModal` (Stop, via `TerminalSessionControls`) | Declared BEFORE `/terminal/:id` in `App.tsx` or the param route swallows "standalone" as an id |
| `/terminal/layout` | `TerminalLayout` | `useCliSessions`, `useSearchParams`, `useToast`, `useNavigate` | `GET /cli/sessions`, `POST /cli/sessions` (via dialog), WS `/api/cli/sessions/:id/stream` (per pane) | `StartSessionDialog`, `StopSessionModal` (via `TerminalSessionControls`) | â€” |
| `/terminal/:id` | `TerminalSession` | `useCliSession(id)`, `usePauseCliSession`, `useResumeCliSession`, `useCliSessionDiff`, `useCliSessionFilePatch`, `useNavigate` (Pause/Resume/Stop now via `TerminalSessionControls`) | `GET /cli/sessions/:id`, `POST /cli/sessions/:id/{pause,resume,preflight-stop,stop}`, `GET /cli/sessions/:id/diff`, `GET /cli/sessions/:id/diff/file`, WS `/api/cli/sessions/:id/stream` | `StopSessionModal` (via `TerminalSessionControls`; diff panel lazy-loaded) | â€” |
| `/terminal/:id/history` | `TerminalHistory` | `useCliSession(id)`, `useCliSessionTranscript(id, status)` | `GET /cli/sessions/:id`, `GET /cli/sessions/:id/transcript` | â€” | â€” |

---

## Global app-shell GETs (every page)

These fire from `AppShell` / `Sidenav` / `Topbar` / `ReportBugLink` regardless of which page is mounted. They are intentionally NOT listed in the per-page "Main API endpoints" column because they're not page-specific. Captured here so the routes-map can be diffed against actual network captures without flagging them as drift.

| Endpoint | Origin | Caching |
|---|---|---|
| `GET /api/setup/status`, `GET /api/auth/me` | `AuthGate` — every shell route; `useCurrentUser()` (Sidenav `UserMenu`, owner/assignee chips, Settings) | `staleTime: Infinity`; a 401 from `/auth/me` redirects to `/login` |
| `GET /api/license` | `useLicenseStatus()` via `LicenseBanner` (above `main`, under the Topbar / mobile app bar) | `staleTime: 5 min` |
| `GET /api/me/preferences` | `usePreferences()` — Topbar notifications pill, Notifications page, Reminders (timezone) | default (30 s) |
| `GET /api/settings` | `useSettings()` — org settings (`ai_enabled`, `org_name`) for Topbar / Settings | `staleTime: Infinity`, `refetchOnMount: false`, `refetchOnWindowFocus: true` |
| `GET /api/counts` | `useSidenavCounts()` â€” Sidenav badges Counts ALL agents since 2026-09-12 (was `status='active'`, which disagreed with both `/agents` and `/queue`). | `staleTime: Infinity`, `refetchOnMount: false`, SSE-invalidated |
| `GET /api/run?limit=500` | `useActiveRuns()` via `HeaderMascot` (Topbar) | `staleTime: 30_000`, `refetchOnMount: false` (post-2026-06-09 B2 fix), SSE-invalidated |

---

## Sidenav structure

Source: `packages/web/src/components/Sidenav.tsx:24-69`. Counts via `useSidenavCounts()` â†’ `GET /counts`.

```
WORKSPACE
  Dashboard           /              (no count)
  Scratch Pad         /scratch-pad
  Chat                /chat
  Projects (N)        /projects
  Tasks (N)           /tasks
  Queue (N)           /queue
  Terminal            /terminal
  Standalone          /terminal/standalone
  Search              /search
  Analytics           /analytics

AGENTS
  Workflows          /workflows
  Agents (N)         /agents
  Marketplace        /agents/marketplace
  MCP Tools          /agents/mcp-tools

ALERTS & ADMIN
  Notifications (N Â· unread dot)   /notifications
  Reminders           /reminders
  My runners          /runners
  Guard-rails         /guardrails
  Preferences         /settings
  About               /about
  Admin               /admin   (org admins only — members never see it; also in the mobile More sheet for admins;
                                lit on every /admin/* page; App.tsx `AdminOnly` renders Not found for members on every /admin/* URL)

ADMIN HUB (pages/AdminLayout.tsx — "Admin" header + a scrollable section tab row above the page, like Preferences; /admin → /admin/org)
  Org settings        /admin/org
  Users               /admin/users
  Teams               /admin/teams
  SSO                 /admin/sso
  Email               /admin/email
  OAuth apps          /admin/oauth-apps
  Config repo         /admin/config-repo
  AI Assistant        /admin/assistant
  Runners             /admin/runners
  Budgets             /admin/budgets
  Service credentials /admin/credentials
  Shared secrets      /admin/secrets
  Model registry      /admin/models
  Audit log           /admin/audit
  License             /admin/license

FOOTER
  UserMenu            avatar (accent_color) + display name + Admin/Member
                      menu: Preferences → /settings ·
                      Sign out → POST /auth/logout, then /login
```

The shell's scrolling content area is the page's `main` landmark (`App.tsx`). Sidenav entries are real links (`<a href>`; Tab reaches them, Enter follows, a modified click opens a new tab — they were `Box onClick` rows the keyboard could not reach). The Topbar (`packages/web/src/components/Topbar.tsx`) holds the Notifications status indicator (popover: active provider, unread count, links to Notifications and Preferences — see [17-notifications.md](pages/17-notifications.md)) and the shortcuts (`?`) icon that opens `ShortcutsDialog` (Cmd/Ctrl+?).

**Unsaved-draft guard.** `DraftGuardProvider` (`packages/web/src/hooks/useDraftGuard.tsx`) wraps `AppShell`. Sidenav rows, BottomNav tabs, MoreSheet rows and the `g`+`<key>` shortcuts navigate through `useConfirmLeave()`. When a mounted form has called `useDraftGuard(true)` (TaskNew, Task Detail's Add sub-task form), they open a **Discard draft?** dialog instead of navigating.

### Mobile behavior

Below the MUI `md` breakpoint (`<900px`, via `useIsMobile()` in `packages/web/src/hooks/useIsMobile.ts`):

- The inline Sidenav is replaced with a temporary `Drawer` (left-anchored, 240px wide). The drawer opens via a hamburger `IconButton` in the mobile `AppBar` and closes on backdrop tap or when a nav link is clicked (via `onNavigate` prop on `Sidenav`).
- The desktop `Topbar` is replaced by `MobileAppBar` (`packages/web/src/components/shell/MobileAppBar.tsx`), which renders: `â‰¡` hamburger Â· page title (set per-page via `useSetPageTitle()` from `PageTitleContext`) Â· optional trailing icon slot. 56pt tall, respects `env(safe-area-inset-top)`.
- A persistent `BottomNav` (`packages/web/src/components/shell/BottomNav.tsx`) renders 4 destinations: **Home** (`/`), **Tasks** (`/tasks`, also active on `/sub-tasks/:id`), **Queue** (`/queue`), **More**. The More tab opens a bottom `Drawer` (`MoreSheet`) listing every secondary sidenav destination so phone users can reach the same routes the desktop sidenav offers: Scratch Pad, Chat, Projects, Search, Analytics, Terminal, Standalone, Workflows, Agents, Marketplace, MCP Tools, Notifications, Reminders, Guard-rails, Preferences, About, and Admin (org admins only; the hub's tab row then reaches every section).
- The Shortcuts pill hides below `md` (no keyboard on touch devices).
- List pages (Projects, Tasks, Agents, Credentials) hide their top-right "+ New X" button on mobile and mount a `PageFab` instead, positioned above the bottom nav (`bottom: calc(80px + env(safe-area-inset-bottom))`).
- Tables (`WorkItemTable`, `TaskTable`) render as 2-line MUI list rows (`MobileWorkItemList` / `MobileTaskList`) below `md`.
- Filter-chip rows on Projects, Tasks, Agents scroll horizontally with no wrap on mobile.
- Dialog-based modals stay centered on every breakpoint and self-constrain via `PaperProps.sx` (`m: { xs: 2, sm: 4 }` + `maxHeight: 'calc(100% - 32px/64px)'`). `fullScreen={isMobile}` was removed across the modal surface (`ConfirmDeleteModal`, `Confirm*`, `RenameProjectModal`, `NewProjectModal`, `DeleteProjectModal`, `RecloneProjectModal`, `DuplicateAgentModal`, `ProjectEnvSecretsModal`, `ResetWorkspaceModal`, `ShortcutsDialog`, the Handoffs inline delete confirm) because the edge-to-edge mobile sheet broke visual continuity with the parent UI and made small confirms look like separate pages.
- Sticky bottom action bars (Guardrails Save bar, TaskNew Draft/Submit footer) sit above the bottom nav via `bottom: calc(56px + env(safe-area-inset-bottom))`.
- Tabs on detail pages (Project / Agent / Settings / Notifications) use `variant="scrollable"` so they scroll horizontally on narrow viewports.

---

## Route guard

`/setup` and `/login` render outside the app shell (no sidenav, no topbar). Every other route sits under `AuthGate` (`packages/web/src/components/AuthGate.tsx`):

- `GET /setup/status` says `needs_setup` → redirect to `/setup`.
- `GET /auth/me` returns 401 → redirect to `/login`.
- Otherwise the shell renders. During both checks the route mounts hidden behind the branded fallback, so its chunk and data load in parallel (ADR 0030).

Any other API call that returns 401 (session expired mid-use) sends the browser to `/login` (`api/api.ts`, skipped for `/auth/*`, `/setup*`, and when already on `/login` or `/setup`). `/login` itself redirects to `/setup` on a fresh install. There are no env-var feature flags hiding routes.
