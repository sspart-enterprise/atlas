// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { expect, type APIRequestContext } from '@playwright/test';

// Direct calls to the e2e API (global-setup.ts) for seeding what a spec needs.

export const API = 'http://127.0.0.1:6001';
/** The e2e web origin (global-setup.ts E2E_ORIGIN; the API's ATLAS_PUBLIC_URL). */
export const E2E_ORIGIN_URL = 'http://127.0.0.1:6010';
/** The e2e API's ATLAS_LINEAR_API_URL (global-setup.ts) is http://127.0.0.1:6090/graphql. */
export const FAKE_LINEAR_API_PORT = 6090;
/** The e2e API's ATLAS_AZDO_API_URL (global-setup.ts) is http://127.0.0.1:6087. */
export const FAKE_AZDO_API_PORT = 6087;
// Mirrors global-setup.ts: the port the e2e API's Telegram calls go to.
export const FAKE_TELEGRAM_PORT = 6091;
/** The e2e API's ATLAS_GITHUB_API_BASE (global-setup.ts) points here. */
export const FAKE_GITHUB_API_PORT = 6092;
/** The e2e API's ATLAS_GITLAB_API_BASE (global-setup.ts) points here. */
export const FAKE_GITLAB_API_PORT = 6093;
/** The e2e API's ATLAS_BITBUCKET_API_BASE (Cloud) and ATLAS_BITBUCKET_DC_API_BASE point here. */
export const FAKE_BITBUCKET_API_PORT = 6095;
export const FAKE_BITBUCKET_DC_API_PORT = 6096;
/** e2e/helpers/fake-saml-idp.ts listens here (Wave 7, F2). */
export const FAKE_SAML_IDP_PORT = 6097;
/** log-streaming.spec.ts receivers (packages/api/tests/_log-receivers.ts): signed HTTPS webhook, syslog over TLS. */
export const FAKE_LOG_WEBHOOK_PORT = 6098;
/** chat.spec.ts: a fake OpenAI-compatible model the assistant reaches as Ollama (global-setup sets ATLAS_OLLAMA_BASE_URL). */
export const FAKE_LLM_PORT = 6089;
/** The e2e API's ATLAS_ASANA_API_URL (global-setup.ts) is http://127.0.0.1:6088/api/1.0. */
export const FAKE_ASANA_API_PORT = 6088;
export const FAKE_LOG_SYSLOG_PORT = 6099;
/** workflow-steps.spec.ts: the local server its HTTP workflow steps call (ADR 0059). */
export const FAKE_WORKFLOW_HTTP_PORT = 6086;
/** The e2e API's ATLAS_BITBUCKET_DC_HOST. */
export const BITBUCKET_DC_HOST = 'bitbucket.e2e.test';
// The e2e seed's only project (fixtures/run-seed.ts).
const PROJECT_ID = 'e2e-terminal-project';
export const PROJECT_NAME = 'E2E Terminal';

export async function apiPost<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
    const res = await request.post(`${API}${path}`, { data });
    expect(res.status(), `POST ${path}: ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as T;
}

export async function apiGet<T>(request: APIRequestContext, path: string): Promise<T> {
    const res = await request.get(`${API}${path}`);
    expect(res.status(), `GET ${path}: ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as T;
}

/** Start → each step → End, joined by pass edges, top to bottom. */
export function chainGraph(...steps: Array<Record<string, unknown>>) {
    const nodes = [{ id: 'start', type: 'start' }, ...steps.map((s, i) => ({ id: `step-${i}`, ...s })), { id: 'end', type: 'end' }].map(
        (n, i) => ({ ...n, position: { x: 0, y: i * 130 } }),
    );
    const edges = nodes.slice(1).map((n, i) => ({ id: `e-${i}`, source: nodes[i]?.id, target: n.id, kind: 'pass' }));
    return { nodes, edges };
}

/** A manual Task workflow in the seeded project; AI is off in e2e, so agent steps are simulated passes. */
export function createWorkflow(
    request: APIRequestContext,
    name: string,
    graph: ReturnType<typeof chainGraph>,
    input_kind: 'item' | 'sub_task' = 'item',
) {
    return apiPost<{ id: string; name: string }>(request, '/api/workflows', {
        name,
        project_id: PROJECT_ID,
        status: 'active',
        input_kind,
        trigger: 'manual',
        use_worktree: true,
        push_code: false,
        raises_pr: false,
        graph,
    });
}

export function createTask(request: APIRequestContext, title: string) {
    return apiPost<{ id: string; status: string }>(request, '/api/tasks', { project_id: PROJECT_ID, title });
}

// Atlas Enterprise P0: name/accent live on the signed-in user, the
// notification channel, toggles and quiet hours on their preferences.
export type Me = { id: string; display_name: string; accent_color: string; org_role: string };
export type Prefs = {
    notify_provider: 'telegram' | 'teams' | 'slack' | 'email';
    notify_token_set: boolean;
    notify_chat_id: string | null;
    notify_webhook_set: boolean;
    notify_event_toggles: Record<string, boolean>;
    notify_last_test_ok: number | null;
    quiet_hours_from: string | null;
    quiet_hours_to: string | null;
    quiet_hours_enabled: boolean;
    timezone: string | null;
    terminal_idle_notify_seconds: number;
};
export const getMe = (request: APIRequestContext) => apiGet<Me>(request, '/api/auth/me');
export const getPrefs = (request: APIRequestContext) => apiGet<Prefs>(request, '/api/me/preferences');

export async function setPrefs(request: APIRequestContext, data: Record<string, unknown>): Promise<Prefs> {
    const res = await request.patch(`${API}/api/me/preferences`, { data });
    expect(res.status(), `PATCH /api/me/preferences: ${await res.text()}`).toBe(200);
    return (await res.json()) as Prefs;
}
