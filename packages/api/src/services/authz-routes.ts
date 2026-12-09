import type { FastifyRequest } from 'fastify';
import type { ProjectRole } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import type { ISubject, IWorkTarget } from './authz.js';
import { runProject } from './transcript-search.js';

// Every registered /api route has exactly one rule here.
// `routes/auth-matrix.test.ts` fails when a route is missing or a rule is
// stale, and the hook in `authz.ts` answers 403 for an unclassified route.
//
//   personal  — any principal; the handler reads and writes only the caller's rows
//   list      — any principal; the handler filters by `visibleProjectIds`
//   org_read  — any principal; org library or org-wide reference data
//   user      — a signed-in person only (not a run token)
//   org_admin — org admins in person only: a run token acts with its user's org role, so it is refused
//   runner    — a runner token only (the gateway); a runner token is refused everywhere else
//   scim      — a SCIM token only (/api/scim/v2); a SCIM token is refused everywhere else
//   handler   — the handler checks the project role itself (its target is in a multipart body)
//   { project, min } — the role `min` on the project the resolver finds (no role → 404)

/** The target's project id; null = an org-level row (no project); undefined = no such target. */
type Resolver = (req: FastifyRequest) => Promise<string | null | undefined>;

export interface IProjectRule {
    project: Resolver;
    min: ProjectRole;
    /** A project-less target: 'any' lets every principal write it (default: org admins only). */
    orphan?: 'any';
    /** Extra check once the role is known (own-Task rules). */
    check?: (req: FastifyRequest, role: ProjectRole, subject: ISubject) => Promise<void>;
    /** The item or run the route touches: below project admin, outside the caller's work scope is 404 (ADR 0058). */
    scope?: (req: FastifyRequest) => Promise<IWorkTarget | undefined>;
}

export type RouteRule =
    | 'public'
    | 'runner'
    | 'scim'
    | 'personal'
    | 'list'
    | 'org_read'
    | 'user'
    | 'org_admin'
    | 'handler'
    | IProjectRule
    | { custom: (req: FastifyRequest, subject: ISubject) => Promise<void> };

const params = (req: FastifyRequest) => (req.params ?? {}) as Record<string, string | undefined>;
const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
const query = (req: FastifyRequest) => (req.query ?? {}) as Record<string, string | undefined>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

async function projectById(id: string | undefined): Promise<string | undefined> {
    if (!id) return undefined;
    const row = await db.selectFrom('projects').select('id').where('id', '=', id).executeTakeFirst();
    return row?.id;
}

async function projectOfItem(id: string | undefined): Promise<string | undefined> {
    if (!id) return undefined;
    const row = await db.selectFrom('items').select('project_id').where('id', '=', id).executeTakeFirst();
    return row?.project_id;
}

const projectParam = (name: string): Resolver => (req) => projectById(params(req)[name]);
const itemParam = (name: string): Resolver => (req) => projectOfItem(params(req)[name]);
/** A project named in a query or body: unlike a path id the handler may never look it up, so a stale one is refused here, not skipped. */
async function namedProject(v: unknown): Promise<string | undefined> {
    if (v === undefined || v === null) return undefined;
    const id = await projectById(str(v));
    if (!id) throw new ApiError('not_found', 'Project not found', 404);
    return id;
}

const bodyProject = (field: string): Resolver => (req) => namedProject(body(req)[field]);

const commentParam: Resolver = async (req) => {
    const id = Number(params(req)['id']);
    if (!Number.isInteger(id)) return undefined;
    const row = await db
        .selectFrom('comments as c')
        .innerJoin('items as i', 'i.id', 'c.item_id')
        .select('i.project_id')
        .where('c.id', '=', id)
        .executeTakeFirst();
    return row?.project_id;
};

const linkParam: Resolver = async (req) => {
    const id = Number(params(req)['linkId']);
    if (!Number.isInteger(id)) return undefined;
    const row = await db
        .selectFrom('item_links as l')
        .innerJoin('items as i', 'i.id', 'l.from_id')
        .select('i.project_id')
        .where('l.id', '=', id)
        .executeTakeFirst();
    return row?.project_id;
};

const externalLinkParam: Resolver = async (req) => {
    const id = Number(params(req)['linkId']);
    if (!Number.isInteger(id)) return undefined;
    const row = await db
        .selectFrom('item_external_links as l')
        .innerJoin('items as i', 'i.id', 'l.item_id')
        .select('i.project_id')
        .where('l.id', '=', id)
        .executeTakeFirst();
    return row?.project_id;
};

const workflowParam: Resolver = async (req) => {
    const id = params(req)['id'];
    if (!id) return undefined;
    const row = await db.selectFrom('workflows').select('project_id').where('id', '=', id).executeTakeFirst();
    return row ? row.project_id : undefined;
};

const workflowRunParam: Resolver = async (req) => {
    const id = params(req)['id'];
    if (!id) return undefined;
    const row = await db
        .selectFrom('workflow_runs as r')
        .innerJoin('workflows as w', 'w.id', 'r.workflow_id')
        .select(['r.project_id as run_project', 'w.project_id as wf_project'])
        .where('r.id', '=', id)
        .executeTakeFirst();
    return row ? (row.run_project ?? row.wf_project) : undefined;
};

// The Task's project first, as the run list and transcript search read it (D12).
const agentRunParam: Resolver = async (req) => {
    const id = params(req)['id'];
    return id ? runProject(id) : undefined;
};

const jiraAttachmentParam: Resolver = async (req) => {
    const id = params(req)['id'];
    if (!id) return undefined;
    const row = await db.selectFrom('jira_attachments').select('item_id').where('id', '=', id).executeTakeFirst();
    if (!row) return undefined;
    return row.item_id ? projectOfItem(row.item_id) : null;
};

/** `:id` of a tracker source → its project (personal-source my-query routes). Add a bridge's sources table to the union. */
const trackerSourceParam =
    (table: 'jira_sources' | 'azdo_sources' | 'asana_sources' | 'linear_sources'): Resolver =>
    async (req) => {
        const id = Number(params(req)['id']);
        if (!Number.isSafeInteger(id)) return undefined;
        // Kysely is shown jira_sources for every table: each has id + project_id.
        const row = await db.selectFrom(table as 'jira_sources').select('project_id').where('id', '=', id).executeTakeFirst();
        return row?.project_id;
    };
const jiraSourceParam = trackerSourceParam('jira_sources');

/** POST /api/run: the project named, else the item's, else an org-level ad-hoc run. */
const runTarget: Resolver = async (req) => {
    const b = body(req);
    const projectId = str(b['project_id']);
    if (projectId) return namedProject(projectId);
    const issueId = str(b['issue_id']);
    if (issueId) return projectOfItem(issueId);
    return null;
};

/** POST /api/workflows: a project's workflow, or (no project) an org-level one. */
const workflowCreateTarget: Resolver = async (req) => {
    const projectId = str(body(req)['project_id']);
    return projectId ? namedProject(projectId) : null;
};

async function ownerOf(itemId: string | undefined): Promise<string | null | undefined> {
    if (!itemId) return undefined;
    const row = await db.selectFrom('items').select(['owner_user_id', 'parent_id']).where('id', '=', itemId).executeTakeFirst();
    if (!row) return undefined;
    if (row.owner_user_id || !row.parent_id) return row.owner_user_id;
    return ownerOf(row.parent_id);
}

// ADR 0058 — whose item or run a route touches, for the work-scope check.
async function itemTarget(itemId: string | null | undefined): Promise<IWorkTarget | undefined> {
    if (!itemId) return undefined;
    const row = await db.selectFrom('items').select('project_id').where('id', '=', itemId).executeTakeFirst();
    if (!row) return undefined;
    return { ownerUserId: (await ownerOf(itemId)) ?? null, projectId: row.project_id };
}

type Target = NonNullable<IProjectRule['scope']>;
const ITEM_T: Target = (req) => itemTarget(params(req)['id']);

const commentT: Target = async (req) => {
    const id = Number(params(req)['id']);
    if (!Number.isInteger(id)) return undefined;
    return itemTarget((await db.selectFrom('comments').select('item_id').where('id', '=', id).executeTakeFirst())?.item_id);
};

const linkT: Target = async (req) => {
    const id = Number(params(req)['linkId']);
    if (!Number.isInteger(id)) return undefined;
    return itemTarget((await db.selectFrom('item_links').select('from_id').where('id', '=', id).executeTakeFirst())?.from_id);
};

const externalLinkT: Target = async (req) => {
    const id = Number(params(req)['linkId']);
    if (!Number.isInteger(id)) return undefined;
    return itemTarget((await db.selectFrom('item_external_links').select('item_id').where('id', '=', id).executeTakeFirst())?.item_id);
};

const jiraAttachmentT: Target = async (req) => {
    const id = params(req)['id'];
    if (!id) return undefined;
    return itemTarget((await db.selectFrom('jira_attachments').select('item_id').where('id', '=', id).executeTakeFirst())?.item_id);
};

/** A workflow run belongs to its item's owner, else who started it. */
const workflowRunT: Target = async (req) => {
    const id = params(req)['id'];
    if (!id) return undefined;
    const row = await db
        .selectFrom('workflow_runs as r')
        .innerJoin('workflows as w', 'w.id', 'r.workflow_id')
        .select(['r.item_id', 'r.started_by_user_id', 'r.project_id as run_project', 'w.project_id as wf_project'])
        .where('r.id', '=', id)
        .executeTakeFirst();
    if (!row) return undefined;
    return (await itemTarget(row.item_id)) ?? { ownerUserId: row.started_by_user_id, projectId: row.run_project ?? row.wf_project };
};

/** An agent run belongs to who triggered it, else its item's owner (`runSpendCols`). */
const agentRunT: Target = async (req) => {
    const id = params(req)['id'];
    if (!id) return undefined;
    const row = await db.selectFrom('agent_runs').select(['triggered_by_user_id', 'item_id']).where('id', '=', id).executeTakeFirst();
    if (!row) return undefined;
    const owner = row.triggered_by_user_id ?? (row.item_id ? ((await ownerOf(row.item_id)) ?? null) : null);
    return { ownerUserId: owner, projectId: (await runProject(id)) ?? null };
};

/** A project member may stop, override or start runs on Tasks they own; project admins on any. */
function ownTask(itemOf: (req: FastifyRequest) => Promise<string | null | undefined>) {
    return async (req: FastifyRequest, role: ProjectRole, subject: ISubject): Promise<void> => {
        if (role === 'admin') return;
        const itemId = await itemOf(req);
        if (!itemId) return;
        const owner = await ownerOf(itemId);
        // A run nobody started acts inside its own project, as the Task's runs do.
        if (owner === null || owner === undefined || owner === subject.userId || !subject.userId) return;
        throw new ApiError('forbidden', 'Only the Task owner or a project admin can do that', 403);
    };
}

const runItem = async (req: FastifyRequest) => {
    const id = params(req)['id'];
    if (!id) return undefined;
    return (await db.selectFrom('workflow_runs').select('item_id').where('id', '=', id).executeTakeFirst())?.item_id;
};

const agentRunItem = async (req: FastifyRequest) => {
    const id = params(req)['id'];
    if (!id) return undefined;
    return (await db.selectFrom('agent_runs').select('item_id').where('id', '=', id).executeTakeFirst())?.item_id;
};

/** Status PATCH: `?override=` is the run-owner escape hatch. */
const overrideOwnTask = async (req: FastifyRequest, role: ProjectRole, subject: ISubject) => {
    const o = query(req)['override'];
    if (o === '1' || o === 'true') await ownTask(async (r) => params(r)['id'])(req, role, subject);
};

/** Reassigning a Task owner is a project-admin move. */
const ownerChangeIsAdmin = async (req: FastifyRequest, role: ProjectRole) => {
    if ('owner_user_id' in body(req) && role !== 'admin') {
        throw new ApiError('forbidden', 'Only a project admin can reassign the Task owner', 403);
    }
};

/** A person edits their own comment; project admins edit anyone's. */
const ownComment = async (req: FastifyRequest, role: ProjectRole, subject: ISubject) => {
    if (role === 'admin') return;
    const row = await db.selectFrom('comments').select(['author_user_id', 'author', 'agent_id']).where('id', '=', Number(params(req)['id'])).executeTakeFirst();
    if (!row) return;
    // An agent edits or deletes its own comment through its run token.
    if (row.author === 'agent' && subject.run && row.agent_id === subject.run.agent_id) return;
    if (row.author_user_id && row.author_user_id === subject.userId && !subject.run) return;
    throw new ApiError('forbidden', 'Only the author or a project admin can change this comment', 403);
};

/** Terminal sessions are personal: only their owner sees them. */
const ownCliSession = async (req: FastifyRequest, subject: ISubject) => {
    const id = params(req)['id'];
    if (!id) return;
    const row = await db.selectFrom('cli_sessions').select('user_id').where('id', '=', id).executeTakeFirst();
    if (!row) return;
    if (subject.run || row.user_id !== subject.userId) throw new ApiError('not_found', 'Not found', 404);
};

/** A runner's user revokes it, and so may an org admin; a shared runner (no user) only an org admin. */
const ownRunner = async (req: FastifyRequest, subject: ISubject) => {
    const id = params(req)['id'];
    if (!id) return;
    const row = await db.selectFrom('runners').select('user_id').where('id', '=', id).executeTakeFirst();
    if (!row) throw new ApiError('not_found', 'Runner not found', 404);
    if (subject.run) throw new ApiError('forbidden', 'A signed-in user is required', 403);
    if (row.user_id !== subject.userId && !subject.orgAdmin) throw new ApiError('not_found', 'Runner not found', 404);
};

/** A runner's folders are its user's alone: not an org admin's, not a run's. */
const ownRunnerOnly = async (req: FastifyRequest, subject: ISubject) => {
    const row = await db.selectFrom('runners').select('user_id').where('id', '=', params(req)['id'] ?? '').executeTakeFirst();
    if (!row || subject.run || row.user_id !== subject.userId) throw new ApiError('not_found', 'Runner not found', 404);
};

/** An agent may write its own memory from its run; otherwise memory is org library (an org admin in person or through the Assistant). */
const agentMemoryWrite = async (req: FastifyRequest, subject: ISubject) => {
    if (subject.orgAdmin && (!subject.run || subject.run.via === 'assistant')) return;
    if (subject.run && subject.run.agent_id === params(req)['id']) return;
    throw new ApiError('forbidden', 'Org admins only', 403);
};

/** A run is written under the project it is read under (D12); an org-level run by its starter or an org admin. */
function agentRunWrite(min: ProjectRole, check?: IProjectRule['check']) {
    return {
        custom: async (req: FastifyRequest, subject: ISubject) => {
            const id = params(req)['id'];
            if (!id) return;
            const row = await db.selectFrom('agent_runs').select('triggered_by_user_id').where('id', '=', id).executeTakeFirst();
            if (!row) return;
            const project = await runProject(id);
            if (project === undefined) return;
            if (project === null) {
                if ((subject.orgAdmin && !subject.run) || (subject.userId && row.triggered_by_user_id === subject.userId)) return;
                throw new ApiError('forbidden', 'Only who started this run or an org admin can do that', 403);
            }
            const { assertInWorkScope, requireProjectRole } = await import('./authz.js');
            const role = await requireProjectRole(req, project, min);
            if (role !== 'admin') {
                const t = await agentRunT(req);
                if (t) await assertInWorkScope(req, t);
            }
            if (check) await check(req, role, subject);
        },
    };
}

/** The single route's `member(ITEM)` rule applied to every id; ids matching no item are the handler's to report. */
const bulkItemsMember: RouteRule = {
    custom: async (req) => {
        const ids = body(req)['item_ids'];
        if (!Array.isArray(ids)) return;
        const strs = ids.filter((i): i is string => typeof i === 'string');
        if (strs.length === 0) return;
        const rows = await db.selectFrom('items').select(['id', 'project_id']).where('id', 'in', strs).execute();
        const { assertInWorkScope, requireProjectRole } = await import('./authz.js');
        for (const r of rows) {
            const role = await requireProjectRole(req, r.project_id, 'member');
            if (role !== 'admin') await assertInWorkScope(req, { ownerUserId: (await ownerOf(r.id)) ?? null, projectId: r.project_id });
        }
    },
};

const refuseRun =
    (why: string) =>
    async (_req: FastifyRequest, _role: ProjectRole | null, s: ISubject): Promise<void> => {
        if (s.run) throw new ApiError('forbidden', why, 403);
    };

/** A run or terminal token acts for its user, but never reads a secret back: an agent could print it into its output. */
const noRunToken = refuseRun('A run token cannot reveal a secret');

/** ADR 0052 — the assistant's usage and Slack app are for org admins in person. */
const noRunAssistantAdmin = refuseRun('A run token cannot read the assistant’s admin settings');
/**
 * Nor writes what decides who gets a secret: a setup script naming any
 * `${variable.KEY}` is substituted and shipped to the next run, so writing one
 * is reading that secret. The same goes for secret values, SSO and teams.
 */
const noRunWrite = refuseRun('A run token cannot change secrets, setup scripts, SSO or teams');

/** Project settings (required tools, workflow, team): a person's change, never an agent's. */
const noRunProjectWrite = refuseRun('A run token cannot change project settings');

/** A webhook URL's query string can carry a credential, so a run token neither reads nor changes log sinks. */
const noRunLogSink = refuseRun('A run token cannot read or change log sinks');

/** Listing a credential's repos spends its token on the host's API: a person adding a repo, never an agent. */
const noRunRepoList = refuseRun('A run token cannot list a credential’s repositories');

/**
 * The Atlas Assistant's catalog tools write the org library over a chat token
 * (ADR 0050), asking the person before each write; an agent's run or a
 * terminal never does, whoever its user is.
 */
const orgAdminOrAssistant: RouteRule = {
    custom: async (_req, s) => {
        if (s.run && s.run.via !== 'assistant') throw new ApiError('forbidden', 'A run token cannot do org-admin work', 403);
        if (!s.orgAdmin) throw new ApiError('forbidden', 'Org admins only', 403);
    },
};

/**
 * Personal rows a run reaches through `actingUserId`. A run that names its
 * user (a person started it, a terminal, an Assistant turn) acts for that
 * person; one that names nobody would fall back to the Task's owner or the
 * oldest org admin, so it is refused.
 */
const personalNamedRun: RouteRule = {
    custom: async (_req, s) => {
        if (s.run && !s.userId) throw new ApiError('forbidden', 'A run nobody started cannot change reminders or send notifications for anyone', 403);
    },
};

const orgAdminUser = (check: typeof noRunToken): RouteRule => ({
    custom: async (req, s) => {
        await check(req, null, s);
        if (!s.orgAdmin) throw new ApiError('forbidden', 'Org admins only', 403);
    },
});

const viewer = (project: Resolver, extra: Partial<IProjectRule> = {}): IProjectRule => ({ project, min: 'viewer', ...extra });
const member = (project: Resolver, extra: Partial<IProjectRule> = {}): IProjectRule => ({ project, min: 'member', ...extra });
const admin = (project: Resolver): IProjectRule => ({ project, min: 'admin' });

const P = projectParam('id');
const PP = projectParam('projectId');
const ITEM = itemParam('id');
const OWN_ITEM = { scope: ITEM_T };

export const ROUTE_RULES: Readonly<Record<string, RouteRule>> = {
    // Swagger UI and the spec (no data).
    'GET /api/docs': 'org_read',
    'GET /api/docs/static/index.html': 'org_read',
    'GET /api/docs/static/swagger-initializer.js': 'org_read',
    'GET /api/docs/json': 'org_read',
    'GET /api/docs/yaml': 'org_read',
    'GET /api/docs/static/*': 'org_read',

    // Identity and org administration.
    'POST /api/auth/logout': 'user',
    'GET /api/auth/me': 'user',
    'POST /api/auth/password': 'user',
    'PUT /api/admin/sso': orgAdminUser(noRunWrite),
    'GET /api/admin/scim-tokens': 'org_admin',
    'POST /api/admin/scim-tokens': orgAdminUser(noRunWrite),
    'DELETE /api/admin/scim-tokens/:id': orgAdminUser(noRunWrite),
    // SCIM 2.0 (routes/scim.ts): a SCIM token and nothing else.
    'GET /api/scim/v2/ServiceProviderConfig': 'scim',
    'GET /api/scim/v2/ResourceTypes': 'scim',
    'GET /api/scim/v2/Schemas': 'scim',
    'GET /api/scim/v2/Users': 'scim',
    'GET /api/scim/v2/Users/:id': 'scim',
    'POST /api/scim/v2/Users': 'scim',
    'PUT /api/scim/v2/Users/:id': 'scim',
    'PATCH /api/scim/v2/Users/:id': 'scim',
    'DELETE /api/scim/v2/Users/:id': 'scim',
    'GET /api/scim/v2/Groups': 'scim',
    'GET /api/scim/v2/Groups/:id': 'scim',
    'POST /api/scim/v2/Groups': 'scim',
    'PUT /api/scim/v2/Groups/:id': 'scim',
    'PATCH /api/scim/v2/Groups/:id': 'scim',
    'DELETE /api/scim/v2/Groups/:id': 'scim',
    'GET /api/admin/email': 'org_admin',
    'PUT /api/admin/email': orgAdminUser(noRunWrite),
    // Sends mail with the stored password: a person's click, never an agent's.
    'POST /api/admin/email/test': orgAdminUser(noRunWrite),
    'GET /api/admin/config-repo': 'org_admin',
    'PUT /api/admin/config-repo': orgAdminUser(noRunWrite),
    'POST /api/admin/config-repo/backup': orgAdminUser(noRunWrite),
    'POST /api/admin/config-repo/restore': orgAdminUser(noRunWrite),
    'GET /api/license': 'user',
    'GET /api/about': 'user',
    'PUT /api/admin/license': 'org_admin',
    'GET /api/admin/license/usage-report': 'org_admin',
    'GET /api/users': 'user',
    'GET /api/admin/users': 'org_admin',
    'POST /api/admin/users': 'org_admin',
    'PATCH /api/admin/users/:id': 'org_admin',
    'GET /api/admin/audit': 'org_admin',
    // Log streaming (ADR 0045): a sink decides where the audit trail goes, so an agent never changes or fires one.
    'GET /api/admin/log-sinks': orgAdminUser(noRunLogSink),
    'POST /api/admin/log-sinks': orgAdminUser(noRunLogSink),
    'PATCH /api/admin/log-sinks/:id': orgAdminUser(noRunLogSink),
    'DELETE /api/admin/log-sinks/:id': orgAdminUser(noRunLogSink),
    'POST /api/admin/log-sinks/:id/test': orgAdminUser(noRunLogSink),
    'GET /api/admin/log-sinks/:id/dead-letters': orgAdminUser(noRunLogSink),
    'POST /api/admin/log-sinks/:id/dead-letters': orgAdminUser(noRunLogSink),
    'GET /api/budgets': 'org_admin',
    'PUT /api/budgets': 'org_admin',
    // Teams (a project inherits its team's roles). Members read the names for the project Team picker.
    'GET /api/teams': 'org_read',
    'GET /api/admin/teams': 'org_admin',
    'POST /api/admin/teams': orgAdminUser(noRunWrite),
    'PATCH /api/admin/teams/:id': orgAdminUser(noRunWrite),
    'DELETE /api/admin/teams/:id': orgAdminUser(noRunWrite),
    'PUT /api/admin/teams/:id/members/:userId': orgAdminUser(noRunWrite),
    'DELETE /api/admin/teams/:id/members/:userId': orgAdminUser(noRunWrite),
    'GET /api/settings': 'org_read',
    'PATCH /api/settings': 'org_admin',
    'POST /api/settings/log-level': 'org_admin',
    'GET /api/_perf/routes': 'org_admin',
    'GET /api/_perf/process': 'org_admin',

    // Personal.
    'GET /api/me/preferences': 'user',
    'PATCH /api/me/preferences': 'user',
    'POST /api/me/preferences/notify-test': 'user',
    'POST /api/me/preferences/reveal-token': 'user',
    'POST /api/me/preferences/reveal-webhook': 'user',
    'GET /api/me/jira': 'user',
    'PUT /api/me/jira': 'user',
    'DELETE /api/me/jira': 'user',
    'POST /api/me/jira/reveal-token': 'user',
    'POST /api/me/jira/test': 'user',
    'POST /api/me/jira/sync': 'user',
    // ADR 0057 — a person's own OAuth connections; start/callback are their browser's navigations.
    'GET /api/me/connections': 'user',
    'GET /api/me/connections/:provider/start': 'user',
    'GET /api/me/connections/:provider/callback': 'user',
    'DELETE /api/me/connections/:provider': 'user',
    'GET /api/me/connections/github/repos': 'user',
    'GET /api/admin/oauth-apps': 'org_admin',
    'PUT /api/admin/oauth-apps': orgAdminUser(noRunWrite),
    // The runner's owner's own GitHub grant (the configure wizard); a shared runner gets 404.
    'GET /api/runner/github-token': 'runner',
    // Which connections the runner's owner has, never a token (the configure wizard).
    'GET /api/runner/connections': 'runner',
    'GET /api/reminders': 'personal',
    'GET /api/reminders/:id/fires': 'personal',
    'POST /api/reminders/:id/snooze': personalNamedRun,
    'GET /api/reminders/:id': 'personal',
    'POST /api/reminders': personalNamedRun,
    'PATCH /api/reminders/:id': personalNamedRun,
    'DELETE /api/reminders/:id': personalNamedRun,
    'GET /api/scratch-pad': 'user',
    'GET /api/scratch-pad/:id': 'user',
    'POST /api/scratch-pad': 'user',
    'PATCH /api/scratch-pad/:id': 'user',
    'DELETE /api/scratch-pad/:id': 'user',
    'GET /api/notifications': 'personal',
    'PATCH /api/notifications/:id/sent': 'personal',
    'POST /api/notifications/:id/resend': 'personal',
    'POST /api/notifications/:id/cancel': 'personal',
    'POST /api/notifications/mark-all-read': 'personal',
    'POST /api/notifications/:id/read': 'personal',
    'POST /api/notifications/send-external': personalNamedRun,
    'GET /api/push-subscriptions/vapid-public-key': 'org_read',
    'POST /api/push-subscriptions/subscribe': 'user',
    'POST /api/push-subscriptions/unsubscribe': 'user',
    'POST /api/push-subscriptions/test': 'user',
    'GET /api/events': 'user',
    'GET /api/cli/sessions': 'user',
    'POST /api/cli/sessions': member(bodyProject('project_id'), { scope: (req) => itemTarget(str(body(req)['item_id'])) }),
    // A terminal in any folder on the API host (local execution mode): the host's own shell.
    'POST /api/cli/sessions/standalone': 'user',
    // Runners (Enterprise P3).
    'GET /api/runners/connect': 'runner',
    'GET /api/runners/connect-requests/:code': 'user',
    'POST /api/runners/approve': 'user',
    'GET /api/runners': 'personal',
    'GET /api/admin/runners': 'org_admin',
    'PATCH /api/admin/runners/:id': 'org_admin',
    'GET /api/runners/:id': { custom: ownRunner },
    // The owner's own personal runner only (labels); org admins use PATCH /api/admin/runners/:id (F6, F27).
    'PATCH /api/runners/:id': { custom: ownRunnerOnly },
    'POST /api/runners/:id/probe': { custom: ownRunner },
    'DELETE /api/runners/:id': { custom: ownRunner },
    'GET /api/runners/:id/fs': { custom: ownRunnerOnly },
    // Wave 11: the Get started checklist, for a signed-in person only (no run token, F8).
    'GET /api/onboarding': 'user',
    'GET /api/cli/sessions/:id': { custom: ownCliSession },
    'POST /api/cli/sessions/:id/pause': { custom: ownCliSession },
    'POST /api/cli/sessions/:id/resume': { custom: ownCliSession },
    'POST /api/cli/sessions/:id/preflight-stop': { custom: ownCliSession },
    'GET /api/cli/sessions/:id/diff': { custom: ownCliSession },
    'GET /api/cli/sessions/:id/diff/file': { custom: ownCliSession },
    'POST /api/cli/sessions/:id/stop': { custom: ownCliSession },
    'GET /api/cli/sessions/:id/transcript': { custom: ownCliSession },
    'DELETE /api/cli/sessions/:id': { custom: ownCliSession },
    'GET /api/cli/sessions/:id/stream': { custom: ownCliSession },

    // Org library (admins edit, members read).
    'GET /api/agents': 'org_read',
    'GET /api/agents/:id': 'org_read',
    'POST /api/agents': orgAdminOrAssistant,
    'PATCH /api/agents/:id': orgAdminOrAssistant,
    'DELETE /api/agents/:id': orgAdminOrAssistant,
    'GET /api/agents/:id/runs': 'list',
    'GET /api/agents/:id/checklists': 'org_read',
    'PUT /api/agents/:id/checklists': orgAdminOrAssistant,
    'GET /api/agents/:id/memory': 'org_read',
    'PUT /api/agents/:id/memory': { custom: agentMemoryWrite },
    'POST /api/agents/:id/memory/regenerate': 'org_admin',
    'GET /api/agents/:id/memory/history': 'org_read',
    'GET /api/agents/:id/commit-verifications': 'list',
    'GET /api/agents/:id/prompt-versions': 'org_read',
    // The agent is org library; a named item's title, comments and spec go into the prompt.
    'POST /api/agents/:id/compile-prompt': viewer((req) => projectOfItem(str(body(req)['issue_id'])), { scope: (req) => itemTarget(str(body(req)['issue_id'])) }),
    'GET /api/agents/:id/tests': 'org_admin',
    'GET /api/agents/:id/cost-estimate': 'org_read',
    'GET /api/agents/:id/starter-tests': 'org_read',
    // Fleet scorecards aggregate every project's runs: org admins only (P2
    // ruling); members read per-project health and analytics instead.
    'GET /api/agents/performance': 'org_admin',
    'GET /api/agents/:id/performance': 'org_admin',
    // Golden-set scorecards carry cost across every fixture run: org admins only, like fleet performance.
    'GET /api/evals/scorecards': 'org_admin',
    'GET /api/evals/scorecards/:id': 'org_admin',
    'POST /api/agents/:id/tests': 'org_admin',
    'PATCH /api/agent-tests/:testId': 'org_admin',
    'DELETE /api/agent-tests/:testId': 'org_admin',
    'GET /api/agent-tests/:testId/runs': 'org_admin',
    'GET /api/agent-tests/:testId/batches': 'org_admin',
    'POST /api/agent-tests/:testId/run': 'org_admin',
    'POST /api/agents/:id/test-suite/runs': 'org_admin',
    'GET /api/agent-qualification': 'org_read',
    'POST /api/agents/:id/prompt-versions/:version/revert': 'org_admin',
    'POST /api/agents/:id/accept-upgrade': 'org_admin',
    'POST /api/agents/:id/dismiss-upgrade': 'org_admin',
    'POST /api/agents/:id/detach': 'org_admin',
    'GET /api/agents/:id/export': 'org_read',
    'POST /api/agents/import': 'org_admin',
    'GET /api/marketplace/agents': 'org_read',
    'GET /api/marketplace/agents/:id': 'org_read',
    'POST /api/marketplace/agents/:id/install': orgAdminOrAssistant,
    'GET /api/marketplace/agents/:catalog_id/diff/:agent_id': 'org_read',
    'GET /api/marketplace/agents/:id/export': 'org_read',
    'GET /api/roles': 'org_read',
    'GET /api/roles/:id': 'org_read',
    'PATCH /api/roles/:id': 'org_admin',
    'GET /api/cli-models': 'org_read',
    'POST /api/cli-models': 'org_admin',
    'PATCH /api/cli-models/:id': 'org_admin',
    'DELETE /api/cli-models/:id': 'org_admin',
    'GET /api/cli/availability': 'org_read',
    'GET /api/tool-catalog': 'org_read',
    'GET /api/guardrails': 'org_read',
    'POST /api/guardrails': 'org_admin',
    'PATCH /api/guardrails/:id': 'org_admin',
    'DELETE /api/guardrails/:id': 'org_admin',
    'POST /api/guardrails/save': 'org_admin',
    'GET /api/guardrail-scripts': 'org_read',
    'POST /api/guardrail-scripts': 'org_admin',
    'PATCH /api/guardrail-scripts/:id': 'org_admin',
    'DELETE /api/guardrail-scripts/:id': 'org_admin',
    // Org shared secrets and service credentials are admin-only; the
    // credential list (no secrets) feeds every project's repo picker.
    'GET /api/environment-secrets': 'org_admin',
    'GET /api/environment-secrets/:key/value': orgAdminUser(noRunToken),
    'PUT /api/environment-secrets': orgAdminUser(noRunWrite),
    'GET /api/credentials': 'org_read',
    'GET /api/credentials/:id': 'org_admin',
    'GET /api/credentials/:id/token': orgAdminUser(noRunToken),
    // The Add repo picker: admin of the project the repo is being added to (`?project_id=`).
    'GET /api/credentials/:id/repos': { ...admin((req) => namedProject(query(req)['project_id'])), check: noRunRepoList },
    'POST /api/credentials': 'org_admin',
    'PATCH /api/credentials/:id': 'org_admin',
    'DELETE /api/credentials/:id': 'org_admin',
    'POST /api/credentials/:id/refresh': 'org_admin',
    'GET /api/workflows/templates': 'org_read',
    'GET /api/workflows/templates/:id/export': 'org_read',
    'GET /api/marketplace/workflows': 'org_read',
    'GET /api/marketplace/workflows/:id': 'org_read',
    'GET /api/marketplace/workflows/:id/export': 'org_read',
    'POST /api/marketplace/workflows/:id/use': admin(bodyProject('project_id')),
    'DELETE /api/marketplace/workflows/:id': 'org_admin',
    'POST /api/workflows/:id/publish': 'org_admin',

    // Projects.
    'GET /api/projects': 'list',
    'GET /api/projects/paged': 'list',
    'GET /api/projects/task-summary': 'list',
    'GET /api/projects/prefix-available': 'org_read',
    // Probes a path on the API host.
    'GET /api/projects/folder-origin': 'org_admin',
    'POST /api/projects': 'user',
    'GET /api/repos': 'list',
    'GET /api/projects/:id': viewer(P),
    'GET /api/projects/:id/health': viewer(P),
    // `shared_runners` in the body also needs an org admin (checked in the route).
    // Never a run token: required_tools can hold every Task of the project, and an agent has no business here (review M10).
    'PATCH /api/projects/:id': { ...admin(P), check: noRunProjectWrite },
    'DELETE /api/projects/:id': admin(P),
    'POST /api/projects/:id/delete': admin(P),
    'POST /api/projects/:id/generate-ai-scaffold': admin(P),
    'GET /api/projects/:id/budget': admin(P),
    'PUT /api/projects/:id/budget': admin(P),
    'GET /api/projects/:id/members': viewer(P),
    'POST /api/projects/:id/members': admin(P),
    'PATCH /api/projects/:id/members/:userId': admin(P),
    'DELETE /api/projects/:id/members/:userId': admin(P),
    'GET /api/projects/:id/repos': viewer(P),
    'POST /api/projects/:id/repos': { ...admin(P), check: noRunWrite },
    'PATCH /api/projects/:id/repos/:repoId': { ...admin(P), check: noRunWrite },
    'DELETE /api/projects/:id/repos/:repoId': admin(P),
    'POST /api/projects/:id/repos/:repoId/reveal': member(P),
    // Runs a secret-substituted script on the caller's own runner: never for an agent's run token (F8).
    'POST /api/projects/:id/repos/:repoId/setup-test': { ...member(P), check: noRunToken },
    'POST /api/projects/:id/repos/:repoId/reclone': admin(P),
    'GET /api/projects/:id/repos/:repoId/status': viewer(P),
    'GET /api/projects/:id/repos/:repoId/head': viewer(P),
    'GET /api/projects/:id/env': admin(P),
    'GET /api/projects/:id/env/:key/value': { ...admin(P), check: noRunToken },
    'PUT /api/projects/:id/env': { ...admin(P), check: noRunWrite },
    'GET /api/projects/:id/repos/:repoId/env': admin(P),
    'GET /api/projects/:id/repos/:repoId/env/:key/value': { ...admin(P), check: noRunToken },
    'PUT /api/projects/:id/repos/:repoId/env': { ...admin(P), check: noRunWrite },
    'POST /api/projects/:projectId/jira-sync': admin(PP),
    'GET /api/projects/:projectId/jira-sources': viewer(PP),
    'POST /api/projects/:projectId/jira-sources': admin(PP),
    'PATCH /api/projects/:projectId/jira-sources/:id': admin(PP),
    'DELETE /api/projects/:projectId/jira-sources/:id': admin(PP),
    // A member's own query on a personal source: any member, own row only (the handler keys it by caller).
    'GET /api/jira/sources/:id/my-query': member(jiraSourceParam),
    'PUT /api/jira/sources/:id/my-query': member(jiraSourceParam),
    'DELETE /api/jira/sources/:id/my-query': member(jiraSourceParam),
    'POST /api/jira/sources/:id/my-query/test': member(jiraSourceParam),
    // GitHub Issues sources store no secret (each uses its repo's credential).
    'GET /api/projects/:projectId/github-issue-sources': viewer(PP),
    'POST /api/projects/:projectId/github-issue-sources': admin(PP),
    'PATCH /api/projects/:projectId/github-issue-sources/:id': admin(PP),
    'DELETE /api/projects/:projectId/github-issue-sources/:id': admin(PP),
    'POST /api/projects/:projectId/github-issues-sync': admin(PP),
    'GET /api/projects/:projectId/gitlab-issue-sources': viewer(PP),
    'POST /api/projects/:projectId/gitlab-issue-sources': admin(PP),
    'PATCH /api/projects/:projectId/gitlab-issue-sources/:id': admin(PP),
    'DELETE /api/projects/:projectId/gitlab-issue-sources/:id': admin(PP),
    'POST /api/projects/:projectId/gitlab-issues-sync': admin(PP),
    // Linear (ADR 0046): one org key, set by an org admin in person; never a run, runner or SCIM token.
    // ADR 0050 — Atlas Assistant. Conversations are a person's own (`user`: no run or chat token).
    'GET /api/admin/assistant': 'user',
    'PUT /api/admin/assistant': orgAdminUser(noRunWrite),
    'DELETE /api/admin/assistant': orgAdminUser(noRunWrite),
    'POST /api/admin/assistant/test': orgAdminUser(noRunWrite),
    'GET /api/chat/conversations': 'user',
    'POST /api/chat/conversations': 'user',
    'GET /api/chat/conversations/:id': 'user',
    'DELETE /api/chat/conversations/:id': 'user',
    'POST /api/chat/conversations/:id/messages': 'user',
    'POST /api/chat/approvals/:id': 'user',
    'POST /api/chat/conversations/:id/attachments': 'user',
    'GET /api/chat/attachments/:id': 'user',
    'GET /api/admin/assistant/usage': orgAdminUser(noRunAssistantAdmin),
    'GET /api/admin/assistant/slack': orgAdminUser(noRunAssistantAdmin),
    'PUT /api/admin/assistant/slack': orgAdminUser(noRunWrite),
    'DELETE /api/admin/assistant/slack': orgAdminUser(noRunWrite),
    'GET /api/admin/assistant/teams': orgAdminUser(noRunAssistantAdmin),
    'PUT /api/admin/assistant/teams': orgAdminUser(noRunWrite),
    'DELETE /api/admin/assistant/teams': orgAdminUser(noRunWrite),
    'GET /api/me/assistant-memory': 'user',
    'PUT /api/me/assistant-memory': 'user',
    'DELETE /api/me/assistant-memory': 'user',
    'GET /api/me/assistant-digest': 'user',
    'PUT /api/me/assistant-digest': 'user',
    'GET /api/linear/connection': 'user',
    'PUT /api/linear/connection': orgAdminUser(noRunWrite),
    'DELETE /api/linear/connection': orgAdminUser(noRunWrite),
    'GET /api/projects/:projectId/linear-teams': admin(PP),
    'GET /api/projects/:projectId/linear-sources': viewer(PP),
    'POST /api/projects/:projectId/linear-sources': admin(PP),
    'PATCH /api/projects/:projectId/linear-sources/:id': admin(PP),
    'DELETE /api/projects/:projectId/linear-sources/:id': admin(PP),
    'POST /api/projects/:projectId/linear-sync': admin(PP),
    'GET /api/linear/sources/:id/my-query': member(trackerSourceParam('linear_sources')),
    'PUT /api/linear/sources/:id/my-query': member(trackerSourceParam('linear_sources')),
    'DELETE /api/linear/sources/:id/my-query': member(trackerSourceParam('linear_sources')),
    'POST /api/linear/sources/:id/my-query/test': member(trackerSourceParam('linear_sources')),
    // Asana (ADR 0053): the Linear rules — one org token, set by an org admin in person.
    'GET /api/asana/connection': 'user',
    'PUT /api/asana/connection': orgAdminUser(noRunWrite),
    'DELETE /api/asana/connection': orgAdminUser(noRunWrite),
    'GET /api/projects/:projectId/asana-projects': admin(PP),
    'GET /api/projects/:projectId/asana-projects/:gid/sections': admin(PP),
    'GET /api/projects/:projectId/asana-sources': viewer(PP),
    'POST /api/projects/:projectId/asana-sources': admin(PP),
    'PATCH /api/projects/:projectId/asana-sources/:id': admin(PP),
    'DELETE /api/projects/:projectId/asana-sources/:id': admin(PP),
    'POST /api/projects/:projectId/asana-sync': admin(PP),
    'GET /api/asana/sources/:id/sections': member(trackerSourceParam('asana_sources')),
    'GET /api/asana/sources/:id/my-query': member(trackerSourceParam('asana_sources')),
    'PUT /api/asana/sources/:id/my-query': member(trackerSourceParam('asana_sources')),
    'DELETE /api/asana/sources/:id/my-query': member(trackerSourceParam('asana_sources')),
    'POST /api/asana/sources/:id/my-query/test': member(trackerSourceParam('asana_sources')),
    // Azure DevOps Boards (ADR 0054): like Linear, one org token set by an org admin in person.
    'GET /api/azdo/connection': 'user',
    'PUT /api/azdo/connection': orgAdminUser(noRunWrite),
    'DELETE /api/azdo/connection': orgAdminUser(noRunWrite),
    'GET /api/projects/:projectId/azdo-projects': admin(PP),
    'GET /api/projects/:projectId/azdo-areas': admin(PP),
    'GET /api/projects/:projectId/azdo-states': admin(PP),
    'GET /api/projects/:projectId/azdo-sources': viewer(PP),
    'POST /api/projects/:projectId/azdo-sources': admin(PP),
    'PATCH /api/projects/:projectId/azdo-sources/:id': admin(PP),
    'DELETE /api/projects/:projectId/azdo-sources/:id': admin(PP),
    'POST /api/projects/:projectId/azdo-sync': admin(PP),
    'GET /api/azdo/sources/:id/my-query': member(trackerSourceParam('azdo_sources')),
    'PUT /api/azdo/sources/:id/my-query': member(trackerSourceParam('azdo_sources')),
    'DELETE /api/azdo/sources/:id/my-query': member(trackerSourceParam('azdo_sources')),
    'POST /api/azdo/sources/:id/my-query/test': member(trackerSourceParam('azdo_sources')),
    'GET /api/projects/:projectId/guardrails': viewer(PP),
    'POST /api/projects/:projectId/guardrails': admin(PP),
    'PATCH /api/projects/:projectId/guardrails/:id': admin(PP),
    'PATCH /api/projects/:projectId/guardrails/:id/toggle': admin(PP),
    'DELETE /api/projects/:projectId/guardrails/:id': admin(PP),
    'GET /api/projects/:projectId/guardrail-scripts': viewer(PP),
    'POST /api/projects/:projectId/guardrail-scripts': admin(PP),
    'PATCH /api/projects/:projectId/guardrail-scripts/:id': admin(PP),
    'DELETE /api/projects/:projectId/guardrail-scripts/:id': admin(PP),
    'GET /api/jira-attachments/:id': viewer(jiraAttachmentParam, { scope: jiraAttachmentT }),

    // Tasks, sub-tasks, comments, links.
    'GET /api/tasks': 'list',
    'GET /api/tasks/stats': 'list',
    'GET /api/labels': 'list',
    'GET /api/sub-tasks': 'list',
    'GET /api/issues/tree': 'list',
    'GET /api/search': 'list',
    // Runs by visibleProjectIds; terminal hits are the caller's own sessions, none for a run token.
    'GET /api/search/transcripts': 'list',
    'GET /api/tasks/:id': viewer(ITEM, OWN_ITEM),
    'GET /api/tasks/:id/transcripts': viewer(ITEM, OWN_ITEM),
    'GET /api/tasks/:id/full': viewer(ITEM, OWN_ITEM),
    'POST /api/tasks': member(bodyProject('project_id')),
    'PATCH /api/tasks/:id': member(ITEM, { check: ownerChangeIsAdmin, scope: ITEM_T }),
    'PATCH /api/tasks/:id/status': member(ITEM, { check: overrideOwnTask, scope: ITEM_T }),
    'PUT /api/tasks/:id/sub-tasks/order': member(ITEM, OWN_ITEM),
    'PATCH /api/tasks/:id/assign': member(ITEM, OWN_ITEM),
    'DELETE /api/tasks/:id': member(ITEM, OWN_ITEM),
    'GET /api/tasks/:id/sub-tasks': viewer(ITEM, OWN_ITEM),
    'POST /api/tasks/:id/sub-tasks': member(ITEM, OWN_ITEM),
    'GET /api/sub-tasks/:id': viewer(ITEM, OWN_ITEM),
    'GET /api/sub-tasks/:id/full': viewer(ITEM, OWN_ITEM),
    'PATCH /api/sub-tasks/:id': member(ITEM, OWN_ITEM),
    'PATCH /api/sub-tasks/:id/status': member(ITEM, { check: overrideOwnTask, scope: ITEM_T }),
    'PATCH /api/sub-tasks/:id/assign': member(ITEM, OWN_ITEM),
    'DELETE /api/sub-tasks/:id': member(ITEM, OWN_ITEM),
    'GET /api/comments': viewer((req) => projectOfItem(query(req)['issue_id']), { scope: (req) => itemTarget(query(req)['issue_id']) }),
    'POST /api/comments': member((req) => projectOfItem(str(body(req)['issue_id'])), { scope: (req) => itemTarget(str(body(req)['issue_id'])) }),
    'PATCH /api/comments/:id': member(commentParam, { check: ownComment, scope: commentT }),
    'DELETE /api/comments/:id': member(commentParam, { check: ownComment, scope: commentT }),
    'GET /api/issues/:type/:id/activity': viewer(ITEM, OWN_ITEM),
    'POST /api/issues/:type/:id/history/prune': admin(ITEM),
    'GET /api/issues/:type/:id/links': viewer(ITEM, OWN_ITEM),
    'POST /api/issues/:type/:id/links': member(ITEM, OWN_ITEM),
    'DELETE /api/issues/links/:linkId': member(linkParam, { scope: linkT }),
    'GET /api/issues/:type/:id/external-links': viewer(ITEM, OWN_ITEM),
    'POST /api/issues/:type/:id/external-links/refresh': member(ITEM, OWN_ITEM),
    'POST /api/issues/:type/:id/external-links': member(ITEM, OWN_ITEM),
    'DELETE /api/issues/external-links/:linkId': member(externalLinkParam, { scope: externalLinkT }),
    'GET /api/issues/:type/:id/reply-context': viewer(ITEM, OWN_ITEM),
    'POST /api/issues/:type/:id/reply': member(ITEM, OWN_ITEM),

    // Workflows and runs.
    'GET /api/workflows': 'list',
    'GET /api/workflow-queue': 'list',
    'POST /api/workflows': admin(workflowCreateTarget),
    'POST /api/workflows/from-template': admin(workflowCreateTarget),
    'POST /api/workflows/import': 'handler',
    'GET /api/workflows/:id': viewer(workflowParam),
    'GET /api/workflows/:id/export': viewer(workflowParam),
    'PATCH /api/workflows/:id': admin(workflowParam),
    'DELETE /api/workflows/:id': admin(workflowParam),
    'POST /api/workflows/:id/upgrade': admin(workflowParam),
    'GET /api/workflows/:id/runs': viewer(workflowParam),
    'POST /api/workflows/:id/runs': member(workflowParam, {
        check: ownTask(async (req) => str(body(req)['item_id'])),
        scope: (req) => itemTarget(str(body(req)['item_id'])),
    }),
    'GET /api/workflows/:id/tests': 'org_admin',
    'POST /api/workflows/:id/tests': 'org_admin',
    'GET /api/workflows/:id/evals/parked': 'org_admin',
    'GET /api/workflow-runs/:id': viewer(workflowRunParam, { scope: workflowRunT }),
    'GET /api/workflow-runs/:id/gate-results': viewer(workflowRunParam, { scope: workflowRunT }),
    'GET /api/workflow-runs/:id/diff': viewer(workflowRunParam, { scope: workflowRunT }),
    'GET /api/workflow-runs/:id/diff/file': viewer(workflowRunParam, { scope: workflowRunT }),
    'POST /api/workflow-runs/:id/stop': member(workflowRunParam, { check: ownTask(runItem), scope: workflowRunT }),
    'POST /api/workflow-runs/:id/resume': member(workflowRunParam, { check: ownTask(runItem), scope: workflowRunT }),
    // For-each bulk actions: the same rule as stop and resume.
    'POST /api/workflow-runs/:id/foreach/cancel-waiting': member(workflowRunParam, { check: ownTask(runItem), scope: workflowRunT }),
    'POST /api/workflow-runs/:id/foreach/retry-failed': member(workflowRunParam, { check: ownTask(runItem), scope: workflowRunT }),
    'GET /api/items/:id/workflow-runs': viewer(ITEM, OWN_ITEM),
    'PUT /api/items/:id/workflow': member(ITEM, OWN_ITEM),
    'POST /api/workflows/:id/queue': bulkItemsMember,
    'POST /api/run': member(runTarget, {
        orphan: 'any',
        check: ownTask(async (req) => str(body(req)['issue_id'])),
        scope: (req) => itemTarget(str(body(req)['issue_id'])),
    }),
    'GET /api/run': 'list',
    'GET /api/run/:id': viewer(agentRunParam, { scope: agentRunT }),
    'GET /api/run/:id/transcript': viewer(agentRunParam, { scope: agentRunT }),
    'DELETE /api/run/:id': agentRunWrite('admin'),
    'POST /api/run/:id/stop': agentRunWrite('member', ownTask(agentRunItem)),

    // Counts, dashboards, analytics.
    'GET /api/counts': 'list',
    'GET /api/counts/queue-by-agent': 'list',
    'GET /api/counts/project/:id': viewer(P),
    'GET /api/dashboard': 'list',
    'GET /api/analytics/delivery': 'org_admin',
    'GET /api/analytics/workflows': 'org_admin',
    'GET /api/analytics': 'list',
    'GET /api/analytics/project/:projectId': viewer(PP),
    'GET /api/analytics/project/:projectId/tasks': viewer(PP),
    'GET /api/analytics/task/:taskId': viewer(itemParam('taskId'), { scope: (req) => itemTarget(params(req)['taskId']) }),
    'GET /api/analytics/task/:taskId/children': viewer(itemParam('taskId'), { scope: (req) => itemTarget(params(req)['taskId']) }),
};
