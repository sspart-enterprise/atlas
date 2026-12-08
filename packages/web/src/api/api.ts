import type { TranscriptHitRow } from '../hooks/useSearch.js';
import type {
    AnalyticsWindow,
    IAnalyticsDelivery,
    IAnalyticsWorkflows,
    AgentCategory,
    AgentKindSlug,
    BudgetScope,
    ApiErrorBody,
    ApiErrorKind,
    IAgent,
    IMarketplaceAgentFull,
    IMarketplaceAgentSummary,
    IMarketplaceUpgradeDiff,
    MarketplaceUpgradeField,
    IRole,
    SdlcRole,
    IAgentMemory,
    IMemoryRegeneration,
    IAgentPromptVersion,
    IAgentChecklistItem,
    IProject,
    IProjectRepo,
    IRepoListResult,
    ITask,
    ITaskListItem,
    ISubTask,
    IIssueTreeResponse,
    ITaskFullResponse,
    ISubTaskFullResponse,
    IAgentRun,
    IGithubIssueSource,
    IGithubIssuesSyncResult,
    ILinearSource,
    IAsanaSource,
    IAzdoSource,
    IJiraConfig,
    IJiraSource,
    IJiraSyncResult,
    IJiraTestResult,
    IJiraUserQuery,
    IJiraQueryTestResult,
    IUserConnection,
    IOAuthApps,
    OAuthProvider,
    IEmailSettings,
    IConfigRepo,
    IOrgSettings,
    IScimToken,
    ILogSink,
    ILogSinkDeadLetter,
    ILogSinkTestResult,
    CreateLogSinkInput,
    UpdateLogSinkInput,
    IScimTokenCreated,
    IUser,
    IUserPreferences,
    IAuditPage,
    IBudget,
    IRunner,
    IRunnerConnectRequest,
    IProjectMember,
    ITeam,
    ITeamDetail,
    OrgRole,
    ProjectRole,
    UserStatus,
    ISetupStatus,
    ILicenseStatus,
    IAuthConfig,
    IComment,
    INotification,
    IssueType,
    IActivityItem,
    IIssueLinkRow,
    IItemExternalLink,
    ICredential,
    ICliModel,
    ICliAvailability,
    IToolCatalogGroup,
    AgentCli,
    IGuardrailRule,
    GuardrailCategory,
    GuardrailSeverity,
    IProjectGuardrail,
    IGuardrailScript,
    IProjectGuardrailScript,
    NotificationKind,
    NotificationDeliveryStatus,
    IReminder,
    IReminderFire,
    ReminderStatus,
    SetReminderInput,
    UpdateReminderInput,
    IScratchPad,
    CreateScratchPadInput,
    UpdateScratchPadInput,
    ICliSession,
    CliSessionCreateInput,
    CliSessionStandaloneCreateInput,
    CliSessionPreflightStopResponse,
    CliSessionStopInput,
    CliSessionStopResponse,
    CliSessionDiffScopeName,
    CliSessionDiffSummaryResponse,
    CliSessionFilePatchResponse,
    WorkflowRunDiffResponse,
    ICliSessionTranscriptResponse,
    RunStatus,
    UpdateRunnerInput,
    CredentialHost,
} from '@atlas/shared';
import type {
    CreateWorkflowInput,
    IBulkQueueResult,
    IPublishedWorkflow,
    IPublishedWorkflowDetail,
    IWorkflow,
    IWorkflowImportResult,
    IWorkflowQueue,
    IWorkflowRunDetail,
    IWorkflowRunSummary,
    IWorkflowTemplate,
    UpdateWorkflowInput,
} from '@atlas/shared';
import type {
    AgentSummary,
    SidenavCounts,
    DashboardResponse,
    ProjectCounts,
    ProjectTaskSummary,
    AnalyticsResponse,
    AnalyticsProjectResponse,
    AnalyticsProjectTasksResponse,
    AnalyticsTaskResponse,
    AnalyticsTaskChildrenResponse,
    GateResultRow,
    AgentTest,
    AgentTestRun,
    AgentTestBatch,
    AgentPerformance,
    FleetPerformance,
    EvalScorecard,
    EvalScorecardSummary,
    FleetWindowDays,
    ProjectHealth,
    ParkedFixture,
    StarterTest,
    AgentQualification,
    AgentCostEstimate,
    AgentTestItemTemplate,
    AgentTestExpectations,
} from './types.js';

const BASE = '/api';

/**
 * W4 — Typed throw for any non-2xx response from @atlas/api. Carries the
 * machine `kind` so callers can branch (e.g. `cli_not_installed` → render
 * "claude CLI not on PATH" alert) without sniffing the human `message`.
 * `kind` defaults to 'internal_error' when a legacy route still returns
 * `{ error: '…' }` without the envelope, keeping back-compat live.
 */
export class AtlasApiError extends Error {
    constructor(
        message: string,
        public readonly kind: ApiErrorKind,
        public readonly status: number,
        public readonly details?: unknown
    ) {
        super(message);
        this.name = 'AtlasApiError';
    }
}

// /auth and /setup 401s are expected answers (no session yet, bad setup token),
// not an expired session.
function redirectToLogin(path: string): void {
    if (path.startsWith('/auth/') || path.startsWith('/setup')) return;
    const here = window.location.pathname;
    if (here === '/login' || here === '/setup') return;
    window.location.assign('/login');
}

// Exported for API clients that live with their lazy page (Linear, Asana, Azure DevOps) rather than in this shared chunk.
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
        ...(init?.headers as Record<string, string> | undefined),
    };
    // Only set Content-Type when there's a body — Fastify 5 rejects a JSON
    // content-type without a body (FST_ERR_CTP_EMPTY_JSON_BODY). FormData
    // is left untyped so the browser supplies the multipart boundary.
    const isForm = typeof FormData !== 'undefined' && init?.body instanceof FormData;
    if (init?.body !== undefined && !isForm && headers['Content-Type'] === undefined) {
        headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${BASE}${path}`, { ...init, headers });
    if (res.status === 401) redirectToLogin(path);
    if (!res.ok) {
        // `?? {}`: a JSON `null` body must still surface as an AtlasApiError with its status.
        const body = ((await res.json().catch(() => null)) ?? {}) as Partial<ApiErrorBody> & {
            detail?: unknown;
        };
        // Some routes put the actionable half in a plain-text `detail`
        // ("Attach a credential before…"); keep it in the message every caller shows.
        const head = body.error ?? `HTTP ${res.status}`;
        throw new AtlasApiError(
            typeof body.detail === 'string' && body.detail ? `${head} — ${body.detail}` : head,
            body.kind ?? 'internal_error',
            res.status,
            body.details
        );
    }
    if (res.status === 204) return undefined as unknown as T;
    return res.json() as Promise<T>;
}

// requestRaw — does NOT throw on non-2xx. Returns the parsed body either way so
// the caller can branch on `ok` and inspect failure payloads (e.g. the connect
// verify route returns 400 with a structured `{ checks, error_kind }` body).
async function requestRaw<T>(
    path: string,
    init?: RequestInit
): Promise<{ ok: boolean; status: number; body: T }> {
    const headers: Record<string, string> = {
        ...(init?.headers as Record<string, string> | undefined),
    };
    if (init?.body !== undefined && headers['Content-Type'] === undefined) {
        headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${BASE}${path}`, { ...init, headers });
    const body = res.status === 204 ? (undefined as unknown as T) : ((await res.json()) as T);
    return { ok: res.ok, status: res.status, body };
}

/** GET a file and save it under the name the API's Content-Disposition gives. */
export async function downloadFile(url: string, fallbackName: string): Promise<void> {
    const res = await fetch(url);
    if (res.status === 401) redirectToLogin(url.slice(BASE.length));
    if (!res.ok) {
        const body = ((await res.json().catch(() => null)) ?? {}) as Partial<ApiErrorBody>;
        throw new AtlasApiError(body.error ?? `HTTP ${res.status}`, body.kind ?? 'internal_error', res.status);
    }
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
    const href = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
}

/** PUT /me/jira body: any config field; `api_token` is write-only (omit or '' keeps the stored one). */
export type JiraConfigUpdate = Partial<
    Pick<IJiraConfig, 'enabled' | 'site_url' | 'email' | 'poll_interval_minutes' | 'extra_fields'>
> & { api_token?: string };

/** POST /setup body — mirrors `SetupSchema` in @atlas/shared. */
export interface SetupInput {
    setup_token: string;
    admin: { email: string; display_name: string; password: string };
    org_name: string;
    scheduling_timezone: string;
    oidc?: {
        issuer: string;
        client_id: string;
        client_secret: string;
        allowed_domains: string[];
        admin_group: string;
    };
    /** The signed licence token; omitted = install unlicensed (one seat). */
    license?: string;
}

/** GET /api/about — the server build. Local, not in @atlas/shared: only the About page reads it. */
export interface IAbout {
    version: string;
    commit: string | null;
    build_date: string | null;
    schema_version: string | null;
    node_version: string;
    runner_version: number;
}

export interface LoginInput {
    email: string;
    password: string;
}

/** PATCH /settings body — mirrors `UpdateOrgSettingsSchema`. */
export type UpdateOrgSettingsInput = Partial<
    Pick<IOrgSettings, 'org_name' | 'scheduling_timezone'>
>;

/** PUT /admin/sso body — mirrors `UpdateSsoSchema`; omit `client_secret` to keep the saved one. */
interface IUpdateOidcSso {
    protocol?: 'oidc';
    issuer: string;
    client_id: string;
    client_secret?: string;
    allowed_domains: string[];
    admin_group: string;
    groups_scope?: string;
    groups_claim?: string;
    local_login_enabled?: boolean;
}

/** PUT /admin/sso body for SAML; omit `idp_metadata_xml` to keep the stored IdP. */
interface IUpdateSamlSso {
    protocol: 'saml';
    idp_metadata_xml?: string;
    allowed_domains: string[];
    admin_group: string;
    email_attribute?: string | null;
    name_attribute?: string | null;
    groups_attribute?: string | null;
    idp_initiated?: boolean;
    local_login_enabled?: boolean;
}

export type UpdateSsoInput = IUpdateOidcSso | IUpdateSamlSso;

/** PUT /admin/config-repo body — mirrors `UpdateConfigRepoSchema`. */
export type UpdateConfigRepoInput = Pick<IConfigRepo, 'repo_url' | 'credential_id' | 'branch' | 'interval_minutes'>;

/** PUT /admin/email body — mirrors `UpdateEmailSettingsSchema`; omit `password` to keep the stored one. */
export interface UpdateEmailInput {
    host: string;
    port: number;
    security: IEmailSettings['security'];
    username: string | null;
    password?: string | null;
    from_address: string;
}

/** PATCH /me/preferences body — mirrors `UpdatePreferencesSchema`; null clears a secret. */
export type UpdatePreferencesInput = Partial<
    Pick<IUser, 'display_name' | 'accent_color'> &
        Pick<
            IUserPreferences,
            | 'notify_provider'
            | 'notify_chat_id'
            | 'notify_event_toggles'
            | 'quiet_hours_from'
            | 'quiet_hours_to'
            | 'quiet_hours_enabled'
            | 'timezone'
            | 'terminal_idle_notify_seconds'
        > & { notify_token: string | null; notify_webhook: string | null }
>;

/** A source's editable fields; it belongs to a project, so `project_id` and `id` are the route. */
export type GithubIssueSourceInput = {
    repo_id: string;
    labels: string[];
    workflow_id: string | null;
};
export type JiraSourceInput = Pick<IJiraSource, 'jql' | 'workflow_id' | 'repo_ids' | 'personal'>;

/** PUT /admin/oauth-apps body: a null client id forgets that app; secrets are write-only. */
export interface UpdateOAuthAppsInput {
    atlassian_client_id?: string | null;
    atlassian_secret?: string;
    github_client_id?: string | null;
    github_secret?: string;
    azure_devops_client_id?: string | null;
    azure_devops_secret?: string;
    azure_devops_tenant?: string | null;
    linear_client_id?: string | null;
    linear_secret?: string;
    asana_client_id?: string | null;
    asana_secret?: string;
}
export type LinearSourceInput = Pick<ILinearSource, 'team_id' | 'labels' | 'workflow_id' | 'repo_ids' | 'personal'>;
export type AsanaSourceInput = Pick<IAsanaSource, 'asana_project_gid' | 'section_gid' | 'tags' | 'workflow_id' | 'repo_ids' | 'personal'>;
export type AzdoSourceInput = Pick<
    IAzdoSource,
    'azdo_project_id' | 'area_path' | 'work_item_types' | 'done_state' | 'workflow_id' | 'repo_ids' | 'personal'
>;

const get = <T>(path: string) => request<T>(path);

/** The viewer's IANA zone: analytics buckets are the viewer's wall clock. */
function viewerTz(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
}
const post = <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body) });
const patch = <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
const put = <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) });
const del = (path: string) => request<void>(path, { method: 'DELETE' });

// Multipart form-data POST (file uploads). Caller hands a FormData with the
// file in a `file` part; we do NOT set Content-Type so the browser supplies
// the boundary automatically.
const postForm = <T>(path: string, fd: FormData) => request<T>(path, { method: 'POST', body: fd });

// Absolute URL builder for download links (anchor href = a backend endpoint).
const apiUrl = (path: string) => `${BASE}${path}`;

interface ConnectChecks {
    folder_exists: boolean;
    has_git: boolean;
    origin_matches: boolean;
    ls_remote_ok: boolean;
}

type ConnectErrorKind =
    | 'missing_folder'
    | 'not_git'
    | 'origin_mismatch'
    | 'credential_missing'
    | 'auth_failed'
    | 'already_registered';

export interface ConnectError {
    ok: false;
    checks: ConnectChecks;
    error_kind: ConnectErrorKind;
    folder_origin?: string | null;
    head_branch?: string | null;
    head_sha?: string | null;
    existing_project?: { id: string; name: string };
}

interface FsEntry {
    name: string;
    is_directory: boolean;
}

export interface FsListResponse {
    path: string;
    parent: string | null;
    entries: FsEntry[];
}

// GitHub Issues (019) and GitLab Issues (025) sources: the same routes and bodies under each host's path.
const issueSourcesApi = (kind: 'github' | 'gitlab') => ({
    list: (projectId: string) =>
        get<IGithubIssueSource[]>(`/projects/${projectId}/${kind}-issue-sources`),
    create: (projectId: string, data: GithubIssueSourceInput) =>
        post<IGithubIssueSource>(`/projects/${projectId}/${kind}-issue-sources`, data),
    update: (projectId: string, id: number, data: Partial<Omit<GithubIssueSourceInput, 'repo_id'>>) =>
        patch<IGithubIssueSource>(`/projects/${projectId}/${kind}-issue-sources/${id}`, data),
    remove: (projectId: string, id: number) => del(`/projects/${projectId}/${kind}-issue-sources/${id}`),
    sync: (projectId: string) =>
        post<IGithubIssuesSyncResult>(`/projects/${projectId}/${kind}-issues-sync`, {}),
});

const envBase = (id: string, repoId: string | null) => (repoId ? `/projects/${id}/repos/${repoId}` : `/projects/${id}`);

export const api = {
    health: () => get<{ status: string }>('/health'),

    counts: {
        sidenav: () => get<SidenavCounts>('/counts'),
        // Same zone as Analytics, so the month spend starts at the same local month start.
        dashboard: (tz: string = viewerTz()) => get<DashboardResponse>(`/dashboard?tz=${encodeURIComponent(tz)}`),
        project: (id: string) => get<ProjectCounts>(`/counts/project/${id}`),
        queueByAgent: () => get<Record<string, number>>('/counts/queue-by-agent'),
    },

    analytics: {
        get: (window: AnalyticsWindow = 'month', tz: string = viewerTz()) =>
            get<AnalyticsResponse>(`/analytics?tz=${encodeURIComponent(tz)}&window=${window}`),
        delivery: (window: AnalyticsWindow, tz: string = viewerTz()) =>
            get<IAnalyticsDelivery>(`/analytics/delivery?tz=${encodeURIComponent(tz)}&window=${window}`),
        workflows: (window: AnalyticsWindow, tz: string = viewerTz()) =>
            get<IAnalyticsWorkflows>(`/analytics/workflows?tz=${encodeURIComponent(tz)}&window=${window}`),
        // Drill-down: project aggregate (totals + byKind + top 25 tasks).
        project: (projectId: string) =>
            get<AnalyticsProjectResponse>(`/analytics/project/${encodeURIComponent(projectId)}`),
        projectTasks: (projectId: string, params: { page?: number; limit?: number } = {}) => {
            const q = new URLSearchParams();
            if (params.page) q.set('page', String(params.page));
            if (params.limit) q.set('limit', String(params.limit));
            const qs = q.toString();
            return get<AnalyticsProjectTasksResponse>(
                `/analytics/project/${encodeURIComponent(projectId)}/tasks${qs ? `?${qs}` : ''}`
            );
        },
        task: (taskId: string) =>
            get<AnalyticsTaskResponse>(`/analytics/task/${encodeURIComponent(taskId)}`),
        taskChildren: (
            taskId: string,
            params: {
                page?: number;
                limit?: number;
                type?: IssueType;
            } = {}
        ) => {
            const q = new URLSearchParams();
            if (params.page) q.set('page', String(params.page));
            if (params.limit) q.set('limit', String(params.limit));
            if (params.type) q.set('type', params.type);
            const qs = q.toString();
            return get<AnalyticsTaskChildrenResponse>(
                `/analytics/task/${encodeURIComponent(taskId)}/children${qs ? `?${qs}` : ''}`
            );
        },
    },

    jira: {
        get: () => get<IJiraConfig>('/me/jira'),
        update: (data: JiraConfigUpdate) => put<IJiraConfig>('/me/jira', data),
        test: (data: { site_url?: string; email?: string; api_token?: string } = {}) =>
            post<IJiraTestResult>('/me/jira/test', data),
        sync: () => post<IJiraSyncResult>('/me/jira/sync', {}),
        syncProject: (projectId: string) =>
            post<IJiraSyncResult>(`/projects/${projectId}/jira-sync`, {}),
        revealToken: () => post<{ value: string }>('/me/jira/reveal-token', {}),
        disconnect: () => request<IJiraConfig>('/me/jira', { method: 'DELETE' }),
    },
    // Migration 010 — sources are a project's query+workflow+repos combos.
    githubIssues: issueSourcesApi('github'),
    gitlabIssues: issueSourcesApi('gitlab'),

    jiraSources: {
        list: (projectId: string) => get<IJiraSource[]>(`/projects/${projectId}/jira-sources`),
        create: (projectId: string, data: JiraSourceInput) =>
            post<IJiraSource>(`/projects/${projectId}/jira-sources`, data),
        update: (projectId: string, id: number, data: Partial<JiraSourceInput>) =>
            patch<IJiraSource>(`/projects/${projectId}/jira-sources/${id}`, data),
        remove: (projectId: string, id: number) => del(`/projects/${projectId}/jira-sources/${id}`),
        /** The caller's own query on a personal source; null when they have none. */
        myQuery: (id: number) =>
            get<IJiraUserQuery>(`/jira/sources/${id}/my-query`).catch((err: unknown) => {
                if (err instanceof AtlasApiError && err.status === 404) return null;
                throw err;
            }),
        setMyQuery: (id: number, q: { jql: string; workflow_id: string | null }) =>
            put<IJiraUserQuery>(`/jira/sources/${id}/my-query`, q),
        deleteMyQuery: (id: number) => del(`/jira/sources/${id}/my-query`),
        testMyQuery: (id: number, jql?: string) =>
            post<IJiraQueryTestResult>(`/jira/sources/${id}/my-query/test`, jql ? { jql } : {}),
    },

    /** ADR 0057 — the caller's own OAuth connections. Connect is a browser navigation to `startUrl`. */
    connections: {
        list: () => get<IUserConnection[]>('/me/connections'),
        startUrl: (provider: OAuthProvider, site?: string) =>
            apiUrl(`/me/connections/${provider}/start${site ? `?site=${encodeURIComponent(site)}` : ''}`),
        disconnect: (provider: OAuthProvider) => del(`/me/connections/${provider}`),
        /** The repos the caller's own GitHub connection sees (Add repo → My GitHub). */
        githubRepos: (q: string) => get<IRepoListResult>(`/me/connections/github/repos?q=${encodeURIComponent(q)}`),
    },

    /** Every repo of every project (ADR 0018). */
    repos: {
        listAll: () => get<IProjectRepo[]>('/repos'),
    },

    setup: {
        status: () => get<ISetupStatus>('/setup/status'),
        complete: (data: SetupInput) => post<IUser>('/setup', data),
    },

    auth: {
        config: () => get<IAuthConfig>('/auth/config'),
        login: (data: LoginInput) => post<IUser>('/auth/login', data),
        logout: () => post<void>('/auth/logout', {}),
        changePassword: (data: { current_password: string; new_password: string }) =>
            post<void>('/auth/password', data),
        me: () => get<IUser>('/auth/me'),
    },

    /** Active people, for owner and member pickers. */
    users: {
        list: () => get<IUser[]>('/users'),
    },

    admin: {
        users: () => get<IUser[]>('/admin/users'),
        createUser: (data: { email: string; display_name: string; org_role: OrgRole; password?: string }) =>
            post<IUser>('/admin/users', data),
        updateUser: (id: string, data: { org_role?: OrgRole; status?: UserStatus; manager_id?: string | null; password?: string }) =>
            patch<IUser>(`/admin/users/${encodeURIComponent(id)}`, data),
        audit: (opts: { before?: string; action?: string; from?: string; to?: string } = {}) => {
            const qs = new URLSearchParams();
            if (opts.before) qs.set('before', opts.before);
            if (opts.action) qs.set('action', opts.action);
            if (opts.from) qs.set('from', opts.from);
            if (opts.to) qs.set('to', opts.to);
            const s = qs.toString();
            return get<IAuditPage>(`/admin/audit${s ? `?${s}` : ''}`);
        },
        auditExportUrl: (format: 'csv' | 'json', f: { action?: string; from?: string; to?: string }) => {
            // A string, not { format }: icons.test.ts reads a bare word as an icon name.
            const qs = new URLSearchParams(`format=${format}`);
            if (f.action) qs.set('action', f.action);
            if (f.from) qs.set('from', f.from);
            if (f.to) qs.set('to', f.to);
            return apiUrl(`/admin/audit?${qs}`);
        },
        updateSso: (data: UpdateSsoInput) => put<IOrgSettings>('/admin/sso', data),
        scimTokens: {
            list: () => get<IScimToken[]>('/admin/scim-tokens'),
            create: (label: string) => post<IScimTokenCreated>('/admin/scim-tokens', { label }),
            revoke: (id: string) => del(`/admin/scim-tokens/${encodeURIComponent(id)}`),
        },
        logSinks: {
            list: () => get<ILogSink[]>('/admin/log-sinks'),
            create: (d: CreateLogSinkInput) => post<ILogSink>('/admin/log-sinks', d),
            update: (id: string, d: UpdateLogSinkInput) => patch<ILogSink>(`/admin/log-sinks/${encodeURIComponent(id)}`, d),
            remove: (id: string) => del(`/admin/log-sinks/${encodeURIComponent(id)}`),
            test: (id: string) => post<ILogSinkTestResult>(`/admin/log-sinks/${encodeURIComponent(id)}/test`, {}),
            deadLetters: (id: string, after?: string) =>
                get<ILogSinkDeadLetter[]>(
                    `/admin/log-sinks/${encodeURIComponent(id)}/dead-letters${after ? `?after=${encodeURIComponent(after)}` : ''}`,
                ),
            actOnDeadLetters: (id: string, action: 'retry' | 'discard') =>
                post<{ count: number }>(`/admin/log-sinks/${encodeURIComponent(id)}/dead-letters`, { action }),
        },
        email: {
            get: () => get<IEmailSettings>('/admin/email'),
            update: (data: UpdateEmailInput) => put<IEmailSettings>('/admin/email', data),
            // A failed send is a 400 { ok: false, error }, which request() throws with `error` as the message.
            test: () => post<{ ok: true }>('/admin/email/test', {}),
        },
        oauthApps: {
            get: () => get<IOAuthApps>('/admin/oauth-apps'),
            update: (data: UpdateOAuthAppsInput) => put<IOAuthApps>('/admin/oauth-apps', data),
        },
        configRepo: {
            get: () => get<IConfigRepo>('/admin/config-repo'),
            update: (data: UpdateConfigRepoInput) => put<IConfigRepo>('/admin/config-repo', data),
            backup: () => post<IConfigRepo>('/admin/config-repo/backup', {}),
            restore: () => post<{ message: string }>('/admin/config-repo/restore', { confirm: 'RESTORE' }),
        },
        teams: () => get<ITeamDetail[]>('/admin/teams'),
        createTeam: (input: { name: string; idp_group: string | null }) => post<ITeam>('/admin/teams', input),
        updateTeam: (id: string, input: { name: string; idp_group?: string | null }) =>
            patch<ITeam>(`/admin/teams/${encodeURIComponent(id)}`, input),
        deleteTeam: (id: string) => del(`/admin/teams/${encodeURIComponent(id)}`),
        setTeamMember: (teamId: string, userId: string, role: ProjectRole) =>
            put<void>(`/admin/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`, { role }),
        removeTeamMember: (teamId: string, userId: string) =>
            del(`/admin/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`),
    },

    /** Team names, for the project Team picker. */
    teams: {
        list: () => get<ITeam[]>('/teams'),
    },

    // Admin → Budgets, and Project → Setup → Monthly budget.
    budgets: {
        list: () => get<IBudget[]>('/budgets'),
        set: (body: { scope: BudgetScope; scope_id: string | null; monthly_usd: number | null }) => put<void>('/budgets', body),
        project: (projectId: string) => get<IBudget | null>(`/projects/${encodeURIComponent(projectId)}/budget`),
        setProject: (projectId: string, monthlyUsd: number | null) =>
            put<void>(`/projects/${encodeURIComponent(projectId)}/budget`, { monthly_usd: monthlyUsd }),
    },

    // My runners, Admin → Runners, and the device-code approval page.
    runners: {
        mine: () => get<IRunner[]>('/runners'),
        all: () => get<IRunner[]>('/admin/runners'),
        revoke: (id: string) => del(`/runners/${encodeURIComponent(id)}`),
        connectRequest: (code: string) => get<IRunnerConnectRequest>(`/runners/connect-requests/${encodeURIComponent(code)}`),
        /** The standalone terminal's folder picker lists the runner's machine, not the server's. */
        fs: (runnerId: string) => {
            const at = (op: string, q: Record<string, string> = {}) =>
                `/runners/${encodeURIComponent(runnerId)}/fs?${new URLSearchParams({ op, ...q }).toString()}`;
            return {
                list: (path: string) => get<FsListResponse>(at('list', { path })),
                stat: (path: string) => get<{ path: string; exists: boolean; is_directory: boolean }>(at('stat', { path })),
                join: (base: string, name: string) => get<{ path: string }>(at('join', { base, name })),
                home: () => get<{ path: string }>(at('home')),
            };
        },
        /** `shared` registers an owner-less runner (org admins only). */
        approve: (userCode: string, approve: boolean, shared?: { labels: string[] }) =>
            post<{ approved: boolean; runner_id: string | null }>('/runners/approve', {
                user_code: userCode,
                approve,
                ...(shared ? { shared: true, labels: shared.labels } : {}),
            }),
        update: (id: string, data: UpdateRunnerInput) => patch<IRunner>(`/admin/runners/${encodeURIComponent(id)}`, data),
    },

    members: {
        list: (projectId: string) => get<IProjectMember[]>(`/projects/${encodeURIComponent(projectId)}/members`),
        add: (projectId: string, userId: string, role: ProjectRole) =>
            post<IProjectMember>(`/projects/${encodeURIComponent(projectId)}/members`, { user_id: userId, role }),
        update: (projectId: string, userId: string, role: ProjectRole) =>
            patch<IProjectMember>(
                `/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
                { role },
            ),
        remove: (projectId: string, userId: string) =>
            del(`/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`),
    },

    license: {
        status: () => get<ILicenseStatus>('/license'),
        upload: (license: string) => put<ILicenseStatus>('/admin/license', { license }),
        usageReportUrl: () => apiUrl('/admin/license/usage-report'),
    },

    about: () => get<IAbout>('/about'),

    preferences: {
        get: () => get<IUserPreferences>('/me/preferences'),
        update: (data: UpdatePreferencesInput) => patch<IUserPreferences>('/me/preferences', data),
        notifyTest: () =>
            post<{ ok: boolean; error?: string; endpoint_label?: string | null }>(
                '/me/preferences/notify-test',
                {}
            ),
        revealToken: () => post<{ value: string }>('/me/preferences/reveal-token', {}),
        revealWebhook: () => post<{ value: string }>('/me/preferences/reveal-webhook', {}),
    },

    settings: {
        get: () => get<IOrgSettings>('/settings'),
        updateOrg: (data: UpdateOrgSettingsInput) => patch<IOrgSettings>('/settings', data),
    },

    // Task 1 — project-scoped label suggestions for the LabelsRailRow /
    // LabelsFormField on item pages and the Labels filter chip on search.
    labels: {
        list: (projectId?: string) => {
            const params = new URLSearchParams();
            if (projectId) params.set('project_id', projectId);
            const qs = params.toString();
            return get<{ labels: string[] }>(`/labels${qs ? `?${qs}` : ''}`);
        },
    },

    cliModels: {
        list: () => get<ICliModel[]>('/cli-models'),
        create: (data: { cli: AgentCli; model_name: string; note?: string | null }) =>
            post<ICliModel>('/cli-models', data),
        update: (id: string, data: { note?: string | null; sort_order?: number }) =>
            patch<ICliModel>(`/cli-models/${id}`, data),
        remove: (id: string) => del(`/cli-models/${id}`),
    },

    toolCatalog: {
        get: () => get<{ groups: IToolCatalogGroup[] }>('/tool-catalog'),
    },

    roles: {
        // A08 — SDLC role catalog. Read-only list + per-role default-prompt
        // edits (Owner). The catalog shape itself is fixed in shared and
        // changes only via migration.
        list: () => get<IRole[]>('/roles'),
        get: (id: SdlcRole) => get<IRole>(`/roles/${id}`),
        update: (
            id: SdlcRole,
            data: Partial<Pick<IRole, 'label' | 'description' | 'default_prompt_md'>>
        ) => patch<IRole>(`/roles/${id}`, data),
    },

    agents: {
        list: () => get<IAgent[]>('/agents'),
        /** The list without `prompt_md` (most of its size). */
        listSummaries: () => get<AgentSummary[]>('/agents?view=summary'),
        get: (id: string) => get<IAgent>(`/agents/${id}`),
        create: (data: Partial<IAgent>) => post<IAgent>('/agents', data),
        update: (id: string, data: Partial<IAgent>) => patch<IAgent>(`/agents/${id}`, data),
        delete: (id: string) => del(`/agents/${id}`),
        getRuns: (id: string) => get<IAgentRun[]>(`/agents/${id}/runs`),
        getChecklists: (id: string) => get<IAgentChecklistItem[]>(`/agents/${id}/checklists`),
        setChecklists: (
            id: string,
            items: Array<{ label: string; sort_order: number; required: boolean }>
        ) => put<IAgentChecklistItem[]>(`/agents/${id}/checklists`, { items }),
        getMemory: (id: string) => get<IAgentMemory>(`/agents/${id}/memory`),
        setMemory: (id: string, body_md: string) =>
            put<IAgentMemory>(`/agents/${id}/memory`, { body_md }),
        regenerateMemory: (id: string) => post<IAgentMemory>(`/agents/${id}/memory/regenerate`, {}),
        // Theme 08 — regen audit history for the Memory tab.
        getMemoryHistory: (id: string, limit?: number) =>
            get<IMemoryRegeneration[]>(
                `/agents/${id}/memory/history${limit ? `?limit=${limit}` : ''}`
            ),
        // Theme 08 — similar items via the RAG service.
        getSimilarItems: (itemId: string, topK?: number) =>
            get<Array<{ item_id: string; similarity: number; source_type: string }>>(
                `/items/${encodeURIComponent(itemId)}/similar${topK ? `?top_k=${topK}` : ''}`
            ),
        // Theme 11 — commit-discipline verifications for the Agent
        // Detail tile.
        getCommitVerifications: (id: string, limit?: number) =>
            get<
                Array<{
                    id: number;
                    run_id: string;
                    item_id: string | null;
                    agent_id: string;
                    result: 'compliant' | 'partial' | 'silent' | 'clean';
                    commit_count: number;
                    problems: Array<{ commit_sha?: string; reason: string }>;
                    checked_at: string;
                }>
            >(`/agents/${id}/commit-verifications${limit ? `?limit=${limit}` : ''}`),
        getPromptVersions: (id: string) =>
            get<IAgentPromptVersion[]>(`/agents/${id}/prompt-versions`),
        revertPrompt: (id: string, version: number) =>
            post<IAgent>(`/agents/${id}/prompt-versions/${version}/revert`, {}),
        compilePrompt: (id: string, issue_type: IssueType | null, issue_id: string | null) =>
            post<{
                prompt: string;
                filename: string;
                length: number;
                agent: { id: string; name: string; cli: string; model: string };
                issue: { type: IssueType; id: string; title: string } | null;
                guardrails_count: number;
                sections: string[];
            }>(`/agents/${id}/compile-prompt`, { issue_type, issue_id }),
        // Marketplace integration: local-agent side. Catalog browse / install
        // lives under `api.marketplace.*` below.
        acceptUpgrade: (id: string, fields: MarketplaceUpgradeField[]) =>
            post<IAgent>(`/agents/${id}/accept-upgrade`, { fields }),
        dismissUpgrade: (id: string) => post<IAgent>(`/agents/${id}/dismiss-upgrade`, {}),
        detachMarketplace: (id: string) => post<IAgent>(`/agents/${id}/detach`, {}),
        exportZipUrl: (id: string) => apiUrl(`/agents/${encodeURIComponent(id)}/export`),
        importZip: (file: File, opts: { agent_id?: string } = {}) => {
            const fd = new FormData();
            // The server only sees fields sent before the file part.
            if (opts.agent_id) fd.append('agent_id', opts.agent_id);
            fd.append('file', file);
            return postForm<IAgent>('/agents/import', fd);
        },
    },

    marketplace: {
        list: (
            params: {
                q?: string;
                category?: AgentCategory;
                kind?: AgentKindSlug;
                limit?: number;
            } = {}
        ) => {
            const sp = new URLSearchParams();
            if (params.q) sp.set('q', params.q);
            if (params.category) sp.set('category', params.category);
            if (params.kind) sp.set('kind', params.kind);
            if (params.limit != null) sp.set('limit', String(params.limit));
            const qs = sp.toString();
            return get<IMarketplaceAgentSummary[]>(`/marketplace/agents${qs ? `?${qs}` : ''}`);
        },
        get: (id: string) =>
            get<IMarketplaceAgentFull>(`/marketplace/agents/${encodeURIComponent(id)}`),
        install: (id: string, opts: { agent_id?: string } = {}) =>
            post<IAgent>(`/marketplace/agents/${encodeURIComponent(id)}/install`, opts),
        diff: (catalogId: string, agentId: string) =>
            get<IMarketplaceUpgradeDiff>(
                `/marketplace/agents/${encodeURIComponent(catalogId)}/diff/${encodeURIComponent(agentId)}`
            ),
        exportZipUrl: (id: string) =>
            apiUrl(`/marketplace/agents/${encodeURIComponent(id)}/export`),
    },

    projects: {
        list: () => get<IProject[]>('/projects'),
        listPaged: (params: { page: number; limit: number }) =>
            get<{ rows: IProject[]; total: number; page: number; limit: number }>(
                `/projects/paged?page=${params.page}&limit=${params.limit}`
            ),
        get: (id: string) => get<IProject>(`/projects/${id}`),
        /** Per-project Task totals for the /projects list (not the Tasks themselves). */
        taskSummary: () => get<ProjectTaskSummary[]>('/projects/task-summary'),
        /** The Health card: 30 days of this project's workflow runs. */
        health: (id: string) => get<ProjectHealth>(`/projects/${id}/health`),
        create: (data: Partial<IProject>) => post<IProject>('/projects', data),
        update: (id: string, data: Partial<IProject>) => patch<IProject>(`/projects/${id}`, data),
        delete: (id: string) => del(`/projects/${id}`),
        prefixAvailable: (prefix: string) =>
            get<{
                available: boolean;
                reason?: 'in_use' | 'invalid';
                conflict?: string | null;
            }>(`/projects/prefix-available?prefix=${encodeURIComponent(prefix)}`),
        deleteJob: (
            id: string,
            data: { mode: 'unregister' | 'purge'; confirm_name?: string; delete_id?: string }
        ) =>
            post<{ delete_id: string }>(`/projects/${id}/delete`, data),
        // ADR 0018 — every git action names the repo it acts on.
        reclone: (id: string, repoId: string, recloneId: string) =>
            post<{ reclone_id: string }>(`/projects/${id}/repos/${repoId}/reclone`, {
                reclone_id: recloneId,
            }),
        status: (id: string, repoId: string) =>
            get<{ local_head: string; remote_head: string; behind: number; uncommitted: number }>(
                `/projects/${id}/repos/${repoId}/status`
            ),
        reveal: (id: string, repoId: string) =>
            post<{ ok: true; path: string; opened_in: string }>(
                `/projects/${id}/repos/${repoId}/reveal`,
                {}
            ),
        folderOrigin: (path: string) =>
            get<{ origin: string | null }>(
                `/projects/folder-origin?path=${encodeURIComponent(path)}`
            ),
        head: (id: string, repoId: string) =>
            get<{ short_sha: string | null; subject: string | null; relative_time: string | null }>(
                `/projects/${id}/repos/${repoId}/head`
            ),
        // Theme 09b — AI-Readiness Agent trigger + chip backing. The scaffold
        // reads a checkout, so it names the repo to analyse.
        generateAiScaffold: (id: string, repoId?: string) =>
            post<{ run_id: string; workflow_id: string }>(
                `/projects/${id}/generate-ai-scaffold`,
                repoId ? { repo_id: repoId } : {}
            ),
        // ADR 0018 — a project's repos, in order; they are all equal. Adding
        // one clones it (202 + clone_* SSE) or registers a local clone
        // (a 400 carries a ConnectError). This is the ONLY way a repo enters
        // a project — ADR 0018, and the project-level clone/connect endpoints
        // that used to duplicate it are gone.
        repos: (id: string) => get<IProjectRepo[]>(`/projects/${id}/repos`),
        cloneRepo: (
            id: string,
            data: {
                name: string;
                repo_url: string;
                credential_id: string;
                default_branch: string;
                clone_id?: string;
            }
        ) =>
            post<{ clone_id: string; destination: string }>(`/projects/${id}/repos`, {
                mode: 'clone',
                ...data,
            }),
        /** Link: the server checks the credential can read the repo and clones nothing (201 + the repo). */
        linkRepo: (
            id: string,
            data: { name: string; repo_url: string; credential_id: string; default_branch: string }
        ) => post<IProjectRepo>(`/projects/${id}/repos`, { mode: 'link', ...data }),
        connectRepo: (
            id: string,
            data: { name: string; folder_path: string; repo_url: string; credential_id: string }
        ) =>
            requestRaw<IProjectRepo | ConnectError | ApiErrorBody>(`/projects/${id}/repos`, {
                method: 'POST',
                body: JSON.stringify({ mode: 'connect', ...data }),
            }),
        updateRepo: (
            id: string,
            repoId: string,
            data: {
                default_branch?: string;
                credential_id?: string;
                setup_sh_body?: string;
                setup_ps1_body?: string;
                max_concurrent_tasks?: number;
                branch_url_template?: string | null;
                test_command?: string | null;
            }
        ) => patch<IProjectRepo>(`/projects/${id}/repos/${repoId}`, data),
        removeRepo: (id: string, repoId: string) => del(`/projects/${id}/repos/${repoId}`),
        // Batch-9 enterprise-secrets read model: list returns metadata
        // only (`{key, updated_at, has_value}`); revealEnv fetches the
        // plaintext for a single key on demand. save() still accepts
        // the {key,value} write shape but the response is metadata.
        //
        // The `value?: string` field is retained as OPTIONAL on the
        // return type so existing UI code that reads `v.value` compiles;
        // it will always be `undefined` on the wire from the enterprise
        // read model. UI components should check `has_value` (or the
        // dedicated reveal endpoint) — the optional `value` slot is a
        // compile-safety cushion, not a data path.
        // `repoId` addresses that repo's own tier (repo > project > shared).
        getEnv: (id: string, repoId: string | null = null) =>
            get<{
                vars: Array<{ key: string; updated_at?: string; has_value?: true; value?: string }>;
            }>(`${envBase(id, repoId)}/env`),
        revealEnv: (id: string, key: string, repoId: string | null = null) =>
            get<{ key: string; value: string }>(
                `${envBase(id, repoId)}/env/${encodeURIComponent(key)}/value`
            ),
        saveEnv: (
            id: string,
            vars: Array<{ key: string; value: string } | { key: string; keep: string }>,
            repoId: string | null = null,
        ) =>
            put<{
                vars: Array<{ key: string; updated_at?: string; has_value?: true; value?: string }>;
            }>(`${envBase(id, repoId)}/env`, { vars }),
    },

    // 2026-06-10 — Global tier of the two-scope secrets model. Edited
    // in Settings > Shared Secrets; merged into the per-project map
    // (project wins) before the setup runner substitutes
    // ${variable.KEY} placeholders.
    //
    // Batch-9 enterprise-secrets read model: list is metadata-only,
    // reveal is per-key on demand.
    environmentSecrets: {
        list: () =>
            get<{
                vars: Array<{ key: string; updated_at?: string; has_value?: true; value?: string }>;
            }>('/environment-secrets'),
        reveal: (key: string) =>
            get<{ key: string; value: string }>(
                `/environment-secrets/${encodeURIComponent(key)}/value`
            ),
        save: (vars: Array<{ key: string; value: string }>) =>
            put<{
                vars: Array<{ key: string; updated_at?: string; has_value?: true; value?: string }>;
            }>('/environment-secrets', { vars }),
    },

    credentials: {
        list: () => get<ICredential[]>('/credentials'),
        get: (id: string) => get<ICredential>(`/credentials/${id}`),
        create: (
            data:
                | {
                      label: string;
                      host?: CredentialHost;
                      kind?: 'pat';
                      username?: string;
                      token: string;
                      scope?: string;
                      expires_at?: string | null;
                      // Commit author for sessions on this credential — a PAT
                      // has no bot identity, so unlike the github_app branch
                      // these are not a Co-Authored-By trailer.
                      human_name?: string | null;
                      human_email?: string | null;
                  }
                | {
                      label: string;
                      host?: 'github';
                      kind: 'github_app';
                      bot_info_path?: string;
                      bot_info?: { app_config: string; pem: string };
                      app_installation_owner: string;
                      scope?: string;
                      human_name?: string | null;
                      human_email?: string | null;
                      human_gh_login?: string | null;
                  }
        ) => post<ICredential>('/credentials', data),
        update: (
            id: string,
            data: Partial<{
                label: string;
                username: string;
                token: string;
                scope: string;
                expires_at: string | null;
                app_installation_owner: string;
                bot_info: { app_config: string; pem: string };
                human_name: string | null;
                human_email: string | null;
                human_gh_login: string | null;
            }>
        ) => patch<ICredential>(`/credentials/${id}`, data),
        delete: (id: string) => del(`/credentials/${id}`),
        refresh: (id: string) => post<ICredential>(`/credentials/${id}/refresh`, {}),
        // On-demand plaintext for a stored PAT. Never cache the result —
        // same read model as environment-secrets / project env reveal.
        revealToken: (id: string) => get<{ id: string; value: string }>(`/credentials/${id}/token`),
        /** The Add repo picker: the repos this credential can see; `project_id` is the project being added to. */
        repos: (id: string, projectId: string, q: string) =>
            get<IRepoListResult>(
                `/credentials/${id}/repos?project_id=${encodeURIComponent(projectId)}&q=${encodeURIComponent(q)}`
            ),
    },

    tasks: {
        list: (projectId?: string) =>
            get<ITaskListItem[]>(
                `/tasks${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`
            ),
        stats: () => get<{ total: number; awaiting_pickup: number }>('/tasks/stats'),
        get: (id: string) => get<ITask>(`/tasks/${id}`),
        // Composite — task + project + sub_tasks + related_links + activity +
        // agents. Backs TaskDetail.
        full: (id: string) => get<ITaskFullResponse>(`/tasks/${id}/full`),
        transcriptsUrl: (id: string) => `${BASE}/tasks/${encodeURIComponent(id)}/transcripts`,
        create: (data: Partial<ITask>) => post<ITask>('/tasks', data),
        update: (id: string, data: Partial<ITask>) => patch<ITask>(`/tasks/${id}`, data),
        transition: (id: string, status: string, override = false, closeSubTasks = false) =>
            patch<ITask>(`/tasks/${id}/status${override ? '?override=1' : ''}`, {
                status,
                ...(closeSubTasks ? { close_sub_tasks: true } : {}),
            }),
        assign: (id: string, assignee_agent_id: string | null) =>
            patch<ITask>(`/tasks/${id}/assign`, { assignee_agent_id }),
        reorderSubTasks: (id: string, ids: string[]) =>
            put<void>(`/tasks/${id}/sub-tasks/order`, { ids }),
        delete: (id: string) => del(`/tasks/${id}`),
    },

    subTasks: {
        list: () => get<ISubTask[]>('/sub-tasks'),
        listForTask: (taskId: string) => get<ISubTask[]>(`/tasks/${taskId}/sub-tasks`),
        create: (taskId: string, data: Partial<ISubTask>) =>
            post<ISubTask>(`/tasks/${taskId}/sub-tasks`, { ...data, task_id: taskId }),
        // Composite — sub_task + task + project + related_links + activity +
        // agents. Backs SubTaskDetail.
        full: (id: string) => get<ISubTaskFullResponse>(`/sub-tasks/${id}/full`),
        update: (id: string, data: Partial<ISubTask>) => patch<ISubTask>(`/sub-tasks/${id}`, data),
        transition: (id: string, status: string, override = false) =>
            patch<ISubTask>(`/sub-tasks/${id}/status${override ? '?override=1' : ''}`, { status }),
        assign: (id: string, assignee_agent_id: string | null) =>
            patch<ISubTask>(`/sub-tasks/${id}/assign`, { assignee_agent_id }),
        delete: (id: string) => del(`/sub-tasks/${id}`),
    },

    issues: {
        // One round-trip view of Tasks + their Sub-tasks, with project +
        // agent dictionaries inlined. Backs Project Detail.
        tree: (opts: { projectId?: string | undefined } = {}) =>
            get<IIssueTreeResponse>(
                `/issues/tree${opts.projectId ? `?project_id=${encodeURIComponent(opts.projectId)}` : ''}`
            ),
    },

    comments: {
        list: (issueType: IssueType, issueId: string) =>
            get<IComment[]>(`/comments?issue_type=${issueType}&issue_id=${issueId}`),
        create: (data: Partial<IComment>) => post<IComment>('/comments', data),
        update: (id: number, body: string) => patch<IComment>(`/comments/${id}`, { body }),
        delete: (id: number) => del(`/comments/${id}`),
    },

    activity: {
        get: (issueType: IssueType, issueId: string) =>
            get<IActivityItem[]>(`/issues/${issueType}/${issueId}/activity`),
    },

    issueLinks: {
        list: (issueType: IssueType, issueId: string) =>
            get<IIssueLinkRow[]>(`/issues/${issueType}/${issueId}/links`),
        create: (
            issueType: IssueType,
            issueId: string,
            toType: IssueType,
            toId: string,
            relationType: 'relates_to' | 'depends_on' | 'tested_by' = 'relates_to'
        ) =>
            post<unknown>(`/issues/${issueType}/${issueId}/links`, {
                to_type: toType,
                to_id: toId,
                relation_type: relationType,
            }),
        delete: (linkId: number) => del(`/issues/links/${linkId}`),
    },

    // External (off-platform) links — currently scoped to GitHub PR URLs.
    // Detail pages read these via the composite `*-full` payload's
    // `external_links` field; manual add/remove flows go through this client.
    issueExternalLinks: {
        list: (issueType: IssueType, issueId: string) =>
            get<IItemExternalLink[]>(`/issues/${issueType}/${issueId}/external-links`),
        create: (
            issueType: IssueType,
            issueId: string,
            input: { url: string; link_kind: 'pull_request'; title?: string | null }
        ) =>
            post<IItemExternalLink>(`/issues/${issueType}/${issueId}/external-links`, {
                link_kind: input.link_kind,
                url: input.url,
                title: input.title ?? null,
            }),
        delete: (linkId: number) => del(`/issues/external-links/${linkId}`),
        // Re-checks every PR link's GitHub state synchronously and returns
        // the updated list (the plain list only refreshes stale rows lazily).
        refresh: (issueType: IssueType, issueId: string) =>
            post<IItemExternalLink[]>(`/issues/${issueType}/${issueId}/external-links/refresh`, {}),
    },

    notifications: {
        list: (opts?: {
            kind?: NotificationKind;
            external_status?: NotificationDeliveryStatus;
            limit?: number;
            before?: number;
            log?: boolean;
        }) => {
            const qs = new URLSearchParams();
            if (opts?.log) qs.set('log', 'true');
            if (opts?.kind) qs.set('kind', opts.kind);
            if (opts?.external_status) qs.set('external_status', opts.external_status);
            if (opts?.limit) qs.set('limit', String(opts.limit));
            if (opts?.before) qs.set('before', String(opts.before));
            const tail = qs.toString();
            return get<INotification[]>(`/notifications${tail ? `?${tail}` : ''}`);
        },
        markSent: (id: number) => patch<void>(`/notifications/${id}/sent`, {}),
        resend: (id: number) => post<INotification>(`/notifications/${id}/resend`, {}),
        cancel: (id: number) => post<INotification>(`/notifications/${id}/cancel`, {}),
        markAllRead: () => post<{ ok: true; changed: number }>('/notifications/mark-all-read', {}),
        markRead: (id: number) =>
            post<{ ok: true; changed: boolean }>(`/notifications/${id}/read`, {}),
    },

    push: {
        getVapidPublicKey: () =>
            get<{ publicKey: string | null }>('/push-subscriptions/vapid-public-key'),
        subscribe: (data: { endpoint: string; p256dh: string; auth: string; userAgent?: string }) =>
            post<{ ok: true }>('/push-subscriptions/subscribe', data),
        unsubscribe: (endpoint: string) =>
            post<void>('/push-subscriptions/unsubscribe', { endpoint }),
        test: () =>
            post<{ ok: boolean; subscriptions: number; delivered: number; error?: string }>(
                '/push-subscriptions/test',
                {}
            ),
    },

    reminders: {
        list: (q: { status?: ReminderStatus[]; limit?: number; offset?: number } = {}) => {
            const params = new URLSearchParams();
            if (q.status?.length) params.set('status', q.status.join(','));
            if (q.limit !== undefined) params.set('limit', String(q.limit));
            if (q.offset !== undefined) params.set('offset', String(q.offset));
            const qs = params.toString();
            return get<IReminder[]>(`/reminders${qs ? `?${qs}` : ''}`);
        },
        create: (input: SetReminderInput) => post<IReminder>('/reminders', input),
        update: (id: number, input: UpdateReminderInput) =>
            patch<IReminder>(`/reminders/${id}`, input),
        cancel: (id: number) => request<IReminder>(`/reminders/${id}`, { method: 'DELETE' }),
        hardDelete: (id: number) => request<void>(`/reminders/${id}?hard=1`, { method: 'DELETE' }),
        snooze: (id: number, minutes: number) =>
            post<IReminder>(`/reminders/${id}/snooze`, { minutes }),
        fires: (id: number, limit = 20) =>
            get<IReminderFire[]>(`/reminders/${id}/fires?limit=${limit}`),
    },

    scratchPad: {
        list: () => get<IScratchPad[]>('/scratch-pad'),
        get: (id: string) => get<IScratchPad>(`/scratch-pad/${id}`),
        create: (input: CreateScratchPadInput = {}) => post<IScratchPad>('/scratch-pad', input),
        update: (id: string, input: UpdateScratchPadInput) =>
            patch<IScratchPad>(`/scratch-pad/${id}`, input),
        delete: (id: string) => del(`/scratch-pad/${id}`),
    },

    guardrails: {
        list: () => get<{ rules: IGuardrailRule[]; published_at: string | null }>('/guardrails'),
        create: (data: {
            category: GuardrailCategory;
            rule_text: string;
            detail: string | null;
            severity: GuardrailSeverity;
        }) => post<IGuardrailRule>('/guardrails', data),
        update: (
            id: string,
            data: Partial<{
                category: GuardrailCategory;
                rule_text: string;
                detail: string | null;
                severity: GuardrailSeverity;
            }>
        ) => patch<IGuardrailRule>(`/guardrails/${id}`, data),
        remove: (id: string) => del(`/guardrails/${id}`),
        save: () => post<{ ok: true; published_at: string }>('/guardrails/save', {}),
    },

    projectGuardrails: {
        list: (projectId: string) => get<IProjectGuardrail[]>(`/projects/${projectId}/guardrails`),
        create: (
            projectId: string,
            data: {
                title: string;
                body_md: string;
                icon?: string;
                enabled?: number;
                sort_order?: number;
            }
        ) => post<IProjectGuardrail>(`/projects/${projectId}/guardrails`, data),
        update: (
            projectId: string,
            id: string,
            data: Partial<{
                title: string;
                body_md: string;
                icon: string;
                enabled: number;
                sort_order: number;
            }>
        ) => patch<IProjectGuardrail>(`/projects/${projectId}/guardrails/${id}`, data),
        toggle: (projectId: string, id: string, enabled: number) =>
            patch<IProjectGuardrail>(`/projects/${projectId}/guardrails/${id}/toggle`, { enabled }),
        remove: (projectId: string, id: string) => del(`/projects/${projectId}/guardrails/${id}`),
    },

    // Phase 1.5b — Scripts as first-class entities, independent of rules.
    guardrailScripts: {
        list: () => get<IGuardrailScript[]>('/guardrail-scripts'),
        create: (data: {
            name: string;
            description?: string;
            body_sh: string;
            body_ps1: string;
            sort_order?: number;
        }) => post<IGuardrailScript>('/guardrail-scripts', data),
        update: (
            id: string,
            data: Partial<{
                name: string;
                description: string;
                body_sh: string;
                body_ps1: string;
                sort_order: number;
            }>
        ) => patch<IGuardrailScript>(`/guardrail-scripts/${id}`, data),
        remove: (id: string) => del(`/guardrail-scripts/${id}`),
    },

    projectGuardrailScripts: {
        list: (projectId: string) =>
            get<IProjectGuardrailScript[]>(`/projects/${projectId}/guardrail-scripts`),
        create: (
            projectId: string,
            data: {
                name: string;
                description?: string;
                body_sh: string;
                body_ps1: string;
                sort_order?: number;
            }
        ) => post<IProjectGuardrailScript>(`/projects/${projectId}/guardrail-scripts`, data),
        update: (
            projectId: string,
            id: string,
            data: Partial<{
                name: string;
                description: string;
                body_sh: string;
                body_ps1: string;
                sort_order: number;
            }>
        ) => patch<IProjectGuardrailScript>(`/projects/${projectId}/guardrail-scripts/${id}`, data),
        remove: (projectId: string, id: string) =>
            del(`/projects/${projectId}/guardrail-scripts/${id}`),
    },

    search: {
        // P14 — server-side FTS + filter pushdown for the Search page. The
        // route returns the full per-row shape needed to render, so the
        // page no longer maintains a per-entity client corpus.
        query: (params: {
            q?: string;
            type?: string[];
            project_id?: string[];
            agent_id?: string[];
            status?: string;
            updated?: string;
            // Task 2 — required-labels containment filter.
            labels?: string[];
            limit?: number;
        }) => {
            const qs = new URLSearchParams();
            if (params.q && params.q.trim().length >= 2) qs.set('q', params.q.trim());
            if (params.type && params.type.length > 0) qs.set('type', params.type.join(','));
            if (params.project_id && params.project_id.length > 0)
                qs.set('project_id', params.project_id.join(','));
            if (params.agent_id && params.agent_id.length > 0)
                qs.set('agent_id', params.agent_id.join(','));
            if (params.status) qs.set('status', params.status);
            if (params.updated) qs.set('updated', params.updated);
            if (params.labels && params.labels.length > 0)
                qs.set('labels', params.labels.join(','));
            if (params.limit) qs.set('limit', String(params.limit));
            return get<
                Array<{
                    issue_type: string;
                    issue_id: string;
                    title: string;
                    description: string;
                    status: string;
                    project_id: string;
                    assignee_agent_id: string | null;
                    updated_at: string;
                    rank: number;
                }>
            >(`/search?${qs.toString()}`);
        },
        transcripts: (params: {
            q: string;
            kind?: Array<'run' | 'terminal'>;
            project_id?: string[];
            agent_id?: string[];
            updated?: string;
            limit?: number;
        }) => {
            const qs = new URLSearchParams({ q: params.q.trim() });
            if (params.kind?.length) qs.set('kind', params.kind.join(','));
            if (params.project_id?.length) qs.set('project_id', params.project_id.join(','));
            if (params.agent_id?.length) qs.set('agent_id', params.agent_id.join(','));
            if (params.updated) qs.set('updated', params.updated);
            if (params.limit) qs.set('limit', String(params.limit));
            return get<TranscriptHitRow[]>(`/search/transcripts?${qs.toString()}`);
        },
    },

    run: {
        trigger: (agent_id: string, issue_type: IssueType | null, issue_id: string | null) =>
            post<{ runId: string }>('/run', { agent_id, issue_type, issue_id }),
        get: (id: string, opts?: { since?: number }) => {
            const qs =
                typeof opts?.since === 'number' && Number.isFinite(opts.since)
                    ? `?since=${opts.since}`
                    : '';
            return get<IAgentRun>(`/run/${id}${qs}`);
        },
        transcriptUrl: (id: string) => `${BASE}/run/${encodeURIComponent(id)}/transcript`,
        list: (opts?: {
            issue_type?: IssueType;
            issue_id?: string;
            project_id?: string;
            /** Only runs in these statuses. */
            status?: RunStatus[];
            limit?: number;
        }) => {
            const params = new URLSearchParams();
            if (opts?.issue_type) params.set('issue_type', opts.issue_type);
            if (opts?.issue_id) params.set('issue_id', opts.issue_id);
            if (opts?.project_id) params.set('project_id', opts.project_id);
            if (opts?.status?.length) params.set('status', opts.status.join(','));
            if (opts?.limit) params.set('limit', String(opts.limit));
            const qs = params.toString();
            return get<IAgentRun[]>(`/run${qs ? `?${qs}` : ''}`);
        },
        // P9 — Delete a run row. Server cascades reviewer child runs
        // (parent_run_id FK) and resets the attached item back to
        // `ready` with assignee cleared so the dispatcher can pick it
        // up again on the next tick. Used by the Runs tab trash icon.
        delete: (id: string) => del(`/run/${id}`),
        // Workstream #6 — UI-driven stop-a-run. Flips status to
        // `cancelled`, kills the live subprocess (best-effort), and
        // skips the on-pass handoff so the chain doesn't auto-advance
        // on half-done work. The post-run hook still pushes committed
        // bytes + cleans up the worktree.
        stop: (id: string) =>
            post<{
                runId: string;
                // Usually `cancelled`. In a race where the runner
                // finalised the row between our SELECT and UPDATE,
                // the server re-reads the actual row and returns the
                // real terminal status — could be `completed` or
                // `error`. The UI just applies whatever lands.
                status: 'cancelled' | 'completed' | 'error';
                killedSubprocess: boolean;
                pidKilled: number | null;
            }>(`/run/${id}/stop`, {}),
    },

    // 2026-06-22 — Terminal v1. PTY-backed Claude Code sessions hosted in
    // the web app. Streaming PTY bytes go over a separate WebSocket; this
    // block only covers REST control. See useCliSessionStream for the WS
    // hook + the TerminalXterm component for the xterm.js wiring.
    cli: {
        // Whether each agent CLI's binary is runnable on the API host — backs
        // the "not installed" warnings on agent + marketplace surfaces.
        availability: () => get<ICliAvailability[]>('/cli/availability'),
        sessions: {
            list: (opts?: { project_id?: string; standalone?: boolean }) => {
                const params = new URLSearchParams();
                if (opts?.project_id) params.set('project_id', opts.project_id);
                if (opts?.standalone !== undefined)
                    params.set('standalone', String(opts.standalone));
                const qs = params.toString();
                return get<ICliSession[]>(`/cli/sessions${qs ? `?${qs}` : ''}`);
            },
            get: (id: string) => get<ICliSession>(`/cli/sessions/${id}`),
            create: (input: CliSessionCreateInput) => post<ICliSession>('/cli/sessions', input),
            // Standalone terminals — a PTY on a folder the Owner picked, with
            // no project and no worktree. Separate endpoint (not a flag on
            // `create`) because the server-side payloads are disjoint.
            createStandalone: (input: CliSessionStandaloneCreateInput) =>
                post<ICliSession>('/cli/sessions/standalone', input),
            pause: (id: string) => post<ICliSession>(`/cli/sessions/${id}/pause`, {}),
            resume: (id: string) => post<ICliSession>(`/cli/sessions/${id}/resume`, {}),
            preflightStop: (id: string) =>
                post<CliSessionPreflightStopResponse>(`/cli/sessions/${id}/preflight-stop`, {}),
            stop: (id: string, input: CliSessionStopInput) =>
                post<CliSessionStopResponse>(`/cli/sessions/${id}/stop`, input),
            // Diff review for the Stop modal. GET (not POST like
            // preflightStop) because both are pure reads, so React Query can
            // cache them — per-file patches especially, since a worktree
            // snapshot is immutable for the modal's lifetime.
            diff: (id: string) => get<CliSessionDiffSummaryResponse>(`/cli/sessions/${id}/diff`),
            diffFile: (
                id: string,
                q: { scope: CliSessionDiffScopeName; path: string; context?: number }
            ) => {
                const params = new URLSearchParams({ scope: q.scope, path: q.path });
                if (q.context !== undefined) params.set('context', String(q.context));
                return get<CliSessionFilePatchResponse>(
                    `/cli/sessions/${id}/diff/file?${params.toString()}`
                );
            },
            transcript: (id: string) =>
                get<ICliSessionTranscriptResponse>(`/cli/sessions/${id}/transcript`),
            transcriptDownloadUrl: (id: string) =>
                `${BASE}/cli/sessions/${encodeURIComponent(id)}/transcript?download=1`,
            delete: (id: string) => del(`/cli/sessions/${id}`),
        },
    },

    // ADR 0014 — workflows own orchestration: a graph of agents run back-to-back
    // in one workflow run. PATCH answers 400 with `details.graph_errors` when
    // the graph is invalid.
    workflows: {
        list: (projectId?: string) =>
            get<IWorkflow[]>(
                `/workflows${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`
            ),
        templates: () => get<IWorkflowTemplate[]>('/workflows/templates'),
        // Bundles: the workflow + its sub-workflows + every agent they use.
        exportZipUrl: (id: string) => apiUrl(`/workflows/${encodeURIComponent(id)}/export`),
        templateExportZipUrl: (id: string) =>
            apiUrl(`/workflows/templates/${encodeURIComponent(id)}/export`),
        importZip: (file: File, projectId: string) => {
            const fd = new FormData();
            // The server only sees fields sent before the file part.
            fd.append('project_id', projectId);
            fd.append('file', file);
            return postForm<IWorkflowImportResult>('/workflows/import', fd);
        },
        get: (id: string) => get<IWorkflow>(`/workflows/${id}`),
        // Re-take the marketplace source. Replaces the graph, so it is always
        // the Owner's explicit call — never fired automatically from a read.
        upgrade: (id: string) =>
            post<IWorkflow>(`/workflows/${encodeURIComponent(id)}/upgrade`, {}),
        create: (input: CreateWorkflowInput) => post<IWorkflow>('/workflows', input),
        createFromTemplate: (templateId: string, projectId: string) =>
            post<IWorkflow>('/workflows/from-template', {
                template_id: templateId,
                project_id: projectId,
            }),
        update: (id: string, input: UpdateWorkflowInput) =>
            patch<IWorkflow>(`/workflows/${id}`, input),
        delete: (id: string) => del(`/workflows/${id}`),
        runs: (id: string) => get<IWorkflowRunSummary[]>(`/workflows/${id}/runs`),
        startRun: (id: string, itemId?: string, opts: { fromSubtasks?: boolean } = {}) =>
            post<{ run_id: string }>(`/workflows/${id}/runs`, {
                ...(itemId ? { item_id: itemId } : {}),
                ...(opts.fromSubtasks ? { from_subtasks: true } : {}),
            }),
        itemRuns: (itemId: string) => get<IWorkflowRunSummary[]>(`/items/${itemId}/workflow-runs`),
        setItemWorkflow: (itemId: string, workflowId: string | null) =>
            put<void>(`/items/${itemId}/workflow`, { workflow_id: workflowId }),
        queueItems: (workflowId: string, itemIds: string[]) =>
            post<IBulkQueueResult>(`/workflows/${encodeURIComponent(workflowId)}/queue`, {
                item_ids: itemIds,
            }),
        // Stores the export bundle in the Marketplace; again replaces the entry.
        publish: (id: string) =>
            post<IPublishedWorkflow>(`/workflows/${encodeURIComponent(id)}/publish`, {}),
    },

    // Workflows the Owner published to the Marketplace (each stores its bundle).
    publishedWorkflows: {
        list: () => get<IPublishedWorkflow[]>('/marketplace/workflows'),
        get: (id: string) =>
            get<IPublishedWorkflowDetail>(`/marketplace/workflows/${encodeURIComponent(id)}`),
        exportZipUrl: (id: string) =>
            apiUrl(`/marketplace/workflows/${encodeURIComponent(id)}/export`),
        use: (id: string, projectId: string) =>
            post<IWorkflowImportResult>(`/marketplace/workflows/${encodeURIComponent(id)}/use`, {
                project_id: projectId,
            }),
        unpublish: (id: string) => del(`/marketplace/workflows/${encodeURIComponent(id)}`),
    },

    // Agent tests (ADR 0023) — what makes "does this agent work?" answerable
    // without a terminal.
    evals: {
        /** Stored golden-set scorecards, newest first. Org admins only. */
        scorecards: () => get<EvalScorecardSummary[]>('/evals/scorecards'),
        scorecard: (id: string) => get<EvalScorecard>(`/evals/scorecards/${encodeURIComponent(id)}`),
    },
    agentTests: {
        list: (agentId: string) => get<AgentTest[]>(`/agents/${agentId}/tests`),
        costEstimate: (agentId: string, nRuns = 1) =>
            get<AgentCostEstimate>(`/agents/${agentId}/cost-estimate?n=${nRuns}`),
        create: (
            agentId: string,
            body: {
                /** Null/absent: unpinned — runs in the Tests sandbox by default. */
                project_id?: string | null;
                repo_id?: string | null;
                name: string;
                item_template: AgentTestItemTemplate;
                expectations?: AgentTestExpectations;
            }
        ) => post<AgentTest>(`/agents/${agentId}/tests`, body),
        update: (
            testId: string,
            body: {
                project_id?: string | null;
                repo_id?: string | null;
                name?: string;
                item_template?: AgentTestItemTemplate;
                expectations?: AgentTestExpectations;
            }
        ) => patch<AgentTest>(`/agent-tests/${testId}`, body),
        remove: (testId: string) => del(`/agent-tests/${testId}`),
        run: (
            testId: string,
            body: {
                n_runs?: number;
                label?: string;
                project_id?: string;
                repo_id?: string | null;
                /** Run in the Tests sandbox project, whatever the fixture is pinned to. */
                sandbox?: boolean;
            } = {}
        ) => post<AgentTestBatch>(`/agent-tests/${testId}/run`, body),
        /** Every fixture this agent has, in one press, under one label. */
        runSuite: (
            agentId: string,
            body: {
                n_runs?: number;
                label?: string;
                project_id?: string;
                repo_id?: string | null;
                /** Run in the Tests sandbox project, whatever the fixture is pinned to. */
                sandbox?: boolean;
            } = {}
        ) => post<AgentTestBatch[]>(`/agents/${agentId}/test-suite/runs`, body),
        /** Is this agent qualified, and is that still true of the agent as it is now? */
        qualification: (agentId?: string) =>
            get<AgentQualification[]>(
                agentId
                    ? `/agent-qualification?agent_id=${encodeURIComponent(agentId)}`
                    : '/agent-qualification'
            ),
        runs: (testId: string) => get<AgentTestRun[]>(`/agent-tests/${testId}/runs`),
        /** The same runs, folded into the batches the Owner actually pressed. */
        batches: (testId: string, limit?: number) =>
            get<AgentTestBatch[]>(
                `/agent-tests/${testId}/batches${limit ? `?limit=${limit}` : ''}`
            ),
        /** ATL-140 — what this agent's own runs already prove. */
        performance: (agentId: string) => get<AgentPerformance>(`/agents/${agentId}/performance`),
        /** Every agent side by side, plus what the fleet delivered. */
        fleetPerformance: (days: FleetWindowDays) =>
            get<FleetPerformance>(`/agents/performance?days=${days}`),
        /** ADR 0023 phase 4 — the tests this agent ships with. */
        starter: (agentId: string) => get<StarterTest[]>(`/agents/${agentId}/starter-tests`),
        /** ADR 0023 phase 3 — fixtures pointed at a whole workflow. */
        forWorkflow: (workflowId: string) => get<AgentTest[]>(`/workflows/${workflowId}/tests`),
        createForWorkflow: (
            workflowId: string,
            body: {
                project_id: string;
                repo_id?: string | null;
                suite?: string | null;
                name: string;
                item_template: AgentTestItemTemplate;
                expectations?: AgentTestExpectations;
            }
        ) => post<AgentTest>(`/workflows/${workflowId}/tests`, body),
        /** ATL-173 — fixtures of this workflow that are waiting on an answer. */
        parked: (workflowId: string) =>
            get<ParkedFixture[]>(`/workflows/${workflowId}/evals/parked`),
    },

    workflowRuns: {
        get: (id: string) => get<IWorkflowRunDetail>(`/workflow-runs/${id}`),
        stop: (id: string) => post<IWorkflowRunDetail>(`/workflow-runs/${id}/stop`, {}),
        resume: (id: string) => post<IWorkflowRunDetail>(`/workflow-runs/${id}/resume`, {}),
        // For-each bulk actions; each answers a count and the run page reloads.
        foreachCancelWaiting: (id: string) =>
            post<{ cancelled: number }>(`/workflow-runs/${id}/foreach/cancel-waiting`, {}),
        foreachRetryFailed: (id: string) =>
            post<{ started: number }>(`/workflow-runs/${id}/foreach/retry-failed`, {}),
        // Gate nodes spawn no agent, so they have no `agent_runs` row and no
        // place on the steps list. Their verdicts come from their own route.
        gateResults: (id: string) => get<GateResultRow[]>(`/workflow-runs/${id}/gate-results`),
        // The run's code changes per repo, then one file's patch on demand.
        diff: (id: string) => get<WorkflowRunDiffResponse>(`/workflow-runs/${id}/diff`),
        diffFile: (
            id: string,
            q: { repoId: string; scope: CliSessionDiffScopeName; path: string; context: number }
        ) => {
            const params = new URLSearchParams({
                repo_id: q.repoId,
                scope: q.scope,
                path: q.path,
                context: String(q.context),
            });
            return get<CliSessionFilePatchResponse>(
                `/workflow-runs/${id}/diff/file?${params.toString()}`
            );
        },
    },

    // What each workflow is running and has queued (the /queue page).
    workflowQueue: {
        get: (projectId?: string) =>
            get<IWorkflowQueue>(
                `/workflow-queue${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`
            ),
    },
};
