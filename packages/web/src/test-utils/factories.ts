// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type {
    IAgent,
    IComment,
    INotification,
    IOrgSettings,
    IProject,
    IProjectRepo,
    ISubTask,
    ITask,
    ITaskListItem,
    IUser,
    IUserPreferences,
} from '@atlas/shared';

// Hand-rolled factories with deterministic defaults. Mirrors the api-side
// `packages/api/tests/_factories.ts` shape so a fixture authored on one side
// reads naturally on the other.

const ISO = '2026-05-16T00:00:00.000Z';

export function makeProject(overrides: Partial<IProject> = {}): IProject {
    return {
        id: 'p1',
        name: 'Atlas',
        issue_key_prefix: 'ATL',
        description: '',
        status: 'active',
        guardrails_md: '',
        default_workflow_id: null,
        jira_status_map: null,
        created_at: ISO,
        updated_at: ISO,
        last_activity_at: ISO,
        team_id: null,
        team_name: null,
        branch_prefix: 'atlas',
        shared_runners: false,
        required_tools: [],
        ...overrides,
    };
}

/** Defaults to project p1's first repo (which carries the project's id, as migration 045 leaves it). */
export function makeProjectRepo(overrides: Partial<IProjectRepo> = {}): IProjectRepo {
    return {
        id: 'p1',
        project_id: 'p1',
        name: 'atlas',
        git_url: 'https://github.com/example/atlas',
        git_path: '/tmp/atlas',
        credential_id: null,
        default_branch: 'main',
        clone_status: 'ready',
        setup_sh_body: '',
        setup_ps1_body: '',
        max_concurrent_tasks: 1,
        branch_url_template: null,
        test_command: null,
        provider: 'github',
        ...overrides,
    };
}

export function makeAgent(overrides: Partial<IAgent> = {}): IAgent {
    return {
        id: 'agent-coder',
        name: 'Coder',
        category: 'software-dev',
        cli: 'claude',
        model: 'claude-opus-4-7',
        effort: 'medium',
        framework: 'tdd',
        prompt_md: '',
        prompt_version: 1,
        status: 'active',
        accent_color: '#31AB46',
        sort_order: 1,
        description: '',
        designation: '',
        role_id: null,
        glyph: '',
        memory_cadence: 1,
        kind_slug: 'custom',
        settings_json: {},
        marketplace_source_id: null,
        marketplace_pulled_version: null,
        created_at: ISO,
        updated_at: ISO,
        ...overrides,
    };
}

export function makeTask(overrides: Partial<ITask> = {}): ITask {
    return {
        id: 'ATL-1',
        project_id: 'p1',
        title: 'Task One',
        description: '',
        status: 'draft',
        assignee_agent_id: null,
        workflow_id: null,
        reporter_agent_id: null,
        priority: 'normal',
        acceptance_criteria: '',
        spec_md: null,
        pr_url: null,
        labels: [],
        repo_ids: [],
        worktree_branch: null,
        worktree_path: null,
        created_at: ISO,
        updated_at: ISO,
        ...overrides,
    };
}

export function makeTaskListItem(overrides: Partial<ITaskListItem> = {}): ITaskListItem {
    return { ...makeTask(), sub_task_count: 0, ...overrides };
}

export function makeSubTask(overrides: Partial<ISubTask> = {}): ISubTask {
    return {
        id: 'ATL-3',
        task_id: 'ATL-1',
        title: 'Sub-task One',
        description: '',
        status: 'draft',
        assignee_agent_id: null,
        reporter_agent_id: null,
        priority: 'normal',
        acceptance_criteria: '',
        labels: [],
        started_at: null,
        created_at: ISO,
        updated_at: ISO,
        ...overrides,
    };
}

export function makeComment(overrides: Partial<IComment> = {}): IComment {
    return {
        id: 1,
        author: 'owner',
        agent_id: null,
        agent_name: null,
        issue_type: 'task',
        issue_id: 'ATL-1',
        body: 'looks good',
        edited_at: null,
        created_at: ISO,
        ...overrides,
    };
}

export function makeNotification(overrides: Partial<INotification> = {}): INotification {
    return {
        id: 1,
        event_type: 'item.status_changed:in_review',
        message: 'Task ATL-1 moved to In Review',
        issue_type: 'task',
        issue_id: 'ATL-1',
        project_id: 'p1',
        sent_external: 0,
        kind: 'needs_you',
        agent_id: null,
        external_status: 'none',
        failure_reason: null,
        push_status: 'none',
        push_failure_reason: null,
        read_at: null,
        link_url: null,
        external_deferred_at: null,
        reminder_id: null,
        in_app: true,
        created_at: ISO,
        ...overrides,
    };
}

export function makeUser(overrides: Partial<IUser> = {}): IUser {
    return {
        id: 'u1',
        email: 'ada@example.com',
        display_name: 'Ada',
        accent_color: '#007AC9',
        org_role: 'admin',
        manager_id: null,
        status: 'active',
        has_password: true,
        has_sso: false,
        must_change_password: false,
        last_login_at: ISO,
        created_at: ISO,
        ...overrides,
    };
}

export function makeOrgSettings(overrides: Partial<IOrgSettings> = {}): IOrgSettings {
    return {
        org_name: 'Acme',
        public_url: 'http://localhost:4000',
        scheduling_timezone: 'UTC',
        local_login_enabled: true,
        oidc_issuer: null,
        oidc_client_id: null,
        oidc_client_secret_set: false,
        oidc_allowed_domains: [],
        oidc_admin_group: null,
        oidc_groups_scope: 'groups',
        oidc_groups_claim: 'groups',
        sso_protocol: 'oidc',
        saml_idp_entity_id: null,
        saml_idp_sso_url: null,
        saml_idp_certs: [],
        saml_email_attribute: null,
        saml_name_attribute: null,
        saml_groups_attribute: null,
        saml_idp_initiated: false,
        saml_sp_entity_id: 'http://localhost:4000/api/auth/saml/metadata',
        saml_acs_url: 'http://localhost:4000/api/auth/saml/acs',
        scim_base_url: 'http://localhost:4000/api/scim/v2',
        guardrails_published_at: null,
        ai_enabled: true,
        github_host: 'github.com',
        gitlab_host: 'gitlab.com',
        bitbucket_dc_host: null,
        trial: false,
        ...overrides,
    };
}

export function makePreferences(overrides: Partial<IUserPreferences> = {}): IUserPreferences {
    return {
        notify_provider: 'telegram',
        notify_token_set: false,
        notify_chat_id: null,
        notify_webhook_set: false,
        notify_event_toggles: {},
        notify_last_test_ok: null,
        notify_endpoint_label: null,
        quiet_hours_from: null,
        quiet_hours_to: null,
        quiet_hours_enabled: false,
        timezone: null,
        terminal_idle_notify_seconds: 300,
        ...overrides,
    };
}
