// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import { AGENT_KIND_SLUGS, ANALYTICS_WINDOWS } from '../types/index.js';
import { AGENT_CLIS } from '../cli/index.js';
import { normalizeStatusInput } from '../status-machine/index.js';
import { BRANCH_PREFIX_RE_SOURCE } from '../constants/index.js';

export const AgentCliSchema = z.enum(AGENT_CLIS);
// On Windows the CLI is spawned as `cmd.exe /c <bin> ...args` and node-pty only quotes args with spaces,
// so a model name must not carry a cmd metacharacter (`sonnet&calc` would run a second command).
export const MODEL_NAME_RE = /^[A-Za-z0-9._:/\[\]@-]+$/;
const ModelNameSchema = z.string().min(1).max(80).regex(MODEL_NAME_RE, 'Not a model name');
// Stored links are rendered as hrefs, so a `javascript:` URL must never get in.
const HttpUrlSchema = z.string().url().max(2_000).regex(/^https?:\/\//i, 'Use an http(s) URL');
export const AgentStatusSchema = z.enum(['active', 'inactive']);
export const AgentCategorySchema = z.enum(['software-dev', 'marketing', 'content', 'design']);
// Task 6 — reasoning-effort knob. Both `claude` and `copilot` CLIs accept
// `--effort` / `--reasoning-effort` with this exact value set (verified
// live via `copilot --help` and code.claude.com/docs/en/cli-reference).
// Stored per-agent; threaded into the spawn args in agent-runner.ts.
export const AgentEffortSchema = z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
export const AgentKindSlugSchema = z.enum(
    AGENT_KIND_SLUGS as readonly [(typeof AGENT_KIND_SLUGS)[number], ...(typeof AGENT_KIND_SLUGS)[number][]],
);

// A08 — SDLC role catalog enum. Must stay in sync with `SdlcRole` and
// `SDLC_ROLES` in types/index.ts and the seed rows in migration 025.
export const SdlcRoleSchema = z.enum([
    'po',
    'spec-writer',
    'engineer',
    'qa',
    'architect',
    'tester',
    'automation',
    'devops',
    'security',
    'designer',
    'docs',
]);

// A08 — `PATCH /api/roles/:id` body. Edits only the default prompt
// (and the optional description). `default_status` and `sort_order` are
// catalog-shape fields, not Owner-tunable knobs; changing those would
// need a migration. The catalog id is the URL parameter, not the body.
export const UpdateRoleSchema = z
    .object({
        default_prompt_md: z.string().max(100_000).optional(),
        description: z.string().max(2000).optional(),
        label: z.string().min(1).max(80).optional(),
    })
    .strict();
export const IssueTypeSchema = z.enum(['task', 'sub_task']);
// Must match the DB CHECK constraint on `agent_runs.status` (see migration
// 005_environment_secrets_and_setup_runner.ts which added `setup_failed`)
// AND the RunStatus type in ../types/index.ts. Previously the enum was
// stuck at the pre-setup-runner five-value shape; any route or service
// using this schema to validate rows or filter params would reject
// legitimate `setup_failed` rows.
export const RunStatusSchema = z.enum([
    'queued',
    'in_progress',
    'completed',
    'error',
    'cancelled',
    'setup_failed',
]);

export const IssueStatusSchema = z.enum([
    'draft',
    'ready',
    'in_progress',
    'waiting_for_info',
    'in_review',
    'done',
]);

// Sub-tasks share the unified status enum. Keep this export as an alias so
// existing import sites stay valid.
export const SubTaskStatusSchema = IssueStatusSchema;

export const IssuePrioritySchema = z.enum(['low', 'normal', 'high', 'urgent']);

export const AgentChecklistItemInputSchema = z.object({
    label: z.string().min(1).max(500),
    sort_order: z.number().int().default(0),
    required: z.boolean().default(true),
});

// ADR 0014 — an agent is prompt + memory + checklist + CLI config. Schedule,
// routing and git delivery belong to the workflows that use it.
const AgentCoreFieldsSchema = {
    name: z.string().min(1).max(100),
    category: AgentCategorySchema,
    cli: AgentCliSchema,
    model: ModelNameSchema,
    // Task 6 — reasoning-effort knob. Required with a sensible default so
    // every agent record carries one value; spawn args pick it up
    // unconditionally for both CLIs.
    effort: AgentEffortSchema.default('medium'),
    framework: z.string().default(''),
    prompt_md: z.string().default(''),
    status: AgentStatusSchema.optional(),
    accent_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
    sort_order: z.number().int().default(0),
    description: z.string().default(''),
    designation: z.string().default(''),
    // A08 — Foreign key into the SDLC role catalog. Optional; autonomous
    // agents leave this null and rely on `kind_slug` instead.
    role_id: SdlcRoleSchema.nullable().optional(),
    glyph: z.string().default(''),
    // Theme 09 — autonomous-agent archetype tag. 'custom' for user-created.
    kind_slug: AgentKindSlugSchema.optional(),
    // Theme 09 — JSONB blob of per-archetype config. Unstructured at the
    // boundary; per-kind shape lives in @atlas/shared/agents/settings-schemas
    // and is validated by the service layer when appropriate.
    settings_json: z.record(z.string(), z.unknown()).optional(),
};

export const CreateAgentSchema = z.object({
    id: z.string().min(1).optional(),
    ...AgentCoreFieldsSchema,
    checklists: z.array(AgentChecklistItemInputSchema).optional(),
});

export const UpdateAgentSchema = z
    .object({
        name: z.string().min(1).max(100).optional(),
        category: AgentCategorySchema.optional(),
        cli: AgentCliSchema.optional(),
        model: ModelNameSchema.optional(),
        effort: AgentEffortSchema.optional(),
        framework: z.string().optional(),
        prompt_md: z.string().optional(),
        status: AgentStatusSchema.optional(),
        accent_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
        sort_order: z.number().int().optional(),
        description: z.string().optional(),
        designation: z.string().optional(),
        // A08 — Re-pointing an agent at a different SDLC role. Set to null
        // to detach (treats the agent as autonomous-style with no role).
        role_id: SdlcRoleSchema.nullable().optional(),
        glyph: z.string().optional(),
        // Theme 08 — per-agent memory regeneration cadence (run count
        // before automatic regen fires). DB CHECK enforces 1..100.
        memory_cadence: z.number().int().min(1).max(100).optional(),
        // Theme 09 — autonomous-agent archetype tag. Boundary-unstructured.
        kind_slug: AgentKindSlugSchema.optional(),
        // Theme 09 — JSONB blob of per-archetype config; unstructured here.
        settings_json: z.record(z.string(), z.unknown()).optional(),
        checklists: z.array(AgentChecklistItemInputSchema).optional(),
    })
    .strict();

export const AgentChecklistsPutSchema = z.object({
    items: z.array(AgentChecklistItemInputSchema),
});

export const AgentMemorySourceSchema = z.enum(['ai-generated', 'manual-edit']);

// `mode` lets the MCP `updateAgentMemory` tool either overwrite the
// full body (`'replace'`, default) or surgically append a lesson under
// `## Course corrections` (`'append'`).
export const AgentMemoryUpdateSchema = z.object({
    body_md: z.string().max(100_000),
    mode: z.enum(['replace', 'append']).default('replace'),
});

// Theme 08 — RAG audit / index surfaces.
export const MemoryRegenerationTriggerSchema = z.enum([
    'manual',
    'cadence',
    'high_signal',
    'mcp_update',
]);

export const RunAgentSchema = z.object({
    agent_id: z.string().min(1),
    issue_type: IssueTypeSchema,
    issue_id: z.string().min(1),
});

export const IssueKeyPrefixSchema = z
    .string()
    .regex(/^[A-Z]{3}$/, 'Issue key prefix must be exactly 3 uppercase letters');

// Follow-up audit: bring Create* schemas to `.strict()` parity with their
// Update* siblings so unknown keys become 400s at the boundary instead of
// being silently dropped by Zod's default `.strip()`. A typo like
// `assigne_agent_id` in a client payload would otherwise 200-succeed with
// the field never landing — insidious drift bug that shows up as "the
// server just isn't saving my change" with no error surface.
export const CreateProjectSchema = z
    .object({
        name: z.string().trim().min(1).max(200),
        issue_key_prefix: IssueKeyPrefixSchema,
        description: z.string().default(''),
        status: z.string().default('active'),
    })
    .strict();

// Jira bridge: Jira status names per Atlas status. A Jira status may belong to
// only one Atlas status. Ready needs at least one (it decides what imports and
// queues); Draft is optional — a To Do / In Progress / Done board has no
// separate backlog column, so its issues import straight to Ready.
const JiraStatusNames = z.array(z.string().trim().min(1).max(100)).max(30);
export const JiraStatusMapSchema = z
    .object({
        draft: JiraStatusNames,
        ready: JiraStatusNames,
        in_progress: JiraStatusNames,
        waiting_for_info: JiraStatusNames,
        in_review: JiraStatusNames,
        done: JiraStatusNames,
    })
    .strict()
    .superRefine((m, ctx) => {
        if (m.ready.length === 0) ctx.addIssue({ code: 'custom', path: ['ready'], message: 'Map at least one Jira status to Ready' });
        const seen = new Map<string, string>();
        for (const [atlas, names] of Object.entries(m)) {
            for (const n of names) {
                const k = n.toLowerCase();
                const other = seen.get(k);
                if (other && other !== atlas) {
                    ctx.addIssue({ code: 'custom', path: [atlas], message: `"${n}" is already mapped to ${other}` });
                }
                seen.set(k, atlas);
            }
        }
    });

/**
 * A toolchain name a project can require (`java`, `dotnet`, `g++`): lowercase, as `ATLAS_RUNNER_TOOLS` takes it.
 * `@__PURE__` on the new schemas: the web bundle keeps any top-level call it cannot prove pure.
 */
export const RunnerToolNameSchema = /* @__PURE__ */ z.string().regex(/^[a-z0-9][a-z0-9._+-]{0,39}$/);
export const RequiredToolsSchema = /* @__PURE__ */ z.array(RunnerToolNameSchema).max(20);

export const UpdateProjectSchema = /* @__PURE__ */ z
    .object({
        name: z.string().trim().min(1).max(200).optional(),
        description: z.string().optional(),
        status: z.string().min(1).optional(),
        guardrails_md: z.string().optional(),
        // null clears it. Must name an item-workflow of this project or a global one.
        default_workflow_id: z.string().min(1).nullable().optional(),
        // null clears it (back to "Jira status ignored").
        jira_status_map: JiraStatusMapSchema.nullable().optional(),
        // null takes the project out of its team.
        team_id: z.string().min(1).nullable().optional(),
        branch_prefix: z.string().regex(new RegExp(BRANCH_PREFIX_RE_SOURCE), 'Lowercase letters, digits, ".", "_" or "-", no slash').optional(),
        shared_runners: z.boolean().optional(),
        required_tools: RequiredToolsSchema.optional(),
    })
    .strict();

// Task 1 — labels reused across every item create/update schema. Cap of
// 20 labels per item, 40 chars each — enforced at the route layer
// because every storage path goes through these schemas.
export const ItemLabelsSchema = z
    .array(z.string().trim().min(1).max(40))
    .max(20)
    .default([]);
export const ItemLabelsOptionalSchema = z
    .array(z.string().trim().min(1).max(40))
    .max(20)
    .optional();

// A Task's repos (ADR 0017); [] = the project's primary repo.
const TaskRepoIdsSchema = z.array(z.string().min(1)).max(20);

export const CreateTaskSchema = z
    .object({
        project_id: z.string().min(1),
        title: z.string().min(1).max(500),
        description: z.string().default(''),
        acceptance_criteria: z.string().default(''),
        priority: IssuePrioritySchema.default('normal'),
        reporter_agent_id: z.string().nullable().default(null),
        assignee_agent_id: z.string().nullable().default(null),
        labels: ItemLabelsSchema,
        repo_ids: TaskRepoIdsSchema.default([]),
        // Queue the new Task on this workflow (draft → ready), exactly as the
        // detail rail's Workflow select does. Omitted leaves it unqueued.
        workflow_id: z.string().min(1).optional(),
    })
    .strict();

// `worktree_branch` follows the canonical `<prefix>/<role>/<id>` shape, where
// the prefix is the project's `branch_prefix` (default `atlas`). The regex
// matches the pattern the orchestrator validates against in
// `packages/api/src/services/worktree-orchestrator.ts` (kept in lockstep —
// change one, change the other).
export const WORKTREE_BRANCH_RE_SOURCE = '^[a-z0-9][a-z0-9._-]*/[a-z][a-z0-9-]*/[A-Za-z0-9._-]+$';
const WORKTREE_BRANCH_SCHEMA = z.string().regex(new RegExp(WORKTREE_BRANCH_RE_SOURCE));

export const UpdateTaskSchema = z
    .object({
        title: z.string().min(1).max(500).optional(),
        description: z.string().optional(),
        acceptance_criteria: z.string().optional(),
        priority: IssuePrioritySchema.optional(),
        reporter_agent_id: z.string().nullable().optional(),
        spec_md: z.string().nullable().optional(),
        pr_url: HttpUrlSchema.nullable().optional(),
        // The Owner can point a Task at an existing branch; null clears it.
        worktree_branch: WORKTREE_BRANCH_SCHEMA.nullable().optional(),
        labels: ItemLabelsOptionalSchema,
        repo_ids: TaskRepoIdsSchema.optional(),
        /** Project admins reassign the Task owner (a person on the project). */
        owner_user_id: z.string().min(1).optional(),
    })
    .strict();

export const CreateSubTaskSchema = z
    .object({
        task_id: z.string().min(1),
        title: z.string().min(1).max(500),
        description: z.string().default(''),
        acceptance_criteria: z.string().default(''),
        priority: IssuePrioritySchema.default('normal'),
        status: IssueStatusSchema.optional(),
        assignee_agent_id: z.string().nullable().optional(),
        reporter_agent_id: z.string().nullable().optional(),
        labels: ItemLabelsSchema,
    })
    .strict();

export const UpdateSubTaskSchema = z
    .object({
        title: z.string().min(1).max(500).optional(),
        description: z.string().optional(),
        acceptance_criteria: z.string().optional(),
        priority: IssuePrioritySchema.optional(),
        labels: ItemLabelsOptionalSchema,
    })
    .strict();

export const CreateIssueLinkSchema = z.object({
    to_type: IssueTypeSchema,
    to_id: z.string().min(1),
    // Optional in the body — route defaults to `relates_to` when omitted.
    // `tested_by` is directed (from = QA sub-task, to = dev sub-task) and is
    // intended for PO Writer / agents, not the user-facing add-link picker.
    relation_type: z.enum(['relates_to', 'depends_on', 'tested_by']).optional(),
});

// External link (off-platform URL) attached to an item. Today only PR URLs
// are wired up; the link_kind enum is the schema's expansion seam — relax
// the CHECK constraint + add the value here when adding a new kind.
export const CreateItemExternalLinkSchema = z.object({
    link_kind: z.enum(['pull_request']),
    url: HttpUrlSchema,
    // Optional metadata. The orchestrator passes the title it fetched via
    // `gh pr view`; manual UI submissions can leave it null and the server
    // attempts a best-effort `gh pr view` lookup.
    title: z.string().max(500).nullable().optional(),
});

export const CreateCommentSchema = z.object({
    author: z.enum(['owner', 'agent']),
    agent_id: z.string().nullable().default(null),
    issue_type: IssueTypeSchema,
    issue_id: z.string().min(1),
    body: z.string().min(1),
});

export const UpdateCommentSchema = z.object({
    body: z.string().min(1).max(50_000),
});

// A12 — POST /api/issues/:type/:id/reply body. `author` defaults to 'owner'
// because the canonical caller is the Owner posting via an external Claude /
// MCP-aware CLI. Agents posting through the runner already use the
// commentsService.create() path directly; they can still call this endpoint
// with `author: 'agent', agent_id: '...'` if they want context loaded.
export const ReplyToItemSchema = z
    .object({
        body: z.string().min(1),
        author: z.enum(['owner', 'agent']).optional().default('owner'),
        agent_id: z.string().nullable().optional().default(null),
    })
    .refine((v) => v.author !== 'agent' || !!v.agent_id, {
        message: "agent_id is required when author === 'agent'",
        path: ['agent_id'],
    });

// POST /api/issues/:type/:id/history/prune body. Agents that manage a
// long-lived tracking item (e.g. atl-weekly-automation on ATL-1) invoke
// this via the MCP `update_item` action `remove_history` to drop stale
// comments + issue_events older than a cutoff timestamp. `before_time`
// is an ISO 8601 datetime — everything strictly before it is deleted,
// regardless of author. The row exactly at the boundary is preserved.
export const PruneItemHistorySchema = z.object({
    before_time: z.string().datetime({ offset: true }),
});

// ── Identity (Atlas Enterprise) ─────────────────────────────────────

export const SsoConfigSchema = z.object({
    issuer: z.url(),
    client_id: z.string().min(1),
    client_secret: z.string().min(1),
    allowed_domains: z.array(z.string().trim().min(1)).min(1),
    admin_group: z.string().min(1),
    // Space-separated scope tokens (RFC 6749 §3.3 scope-token chars), or blank.
    groups_scope: z
        .string()
        .trim()
        .max(200)
        .regex(/^(?:[\x21\x23-\x5B\x5D-\x7E]+(?: [\x21\x23-\x5B\x5D-\x7E]+)*)?$/)
        .optional(),
    groups_claim: z.string().trim().min(1).max(200).optional(),
});

// Not `Intl.supportedValuesOf('timeZone')`: that list is canonical names only
// and (Node 24 / V8) omits `UTC` and `Asia/Kolkata`, which browsers report.
// The formatter accepts exactly the zones the quiet-hours math can use.
function isValidTimeZone(tz: string): boolean {
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}
const TimeZoneSchema = z.string().refine(isValidTimeZone, 'Unknown IANA time zone');

export const SetupSchema = z.object({
    setup_token: z.string().min(1),
    admin: z.object({
        email: z.email(),
        display_name: z.string().trim().min(1).max(100),
        password: z.string().min(12).max(256),
    }),
    org_name: z.string().trim().min(1).max(200),
    scheduling_timezone: TimeZoneSchema,
    oidc: SsoConfigSchema.optional(),
});

/** POST /api/auth/password — the signed-in person replaces their own password. */
export const ChangePasswordSchema = z.object({
    current_password: z.string().min(1).max(256),
    new_password: z.string().min(12).max(256),
});

/** POST /api/admin/users — no password = an SSO account, linked on its first verified login. */
export const AdminCreateUserSchema = z.object({
    email: z.email(),
    display_name: z.string().trim().min(1).max(100),
    org_role: z.enum(['admin', 'member']).default('member'),
    password: z.string().min(12).max(256).optional(),
});

/** PATCH /api/admin/users/:id. `password` resets a local (break-glass) account's password. */
export const AdminUpdateUserSchema = z
    .object({
        org_role: z.enum(['admin', 'member']),
        status: z.enum(['active', 'deactivated']),
        manager_id: z.string().min(1).nullable(),
        password: z.string().min(12).max(256),
    })
    .partial()
    .strict();

/** POST /api/projects/:id/members. */
export const AddProjectMemberSchema = z.object({
    user_id: z.string().min(1),
    role: z.enum(['admin', 'member', 'viewer']),
});

/** PATCH /api/projects/:id/members/:userId. */
export const UpdateProjectMemberSchema = z.object({
    role: z.enum(['admin', 'member', 'viewer']),
});

/** POST /api/admin/teams, PATCH /api/admin/teams/:id. */
export const TeamSchema = z
    .object({ name: z.string().trim().min(1).max(100), idp_group: z.string().trim().min(1).max(200).nullable().optional() })
    .strict();

/** PUT /api/admin/teams/:id/members/:userId. */
export const SetTeamMemberSchema = z.object({
    role: z.enum(['admin', 'member', 'viewer']),
});

/** PUT /api/budgets — `monthly_usd: null` removes the budget; `scope_id` is null exactly for `org`. */
export const SetBudgetSchema = z
    .object({
        scope: z.enum(['org', 'project', 'user']),
        scope_id: z.string().min(1).max(64).nullable(),
        monthly_usd: z.number().positive().max(1_000_000).nullable(),
    })
    .strict()
    .refine((b) => (b.scope === 'org') === (b.scope_id === null));

/** PUT /api/projects/:id/budget — `monthly_usd: null` removes the budget. */
export const SetProjectBudgetSchema = z.object({ monthly_usd: z.number().positive().max(1_000_000).nullable() }).strict();

export const LoginSchema = z.object({
    email: z.email(),
    password: z.string().min(1).max(256),
});

/** PUT /api/admin/sso — omit `client_secret` to keep the stored one. */
const UpdateOidcSsoSchema = SsoConfigSchema.extend({
    // An old client sending no `protocol` still means OIDC.
    protocol: z.literal('oidc').optional(),
    client_secret: z.string().min(1).optional(),
    local_login_enabled: z.boolean().optional(),
});

const SamlAttrName = z.string().trim().min(1).max(300);

/** `idp_metadata_xml` omitted = keep the stored IdP. */
const UpdateSamlSsoSchema = z
    .object({
        protocol: z.literal('saml'),
        idp_metadata_xml: z.string().trim().min(1).max(200_000).optional(),
        allowed_domains: z.array(z.string().trim().min(1)).min(1),
        admin_group: z.string().min(1),
        email_attribute: SamlAttrName.nullable().optional(),
        name_attribute: SamlAttrName.nullable().optional(),
        groups_attribute: SamlAttrName.nullable().optional(),
        idp_initiated: z.boolean().optional(),
        local_login_enabled: z.boolean().optional(),
    })
    .strict();

export const UpdateSsoSchema = z.union([UpdateOidcSsoSchema, UpdateSamlSsoSchema]);

/** POST /api/admin/scim-tokens */
export const CreateScimTokenSchema = z.object({ label: z.string().trim().min(1).max(100) }).strict();

/** PUT /api/admin/email — `password` omitted keeps the stored one, null clears it. */
export const UpdateEmailSettingsSchema = z
    .object({
        host: z.string().trim().min(1).max(255),
        port: z.number().int().min(1).max(65535),
        security: z.enum(['starttls', 'tls', 'none']),
        username: z.string().trim().min(1).max(255).nullable(),
        password: z.string().min(1).nullable().optional(),
        from_address: z.email(),
    })
    .strict()
    .refine((v) => !(v.security === 'none' && v.username), {
        path: ['security'],
        message: 'A username and password need STARTTLS or TLS',
    });

/** PUT /api/admin/config-repo (ADR 0056). A null `repo_url` turns the backup off. */
export const UpdateConfigRepoSchema = z
    .object({
        repo_url: z.string().trim().min(1).max(2_000).nullable(),
        credential_id: z.string().min(1).nullable(),
        branch: z.string().trim().min(1).max(200).regex(/^(?!-)[\w./-]+$/, 'Not a branch name'),
        interval_minutes: z.number().int().min(5).max(10_080),
    })
    .strict();

const logSinkCommon = {
    name: z.string().trim().min(1).max(100),
    ca_pem: z.string().max(20_000).nullable().optional(),
    enabled: z.boolean().default(true),
    backfill_from: z.string().datetime({ offset: true }).optional(),
};
// Credentials in a URL would be stored in plain text, returned and audited (ADR 0045), so userinfo is refused.
const webhookUrl = z
    .url()
    .max(2000)
    .refine((v) => v.startsWith('https://'), { message: 'The webhook URL must use https' })
    // shared has no URL global (no DOM or node lib): the authority is what sits before the first / ? or #.
    .refine((v) => !/^https:\/\/[^/?#]*@/i.test(v), { message: 'Put the secret in the secret field, not in the URL' });
const syslogHost = z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((v) => !v.includes('://') && !v.includes('/'), { message: 'Host only, without a scheme or path' })
    // A DNS name, IPv4, or an IPv6 literal (bare or bracketed): no whitespace, control characters, `@`, `?`, `#` or `\`.
    .refine((v) => /^(?:[A-Za-z0-9.-]+|\[?[0-9A-Fa-f:.]+\]?)$/.test(v), { message: 'Host only, without a scheme or path' });
const syslogPort = z.number().int().min(1).max(65535);

/** POST /api/admin/log-sinks */
export const CreateLogSinkSchema = z.discriminatedUnion('kind', [
    z
        .object({ kind: z.literal('webhook'), ...logSinkCommon, url: webhookUrl, secret: z.string().min(16).max(200) })
        .strict(),
    z.object({ kind: z.literal('syslog'), ...logSinkCommon, host: syslogHost, port: syslogPort.default(6514) }).strict(),
]);
export type CreateLogSinkInput = z.infer<typeof CreateLogSinkSchema>;

const logSinkUpdateCommon = {
    name: logSinkCommon.name.optional(),
    ca_pem: logSinkCommon.ca_pem,
    enabled: z.boolean().optional(),
    backfill_from: logSinkCommon.backfill_from,
};
/**
 * PATCH /api/admin/log-sinks/:id: the kind is not in the body (it cannot change); a
 * body mixing the two kinds' fields fails here, so the service never sees one. `secret`
 * omitted keeps the stored one. The service still refuses a field of the other kind
 * than the stored sink's (400).
 */
export const UpdateLogSinkSchema = z.union([
    z.object({ ...logSinkUpdateCommon, url: webhookUrl.optional(), secret: z.string().min(16).max(200).optional() }).strict(),
    z.object({ ...logSinkUpdateCommon, host: syslogHost.optional(), port: syslogPort.optional() }).strict(),
]);
export type UpdateLogSinkInput = z.infer<typeof UpdateLogSinkSchema>;

/** POST /api/admin/log-sinks/:id/dead-letters/:auditId */
export const LogSinkDeadLetterActionSchema = z.object({ action: z.enum(['retry', 'discard']) }).strict();

export const UpdateOrgSettingsSchema = z
    .object({
        org_name: z.string().trim().min(1).max(200),
        scheduling_timezone: TimeZoneSchema,
    })
    .partial()
    .strict();

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const ExternalNotificationProviderSchema = z.enum(['telegram', 'teams', 'slack', 'email']);

/** Personal preferences. Token/webhook are plaintext in, encrypted at rest; null clears. */
export const UpdatePreferencesSchema = z
    .object({
        display_name: z.string().trim().min(1).max(100),
        accent_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
        notify_provider: ExternalNotificationProviderSchema,
        notify_token: z.string().min(1).nullable(),
        notify_chat_id: z.string().min(1).nullable(),
        // Plain http only on loopback (a local test double); the API refuses even that outside tests.
        notify_webhook: z
            .string()
            .url()
            .regex(/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$))/i, 'The webhook URL must use https')
            .nullable(),
        notify_event_toggles: z.record(z.string(), z.boolean()),
        quiet_hours_from: z.string().regex(HH_MM).nullable(),
        quiet_hours_to: z.string().regex(HH_MM).nullable(),
        quiet_hours_enabled: z.boolean(),
        timezone: z.string().min(1).nullable(),
        terminal_idle_notify_seconds: z.number().int().min(60).max(3600),
    })
    .partial()
    .strict();

// `requested_by_agent_id` lets agent-driven assignments stamp the
// activity-log row with the calling agent's id instead of leaving it
// null (which made the UI fall back to the API token's owner — so
// `agent-po-reviewer` reassigning to QA Writer showed up as
// "sspart assigned …"). Optional so manual / Owner-side calls can omit it.
export const AssignSchema = z.object({
    assignee_agent_id: z.string().nullable(),
    requested_by_agent_id: z.string().min(1).optional(),
});

// 2026-06-09 — accept either the canonical enum form (`ready`,
// `in_review`, etc.) OR the human-readable label form (`Ready`,
// `In Review`, etc., matching `getStatusLabel` output). LLM-driven
// callers (Copilot via `handoff.md`) tend to apply semantic priors and
// emit the human label even when the prompt says enum; normalizing here
// lets either form succeed and lands the canonical enum downstream.
// Invalid values surface as a Zod issue → 400 with a list of valid
// names. See `normalizeStatusInput` in status-machine.
export const TransitionStatusSchema = z.object({
    status: z.string().min(1).transform((value, ctx) => {
        const normalized = normalizeStatusInput(value);
        if (!normalized) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message:
                    `Unknown status "${value}". Valid values: ` +
                    'Draft, Ready, In Progress, In Review, Waiting for Info, Done ' +
                    '(case-insensitive; enum forms like "in_review" also accepted).',
            });
            return z.NEVER;
        }
        return normalized;
    }),
    requested_by_agent_id: z.string().min(1).optional(),
    /**
     * Tasks only: closing a Task (`done`) also closes its sub-tasks that are
     * `in_review` — the Owner verified the one branch they all live on.
     * Sub-tasks still open keep blocking the close.
     */
    close_sub_tasks: z.boolean().optional(),
});

/** PUT /api/tasks/:id/sub-tasks/order — every sub-task id of the Task, in run order. */
export const ReorderSubTasksSchema = z.object({
    ids: z.array(z.string().min(1)).min(1).max(500),
});

export const CredentialHostSchema = z.enum(['github', 'gitlab', 'bitbucket', 'bitbucket_dc', 'generic']);
export const CredentialKindSchema = z.enum(['pat', 'github_app']);

// human_* fields flow into shell (prepare-commit-msg hook), git-config, and
// markdown (PR body via `Requested-By: @<login>` prefix) contexts, so we
// reject control characters + newlines at the schema layer instead of relying
// on downstream escaping. Injection is not the only concern — a newline in
// human_name also breaks the `grep -qxF` idempotency check inside the
// commit-msg hook, so every amend stacks a duplicate trailer.
// human_gh_login is further constrained to GitHub's actual username grammar
// (alphanumeric + hyphen, non-hyphen ends, ≤39 chars) so the `--assignee`
// argv and the PR body prefix agree on what's valid.
//
// 2026-07-03 audit round 1 follow-up: extended to reject Unicode line
// separators U+2028 / U+2029 and the C1 control range U+0080-U+009F.
// Some trailer / activity-log parsers split on U+2028; a name like
// "Bob\u2028Attacker <evil@x>" would otherwise pass the ASCII-only
// filter and land as a two-line trailer visible to GitHub / gh.
//
// Declared above the credential schemas because both branches reference it
// at module-evaluation time.
const NO_CONTROL_CHARS = /^[^\x00-\x1f\x7f-\x9f\u2028\u2029]+$/;
const GITHUB_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

// PAT branch — a long-lived Personal Access Token the user pasted in.
//
// human_name / human_email are optional and mean something DIFFERENT here
// than on the github_app branch below: a PAT has no bot identity of its own,
// so these become the commit AUTHOR (`[user]` in the per-session git config),
// not a Co-Authored-By trailer. Both must be set for the block to be written;
// leaving them blank keeps the pre-existing behaviour where commits fall
// through to the host machine's `~/.gitconfig` identity. No human_gh_login —
// it only feeds `gh pr create --assignee`, which no PAT flow reaches.
export const CreatePatCredentialSchema = z.object({
    label: z.string().min(1).max(80),
    host: CredentialHostSchema.default('github'),
    kind: z.literal('pat').default('pat'),
    username: z.string().min(1).max(120).default('x-access-token'),
    token: z.string().min(8),
    scope: z.string().default(''),
    expires_at: z.string().nullable().default(null),
    human_name: z
        .string()
        .min(1)
        .max(120)
        .regex(NO_CONTROL_CHARS, 'human_name may not contain newlines or control characters')
        .nullable()
        .optional(),
    human_email: z.string().email().max(200).nullable().optional(),
});

// github_app branch — either points at a folder on the server containing an
// `app-config.json` (App id/slug) and a single `*.pem` (private key), or
// carries both files' contents (`bot_info`, the web modal's upload: the
// server's disk is not the browser's). Exactly one; the service checks.
// Either way the service validates and encrypts the key.
//
// human_name / human_email / human_gh_login are optional. Set them to
// co-author commits + assign PRs to a human developer alongside the bot.
// Leaving them blank keeps bot-only attribution (behaviour before
// migration 025 landed).

// Legit app-config.json files are ~200 bytes and an RSA key ~2 KB.
const BotInfoFilesSchema = z.object({
    app_config: z.string().min(1).max(32 * 1024),
    pem: z.string().min(1).max(16 * 1024),
});

export const CreateGithubAppCredentialSchema = z.object({
    label: z.string().min(1).max(80),
    host: z.literal('github').default('github'),
    kind: z.literal('github_app'),
    bot_info_path: z.string().min(1).max(1024).optional(),
    bot_info: BotInfoFilesSchema.optional(),
    app_installation_owner: z.string().min(1).max(120),
    scope: z.string().default(''),
    human_name: z
        .string()
        .min(1)
        .max(120)
        .regex(NO_CONTROL_CHARS, 'human_name may not contain newlines or control characters')
        .nullable()
        .optional(),
    human_email: z.string().email().max(200).nullable().optional(),
    human_gh_login: z
        .string()
        .min(1)
        .max(39)
        .regex(GITHUB_LOGIN_RE, 'human_gh_login must be a valid GitHub username')
        .nullable()
        .optional(),
});

// Wrap the discriminated union in a preprocessor that defaults `kind` to
// 'pat' when it's missing. Preserves back-compat with callers that were
// authored before the `github_app` kind existed (see `api.credentials.create`
// in `packages/web/src/api/api.ts`) and with the existing PAT test suite.
// GitLab takes any username with a token but documents `oauth2`, so a GitLab
// credential defaults to it; every other host keeps `x-access-token`.
export const CreateCredentialSchema = z.preprocess((val) => {
    if (!val || typeof val !== 'object') return val;
    const out = { ...(val as Record<string, unknown>) };
    if (!('kind' in out)) out['kind'] = 'pat';
    if (out['host'] === 'gitlab' && !('username' in out)) out['username'] = 'oauth2';
    // Bitbucket Cloud access tokens sign in to git as x-token-auth; Data Center sends Bearer, so it keeps the default.
    if (out['host'] === 'bitbucket' && !('username' in out)) out['username'] = 'x-token-auth';
    return out;
}, z.discriminatedUnion('kind', [CreatePatCredentialSchema, CreateGithubAppCredentialSchema]));

// Updates only touch metadata that's safe to edit after creation. Tokens
// for PAT credentials are re-set via the same `token` field; App
// credentials have their tokens minted by the service, so the field is
// rejected by the service layer.
//
// Zod's default is to strip unknown keys, which is intentional here:
// callers that round-trip the whole ICredential row (label + host +
// kind + created_at + id + etc.) should get 200 OK with only the known
// mutable fields applied — same shape the pre-`github_app`-kind schema
// accepted.
export const UpdateCredentialSchema = z.object({
    label: z.string().min(1).max(80).optional(),
    username: z.string().min(1).max(120).optional(),
    token: z.string().min(8).optional(),
    scope: z.string().optional(),
    expires_at: z.string().nullable().optional(),
    app_installation_owner: z.string().min(1).max(120).optional(),
    // github_app only: re-read the bot info folder and replace the stored
    // App id + private key + slug (key rotation / pointing at another App).
    bot_info_path: z.string().min(1).max(1024).optional(),
    bot_info: BotInfoFilesSchema.optional(),
    // Migration 025 — human-attribution fields (github_app only).
    // `null` clears the value; omitting keeps existing. Same character-set
    // rules as create: no control chars, GitHub-login grammar for gh_login.
    human_name: z
        .string()
        .min(1)
        .max(120)
        .regex(NO_CONTROL_CHARS, 'human_name may not contain newlines or control characters')
        .nullable()
        .optional(),
    human_email: z.string().email().max(200).nullable().optional(),
    human_gh_login: z
        .string()
        .min(1)
        .max(39)
        .regex(GITHUB_LOGIN_RE, 'human_gh_login must be a valid GitHub username')
        .nullable()
        .optional(),
});

// https, no userinfo, two or more path segments (GitLab nested groups, Azure
// Repos). The host and the provider's exact path shape are checked by the
// server in the repos route.
const RepoUrlSchema = z
    .string()
    .url()
    .refine((u) => /^https:\/\/[^/@?#\s]+\/[^?#\s]+\/[^/?#\s]+?(?:\.git)?\/?$/.test(u), {
        message: 'Use an https:// repository URL: https://<host>/<owner>/<repo>',
    });

// The client picks the job id and subscribes to SSE before it POSTs: the
// runner starts broadcasting before the 202 reaches the client, and the SSE
// hub has no replay, so a server-made id would miss the first (or every) event.
const JobIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

export const DeleteProjectSchema = z.object({
    mode: z.enum(['unregister', 'purge']),
    confirm_name: z.string().optional(),
    delete_id: JobIdSchema.optional(),
});

export const RecloneProjectSchema = z
    .object({ reclone_id: JobIdSchema.optional() })
    .strict()
    .optional()
    .default({});

// ADR 0018 — the AI-readiness scaffold reads a checkout, so it names a repo.
// Omitted means the project's first repo.
export const GenerateAiScaffoldSchema = z
    .object({ repo_id: z.string().min(1).max(200).optional() })
    .strict()
    .optional()
    .default({});

// ADR 0017 — a repo's folder name in a multi-repo workspace, so it must be
// a safe path segment.
export const RepoNameSchema = z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and dashes (max 40)');

/** POST /api/projects/:id/repos — link a repo (verify access, clone nothing), clone a new repo into the workspace, or register a local clone. */
export const CreateProjectRepoSchema = z.discriminatedUnion('mode', [
    // Runners clone it on their own machines; the server keeps no folder (`git_path` '').
    z
        .object({
            mode: z.literal('link'),
            name: RepoNameSchema,
            repo_url: RepoUrlSchema,
            credential_id: z.string().min(1),
            default_branch: z.string().min(1).default('main'),
        })
        .strict(),
    z
        .object({
            mode: z.literal('clone'),
            name: RepoNameSchema,
            repo_url: RepoUrlSchema,
            credential_id: z.string().min(1),
            default_branch: z.string().min(1).default('main'),
            // Client-chosen so it can subscribe before the POST; see newJobId.
            clone_id: JobIdSchema.optional(),
        })
        .strict(),
    z
        .object({
            mode: z.literal('connect'),
            name: RepoNameSchema,
            folder_path: z.string().min(1),
            repo_url: RepoUrlSchema,
            credential_id: z.string().min(1),
        })
        .strict(),
]);

/** GET /api/credentials/:id/repos — the project the caller adds a repo to (authz), and a name filter. */
export const ListCredentialReposQuerySchema = z.object({
    project_id: z.string().min(1),
    q: z.string().trim().max(200).default(''),
});

/** PATCH /api/projects/:id/repos/:repoId — any repo (ADR 0018: none is primary). */
export const UpdateProjectRepoSchema = z
    .object({
        default_branch: z.string().min(1).optional(),
        // Swapping the token takes effect on the next fetch/push: auth is
        // injected per git call, never stored in the clone's remote URL.
        credential_id: z.string().min(1).optional(),
        setup_sh_body: z.string().optional(),
        setup_ps1_body: z.string().optional(),
        max_concurrent_tasks: z.number().int().min(1).max(10).optional(),
        branch_url_template: z
            .string()
            .max(500)
            .regex(/^https:\/\/[^/@\s?#]+\/\S*\{branch\}\S*$/, 'Use an https:// URL that contains {branch}')
            .nullable()
            .optional(),
        // Blank clears it, so an emptied field means "no declared suite".
        test_command: z
            .string()
            .max(1000)
            .transform((s) => s.trim() || null)
            .nullable()
            .optional(),
    })
    .strict();

const HexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Expected hex color like #2E2E2E');
const HHMMSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM 24-hour required');

export const UpdateProfileSchema = z.object({
    owner_name: z.string().min(1).max(100).optional(),
    accent_color: HexColorSchema.optional(),
    workspace_path: z.string().min(1).optional(),
});

export const CreateCliModelSchema = z.object({
    cli: AgentCliSchema,
    model_name: ModelNameSchema,
    note: z.string().max(120).nullable().default(null),
});

export const UpdateCliModelSchema = z
    .object({
        note: z.string().max(120).nullable().optional(),
        sort_order: z.number().int().min(0).optional(),
    })
    .strict();

// F-019 / G-007 — `.strict()` because every field here is optional, so
// without it Zod strips unknown keys and a body using the un-prefixed
// names (`{provider, token, chat_id}`) parses to `{}`. The route then
// applied an empty patch and answered 200 having written nothing. This
// API is also driven by agents over MCP, where a wrong-shaped body is
// likely and a 200 teaches the agent its write landed. `.strict()` names
// the offending key instead, matching `PATCH /api/projects/:id/repos/:repoId`
// — the two write routes used to disagree on whether an unrecognised body
// is an error.
export const UpdateExternalNotificationSchema = z
    .object({
        external_notification_provider: ExternalNotificationProviderSchema.optional(),
        external_notification_token: z.string().nullable().optional(),
        external_notification_chat_id: z.string().nullable().optional(),
        external_notification_webhook_url: z.string().url().nullable().optional(),
    })
    .strict();

export const UpdateNotificationsSchema = z.object({
    external_notification_event_toggles: z.record(z.string(), z.boolean()).optional(),
    quiet_hours_from: HHMMSchema.nullable().optional(),
    quiet_hours_to: HHMMSchema.nullable().optional(),
    quiet_hours_timezone: TimeZoneSchema.nullable().optional(),
    quiet_hours_enabled: z.coerce.number().int().min(0).max(1).optional(),
    // Terminal v2: idle-notification threshold in seconds. Clamped 60-3600
    // (1 min - 1 hr) to prevent both spam and silent forever-waits.
    terminal_idle_notify_seconds: z.coerce.number().int().min(60).max(3_600).optional(),
});

// The bridge sends Basic-auth credentials to this origin, so plain http is
// allowed only on loopback (a local Jira or a test double).
const JiraSiteUrlSchema = z
    .string()
    .url()
    .max(500)
    .refine(
        (u) =>
            /^https:\/\//i.test(u) ||
            /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(u),
        'Use an https:// Jira URL'
    )
    .transform((u) => u.replace(/\/+$/, ''));

/** PUT /api/me/jira — partial; an omitted or empty api_token keeps the stored one. */
export const UpdateJiraConfigSchema = z
    .object({
        enabled: z.boolean(),
        site_url: JiraSiteUrlSchema.nullable(),
        email: z.string().email().max(320).nullable(),
        api_token: z.string().max(2_000),
        poll_interval_minutes: z.number().int().min(5).max(10_080),
        extra_fields: z.array(z.string().trim().min(1).max(200)).max(50),
    })
    .partial()
    .strict();

const JQL = z.string().trim().min(1).max(5_000);
const REPO_IDS = z.array(z.string().min(1)).min(1).max(20);

/** POST /api/projects/:projectId/jira-sources — one query + workflow + repos combo. */
export const CreateJiraSourceSchema = z
    .object({
        jql: JQL,
        workflow_id: z.string().min(1).nullable().default(null),
        repo_ids: REPO_IDS,
        personal: z.boolean().optional(),
    })
    .strict();

/**
 * PATCH /api/projects/:projectId/jira-sources/:id.
 *
 * Written out rather than `CreateJiraSourceSchema.partial()`: `.partial()`
 * wraps `workflow_id`'s `.default(null)` in a `ZodOptional`, which
 * short-circuits on `undefined` — so clearing a workflow by omitting the key
 * would parse to a present-but-undefined value instead of being left alone.
 */
export const UpdateJiraSourceSchema = z
    .object({
        jql: JQL,
        workflow_id: z.string().min(1).nullable(),
        repo_ids: REPO_IDS,
        personal: z.boolean(),
    })
    .partial()
    .strict();

/** PUT /api/jira/sources/:id/my-query — a member's own JQL on a personal source. */
export const SetJiraUserQuerySchema = z.object({ jql: JQL, workflow_id: z.string().min(1).nullable().optional() }).strict();

/** POST /api/jira/sources/:id/my-query/test — the saved query, or this one. */
export const TestJiraUserQuerySchema = z.object({ jql: JQL.optional() }).strict();

/**
 * PUT /api/admin/oauth-apps (ADR 0057). A client id of null forgets that
 * provider's app and its secret; a secret is write-only (omit to keep it).
 */
export const UpdateOAuthAppsSchema = z
    .object({
        atlassian_client_id: z.string().trim().min(1).max(200).nullable(),
        atlassian_secret: z.string().trim().min(1).max(500),
        github_client_id: z.string().trim().min(1).max(200).nullable(),
        github_secret: z.string().trim().min(1).max(500),
        azure_devops_client_id: z.string().trim().min(1).max(200).nullable(),
        azure_devops_secret: z.string().trim().min(1).max(500),
        // A GUID or a verified domain: it lands in the login.microsoftonline.com path.
        azure_devops_tenant: z
            .string()
            .trim()
            .regex(/^[A-Za-z0-9.-]{1,200}$/)
            .nullable(),
        linear_client_id: z.string().trim().min(1).max(200).nullable(),
        linear_secret: z.string().trim().min(1).max(500),
        asana_client_id: z.string().trim().min(1).max(200).nullable(),
        asana_secret: z.string().trim().min(1).max(500),
    })
    .partial()
    .strict();

const TRACKER_LABELS = z.array(z.string().trim().min(1).max(50)).min(1).max(10);

/** POST GitHub Issues source — one repo + the labels an issue must all carry. */
export const CreateGithubIssueSourceSchema = z
    .object({
        repo_id: z.string().min(1),
        labels: TRACKER_LABELS,
        workflow_id: z.string().min(1).nullable().default(null),
    })
    .strict();

/** PATCH GitHub Issues source. The repo is fixed; written out for the same reason as UpdateJiraSourceSchema. */
export const UpdateGithubIssueSourceSchema = z
    .object({
        labels: TRACKER_LABELS,
        workflow_id: z.string().min(1).nullable(),
    })
    .partial()
    .strict();

/** PUT /api/linear/connection — the org's Linear personal API key. */
export const SetLinearConnectionSchema = /* @__PURE__ */ z.object({ api_key: z.string().trim().min(1).max(200) }).strict();

/** ADR 0054 — an Azure DevOps organization URL; a trailing slash is dropped. */
export const AzdoOrgUrlSchema = /* @__PURE__ */ z
    .string()
    .trim()
    .max(200)
    .regex(
        /^https:\/\/(dev\.azure\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,49}|[A-Za-z0-9][A-Za-z0-9-]{0,49}\.visualstudio\.com)\/?$/,
        'Use https://dev.azure.com/<organization> or https://<organization>.visualstudio.com',
    )
    .transform((s) => s.replace(/\/+$/, ''));

/** PUT /api/azdo/connection — the org's URL and a personal access token. */
export const SetAzdoConnectionSchema = /* @__PURE__ */ z
    .object({ org_url: AzdoOrgUrlSchema, token: z.string().trim().min(1).max(200) })
    .strict();

const AZDO_TYPES = /* @__PURE__ */ z.array(z.string().trim().min(1).max(100)).min(1).max(10);
const AZDO_AREA = /* @__PURE__ */ z.string().trim().min(1).max(500);
const AZDO_STATE = /* @__PURE__ */ z.string().trim().min(1).max(100);

/** POST Azure DevOps source — one Azure project + area path + work item types + repos. */
export const CreateAzdoSourceSchema = /* @__PURE__ */ z
    .object({
        azdo_project_id: z.string().min(1).max(100),
        area_path: AZDO_AREA,
        work_item_types: AZDO_TYPES.default(['Task', 'Bug', 'User Story']),
        done_state: AZDO_STATE.default('Closed'),
        workflow_id: z.string().min(1).nullable().default(null),
        repo_ids: REPO_IDS,
        personal: z.boolean().default(false),
    })
    .strict();

/** PATCH Azure DevOps source. The Azure project is fixed. */
export const UpdateAzdoSourceSchema = /* @__PURE__ */ z
    .object({
        area_path: AZDO_AREA,
        work_item_types: AZDO_TYPES,
        done_state: AZDO_STATE,
        workflow_id: z.string().min(1).nullable(),
        repo_ids: REPO_IDS,
        personal: z.boolean(),
    })
    .partial()
    .strict();

const AZDO_WIQL = /* @__PURE__ */ z.string().trim().min(1).max(2_000);

/** PUT /api/azdo/sources/:id/my-query — a member's WIQL clause on a personal source. */
export const SetAzdoUserQuerySchema = /* @__PURE__ */ z.object({ wiql: AZDO_WIQL, workflow_id: z.string().min(1).nullable().optional() }).strict();

/** POST /api/azdo/sources/:id/my-query/test — the saved clause, or this one. */
export const TestAzdoUserQuerySchema = /* @__PURE__ */ z.object({ wiql: AZDO_WIQL.optional() }).strict();

/** ADR 0050 — PUT /api/admin/assistant. `api_key` absent keeps the stored key; `ollama` takes none. */
export const SetAssistantSettingsSchema = /* @__PURE__ */ z
    .object({
        provider: z.enum(['anthropic', 'openai', 'ollama']),
        model: z.string().trim().min(1).max(200).regex(MODEL_NAME_RE, 'Not a model name'),
        api_key: z.string().trim().min(1).max(500).optional(),
        /** Omitted keeps the stored cap; null removes it. */
        daily_token_limit: z.number().int().min(1).max(100_000_000).nullable().optional(),
    })
    .strict();
export type SetAssistantSettingsInput = z.infer<typeof SetAssistantSettingsSchema>;

export const SendChatMessageSchema = /* @__PURE__ */ z
    .object({ content: z.string().trim().min(1).max(20_000), attachment_ids: z.array(z.string().min(1).max(64)).max(10).optional() })
    .strict();

/** ADR 0052 — the person's assistant memory, edited by hand. */
export const SetAssistantMemorySchema = /* @__PURE__ */ z.object({ body_md: z.string().max(4000) }).strict();

/** The org Slack app: a bot token (xoxb-) and a Socket Mode app token (xapp-). */
export const SetSlackAppSchema = /* @__PURE__ */ z
    .object({
        bot_token: z.string().trim().regex(/^xoxb-/, 'The bot token starts with xoxb-').max(300),
        app_token: z.string().trim().regex(/^xapp-/, 'The app-level token starts with xapp-').max(300),
    })
    .strict();

/** The org's Azure Bot: its Microsoft app id, a client secret and the tenant it lives in. */
export const SetTeamsAppSchema = /* @__PURE__ */ z
    .object({
        app_id: z.string().trim().uuid('The Microsoft App ID is a GUID'),
        app_password: z.string().trim().min(1).max(300),
        tenant_id: z.string().trim().uuid('The tenant ID is a GUID'),
    })
    .strict();

export type SetTeamsAppInput = z.infer<typeof SetTeamsAppSchema>;

export const SetAssistantDigestSchema = /* @__PURE__ */ z
    .object({ enabled: z.boolean(), time_of_day: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM 24-hour required').default('08:00') })
    .strict();

export const ChatApprovalDecisionSchema = /* @__PURE__ */ z.object({ decision: z.enum(['approve', 'reject']) }).strict();

/** POST Linear source — one team + the labels an issue must all carry + repos. */
export const CreateLinearSourceSchema = /* @__PURE__ */ z
    .object({
        team_id: z.string().min(1).max(100),
        // A personal source may scope to the whole team (members narrow it); the service refuses no labels otherwise.
        labels: TRACKER_LABELS.min(0),
        workflow_id: z.string().min(1).nullable().default(null),
        repo_ids: REPO_IDS,
        personal: z.boolean().default(false),
    })
    .strict();

/** PATCH Linear source. The team is fixed; written out for the same reason as UpdateJiraSourceSchema. */
export const UpdateLinearSourceSchema = /* @__PURE__ */ z
    .object({
        labels: TRACKER_LABELS.min(0),
        workflow_id: z.string().min(1).nullable(),
        repo_ids: REPO_IDS,
        personal: z.boolean(),
    })
    .partial()
    .strict();

/** A Linear `IssueFilter` as JSON text: it must parse as a JSON object; Linear itself judges the fields. */
const LINEAR_FILTER = /* @__PURE__ */ z
    .string()
    .trim()
    .min(1)
    .max(4_000)
    .refine((s) => {
        try {
            const v: unknown = JSON.parse(s);
            return typeof v === 'object' && v !== null && !Array.isArray(v);
        } catch {
            return false;
        }
    }, 'The filter must be a JSON object, e.g. {"assignee":{"isMe":{"eq":true}}}');

/** PUT /api/linear/sources/:id/my-query — a member's IssueFilter on a personal source. */
export const SetLinearUserQuerySchema = /* @__PURE__ */ z.object({ filter: LINEAR_FILTER, workflow_id: z.string().min(1).nullable().optional() }).strict();

/** POST /api/linear/sources/:id/my-query/test — the saved filter, or this one. */
export const TestLinearUserQuerySchema = /* @__PURE__ */ z.object({ filter: LINEAR_FILTER.optional() }).strict();

/** PUT /api/asana/connection — the org's Asana personal access token; `workspace_gid` picks one of its workspaces (default: the first). */
export const SetAsanaConnectionSchema = /* @__PURE__ */ z
    .object({ token: z.string().trim().min(1).max(200), workspace_gid: z.string().trim().min(1).max(50).optional() })
    .strict();

const ASANA_TAGS = /* @__PURE__ */ z.array(z.string().trim().min(1).max(50)).max(10);

/** POST Asana source — one Asana project (+ optional section) + the tags a task must all carry + repos. */
export const CreateAsanaSourceSchema = /* @__PURE__ */ z
    .object({
        asana_project_gid: z.string().min(1).max(50),
        section_gid: z.string().min(1).max(50).nullable().default(null),
        tags: ASANA_TAGS.default([]),
        workflow_id: z.string().min(1).nullable().default(null),
        repo_ids: REPO_IDS,
        personal: z.boolean().default(false),
    })
    .strict();

/** PATCH Asana source. The Asana project and section are fixed. */
export const UpdateAsanaSourceSchema = /* @__PURE__ */ z
    .object({
        tags: ASANA_TAGS,
        workflow_id: z.string().min(1).nullable(),
        repo_ids: REPO_IDS,
        personal: z.boolean(),
    })
    .partial()
    .strict();

/** `IAsanaUserFilter`: a member's filter on a personal Asana source; at least one condition. */
export const AsanaUserFilterSchema = /* @__PURE__ */ z
    .object({
        assignee: z.literal('me').nullable().default(null),
        tags: ASANA_TAGS.default([]),
        section: z.string().trim().min(1).max(200).nullable().default(null),
    })
    .strict()
    .refine((f) => f.assignee !== null || f.tags.length > 0 || f.section !== null, 'Pick at least one condition: assigned to me, a tag or a section');

/** The filter as JSON text (how it is sent and stored), normalized to all three keys. */
const ASANA_FILTER = /* @__PURE__ */ z
    .string()
    .max(2_000)
    .transform((s, ctx) => {
        let v: unknown;
        try {
            v = JSON.parse(s);
        } catch {
            ctx.addIssue({ code: 'custom', message: 'The filter must be JSON, e.g. {"assignee":"me"}' });
            return z.NEVER;
        }
        const r = AsanaUserFilterSchema.safeParse(v);
        if (!r.success) {
            ctx.addIssue({ code: 'custom', message: r.error.issues[0]?.message ?? 'Invalid filter' });
            return z.NEVER;
        }
        return JSON.stringify(r.data);
    });

/** PUT /api/asana/sources/:id/my-query — a member's filter on a personal source. */
export const SetAsanaUserQuerySchema = /* @__PURE__ */ z.object({ filter: ASANA_FILTER, workflow_id: z.string().min(1).nullable().optional() }).strict();

/** POST /api/asana/sources/:id/my-query/test — the saved filter, or this one. */
export const TestAsanaUserQuerySchema = /* @__PURE__ */ z.object({ filter: ASANA_FILTER.optional() }).strict();

/** POST /api/me/jira/test — omitted fields fall back to the saved config. */
export const TestJiraConnectionSchema = z
    .object({
        site_url: JiraSiteUrlSchema,
        email: z.string().email().max(320),
        api_token: z.string().min(1).max(2_000),
    })
    .partial()
    .strict();

export const GuardrailCategorySchema = z.enum([
    'file_system',
    'secrets_credentials',
    'git_branches',
    'side_effects_network',
    'escalation_scope',
]);

export const GuardrailSeveritySchema = z.enum(['block', 'ask_owner', 'warn']);

export const CreateGuardrailRuleSchema = z.object({
    category: GuardrailCategorySchema,
    rule_text: z.string().min(1).max(500),
    detail: z.string().max(1000).nullable().default(null),
    severity: GuardrailSeveritySchema,
});

export const UpdateGuardrailRuleSchema = CreateGuardrailRuleSchema.partial();

export const CreateProjectGuardrailSchema = z.object({
    title: z.string().min(1).max(200),
    body_md: z.string().min(1).max(2000),
    icon: z.string().max(40).default('shield'),
    enabled: z.coerce.number().int().min(0).max(1).default(1),
    sort_order: z.number().int().default(0),
});

export const UpdateProjectGuardrailSchema = CreateProjectGuardrailSchema.partial();

// Phase 1.5b — Scripts are first-class. Each script row carries name,
// description, and the paired bash + powershell bodies. Both bodies
// are MANDATORY on create — a script is useless on one platform if
// it can't run on the other. Update is partial; the schema's refine
// enforces that whatever fields ARE supplied keep the both-non-empty
// invariant when either body field is touched.
//
// `id` is the kebab-case slug Owner supplies at create time. Agent
// prompts reference scripts by this exact id (e.g. `check-foo.sh
// <itemId>`), so the validator enforces a slug shape: lowercase a-z,
// digits, hyphens; must start with a letter or digit; no trailing
// hyphen. Slug is immutable after create — `UpdateGuardrailScriptSchema`
// is a partial of the create schema MINUS `id` via .omit().
export const CreateGuardrailScriptSchema = z.object({
    id: z
        .string()
        .min(1)
        .max(80)
        .regex(
            /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
            'Slug must be lowercase kebab-case (a-z, 0-9, hyphens); must start and end with a letter or digit.',
        ),
    name: z.string().min(1).max(120),
    description: z.string().max(500).default(''),
    body_sh: z.string().min(1).max(20000),
    body_ps1: z.string().min(1).max(20000),
    sort_order: z.number().int().default(0),
});

export const UpdateGuardrailScriptSchema = CreateGuardrailScriptSchema.omit({ id: true })
    .partial()
    .refine(
        (data) => {
            // If either body is being patched, BOTH must be patched
            // (both non-empty). Updating only one body leaves a script
            // in a half-platform state, which the contract forbids.
            const touchesSh = data.body_sh !== undefined;
            const touchesPs1 = data.body_ps1 !== undefined;
            if (!touchesSh && !touchesPs1) return true;
            if (touchesSh !== touchesPs1) return false;
            return !!data.body_sh?.trim() && !!data.body_ps1?.trim();
        },
        {
            message:
                'When updating script bodies, both .sh and .ps1 must be patched together and both must be non-empty.',
        },
    );

export const CreateProjectGuardrailScriptSchema = CreateGuardrailScriptSchema;
export const UpdateProjectGuardrailScriptSchema = UpdateGuardrailScriptSchema;

export const ToggleProjectGuardrailSchema = z.object({
    enabled: z.coerce.number().int().min(0).max(1),
});

export const NotificationKindSchema = z.enum(['needs_you', 'update', 'system']);
export const NotificationDeliveryStatusSchema = z.enum(['none', 'pending', 'sent', 'failed']);

export const NotificationFilterSchema = z.object({
    kind: NotificationKindSchema.optional(),
    external_status: NotificationDeliveryStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const SchedulePresetSchema = z.enum(['hourly', 'every_4h', 'daily', 'weekly', 'custom']);

// Theme 07 — reminder schemas. ReminderScheduleSchema is a discriminated
// union; the runtime serializes to `schedule_value` per the convention
// documented on IReminder.
export const ReminderScheduleSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('once'), at: z.string().datetime() }),
    z.object({
        kind: z.literal('daily'),
        time_of_day: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM 24-hour required'),
    }),
    z.object({
        kind: z.literal('weekly'),
        weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
        time_of_day: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM 24-hour required'),
    }),
    z.object({ kind: z.literal('cron'), expr: z.string().min(1).max(200) }),
]);

export const ReminderChannelSchema = z.enum(['external', 'notification', 'both']);
export const ReminderActionSchema = z.enum(['notify', 'assistant']);

export const SetReminderSchema = z.object({
    label: z.string().min(1).max(200),
    body: z.string().default(''),
    schedule: ReminderScheduleSchema,
    channel: ReminderChannelSchema.default('notification'),
    action: ReminderActionSchema.default('notify'),
    created_by_agent_id: z.string().nullable().optional(),
});
// What a client sends: `body`, `channel` and `action` have defaults.
export type SetReminderInput = z.input<typeof SetReminderSchema>;

export const CancelReminderSchema = z.object({
    id: z.number().int().positive(),
});

export const UpdateReminderSchema = z
    .object({
        label: z.string().min(1).max(200).optional(),
        body: z.string().optional(),
        schedule: ReminderScheduleSchema.optional(),
        channel: ReminderChannelSchema.optional(),
        action: ReminderActionSchema.optional(),
        // Pause / resume. Resume recomputes next_fire_at from now.
        status: z.enum(['active', 'paused']).optional(),
    })
    .refine((v) => Object.keys(v).length > 0, {
        message: 'At least one field must be provided',
    });
export type UpdateReminderInput = z.infer<typeof UpdateReminderSchema>;

// Snooze: fire again `minutes` from now (max 30 days), then back to the schedule.
export const SnoozeReminderSchema = z.object({
    minutes: z.number().int().min(1).max(43_200),
});
export type SnoozeReminderInput = z.infer<typeof SnoozeReminderSchema>;

// P12 — Scratch Pad schemas. Free-form markdown tiles for the Owner. Title
// and body are both optional on create (a brand-new tile starts blank); the
// UI fills them in via autosave. Update is partial; at least one field
// required so PATCH with an empty body fails fast.
//
// `z.input` (vs `z.infer` which returns output) is the right shape for the
// callable surface — `.default('')` should not force callers to pass the
// field. The route still receives the parsed (output) shape with defaults
// filled in.
export const CreateScratchPadSchema = z.object({
    id: z.string().min(1).max(64).optional(),
    title: z.string().max(300).optional().default(''),
    body_md: z.string().max(100_000).optional().default(''),
});
export type CreateScratchPadInput = z.input<typeof CreateScratchPadSchema>;

export const UpdateScratchPadSchema = z
    .object({
        title: z.string().max(300).optional(),
        body_md: z.string().max(100_000).optional(),
    })
    .refine((v) => Object.keys(v).length > 0, {
        message: 'At least one field must be provided',
    });
export type UpdateScratchPadInput = z.infer<typeof UpdateScratchPadSchema>;

// Terminal v2 — single source of truth for the CLI session create payload.
// Imported by both `packages/api/src/routes/cli-sessions.ts` (server-side
// validation) and `packages/web/src/pages/Terminal.tsx` (the StartSessionDialog
// builds payloads that have to satisfy this exact shape). `.strict()` rejects
// unknown fields so a TS-shaped drift between client and server gets caught
// at the API boundary instead of silently dropped.
export const CliSessionCreateSchema = z
    .object({
        project_id: z.string().min(1),
        // ADR 0018 — which repo of the project to check out. Optional only
        // when the project has exactly one repo.
        repo_id: z.string().min(1).max(200).optional(),
        title: z.string().min(1).max(200).optional(),
        // Runner terminals take a plain name (local mode re-checks the worktree pattern); this only keeps it a git ref that can't be read as an option.
        branch_name: z
            .string()
            .min(1)
            .max(200)
            .regex(/^(?![-./])(?!.*(?:\.\.|\/\/|\/\.|@\{))[A-Za-z0-9._/-]+(?<![./]|\.lock)$/, 'Not a branch name')
            .optional(),
        initial_prompt: z.string().max(8_000).optional(),
        model: ModelNameSchema.optional(),
        item_id: z.string().min(1).max(200).optional(),
        cli: AgentCliSchema.default('claude'),
        // Which of the caller's runners hosts the PTY (runner mode); default: the least busy one.
        runner_id: z.string().min(1).max(200).optional(),
    })
    .strict();

// Standalone terminal create payload. Kept as its own schema rather than
// widening the one above: the required fields are disjoint (folder vs
// project), and `.strict()` on both is what stops a standalone payload from
// silently taking the worktree-provisioning path (or vice versa).
//
// `folder_path` is only length-checked here — the real gate is server-side
// (absolute-path check + `fs.stat` for "exists and is a directory"), because
// only the API host can answer that and it is the trust boundary for a route
// that spawns a process at a caller-supplied path.
export const CliSessionStandaloneCreateSchema = z
    .object({
        folder_path: z.string().min(1).max(4_096),
        credential_id: z.string().min(1).max(200).optional(),
        title: z.string().min(1).max(200).optional(),
        initial_prompt: z.string().max(8_000).optional(),
        model: ModelNameSchema.optional(),
        cli: AgentCliSchema.default('claude'),
        // Runner mode: the folder is on this runner's machine (picked through its `local.rpc`).
        runner_id: z.string().min(1).max(200).optional(),
    })
    .strict();

// `GET /api/analytics/delivery` and `/workflows`. A bad tz is a 400 here rather
// than Postgres's "time zone not recognized" 500.
export const AnalyticsQuerySchema = z
    .object({
        tz: TimeZoneSchema.default('UTC'),
        window: z.enum(ANALYTICS_WINDOWS).default('month'),
    })
    .strict();

// ── Runners (Atlas Enterprise) ─────────────────────────────────────

/** `atlas-runner configure` asks for a device code. */
export const RunnerDeviceCodeSchema = z
    .object({
        name: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, 'Letters, digits, dot, dash and underscore only'),
        hostname: z.string().max(255).optional(),
        os: z.string().max(64).optional(),
    })
    .strict();

/** The runner polls with its device code until the user approves. */
export const RunnerDeviceTokenSchema = z.object({ device_code: z.string().min(1).max(200) }).strict();

export const RunnerLabelsSchema = z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/)).max(10);

/** The signed-in user approves (or denies) the code the runner printed. */
export const RunnerApproveSchema = z
    .object({
        user_code: z.string().trim().min(1).max(20),
        approve: z.boolean(),
        shared: z.boolean().optional(),
        labels: RunnerLabelsSchema.optional(),
    })
    .strict()
    .refine((b) => !b.labels || b.shared === true, 'labels are for shared runners');

export const UpdateRunnerSchema = z
    .object({ labels: RunnerLabelsSchema.optional(), max_parallel_jobs: z.number().int().min(1).max(32).optional() })
    .strict();
export type UpdateRunnerInput = z.infer<typeof UpdateRunnerSchema>;

export const GitIdentityNameSchema = /* @__PURE__ */ z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'Letters, digits, dot, dash and underscore only');

/** `PUT /api/me/git-identities[/:projectId]`; null: the machine's own login. */
export const SetGitIdentitySchema = /* @__PURE__ */ z.object({ identity: GitIdentityNameSchema.nullable() }).strict();

/** `POST /api/projects/:id/repos/:repoId/setup-test`: absent `runner_id` picks the caller's runner. */
export const SetupTestSchema = /* @__PURE__ */ z.object({ runner_id: z.string().min(1).optional() }).strict();

export * from './scim.js';
