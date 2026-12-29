// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IAsanaProject } from '@atlas/shared';
import { ApiError } from '../utils/errors.js';
import { testApiBase } from './git-providers/host-env.js';

// Asana REST client (ADR 0053). Written from Asana's documented API; no real
// workspace was available, so every shape is unverified until the ADR's checklist.

/** Test-only override via ATLAS_ASANA_API_URL (loopback, test runs only); the token never leaves for another host. */
function asanaApiBase(): string {
    return testApiBase('ATLAS_ASANA_API_URL', 'http://127.0.0.1:6088/api/1.0') ?? 'https://app.asana.com/api/1.0';
}

export interface AsTask {
    gid: string;
    name: string;
    notes: string | null;
    permalink_url: string;
    modified_at: string;
    completed: boolean;
    memberships: { section?: { gid: string; name?: string } | null }[];
    tags: { name: string }[];
    /** Personal sources match "assigned to me" on it. */
    assignee?: { gid: string } | null;
}

const AS_PAGE = 100;
const TASK_FIELDS = 'name,notes,permalink_url,modified_at,completed,memberships.section.gid,memberships.section.name,tags.name,assignee.gid';

interface Page<T> {
    data: T;
    next_page?: { offset?: string } | null;
}

/** One REST call; Asana wraps bodies in `{ data }`. Never follows a redirect. Every thrown message is token-free and ≤300 chars. */
async function asanaRequest<T>(token: string, method: string, path: string, data?: unknown): Promise<Page<T>> {
    const clean = (s: string): string => (token ? s.split(token).join('***') : s).slice(0, 300);
    let res: Response;
    try {
        res = await fetch(`${asanaApiBase()}${path}`, {
            method,
            redirect: 'manual',
            headers: {
                Authorization: `Bearer ${token}`,
                accept: 'application/json',
                ...(data === undefined ? {} : { 'content-type': 'application/json' }),
            },
            ...(data === undefined ? {} : { body: JSON.stringify({ data }) }),
            signal: AbortSignal.timeout(15_000),
        });
    } catch (err) {
        throw new ApiError('upstream_unavailable', clean(`Asana is unreachable: ${err instanceof Error ? err.message : String(err)}`), 502);
    }
    if (res.status >= 300 && res.status < 400) {
        await res.text().catch(() => ''); // release the socket
        throw new ApiError('upstream_unavailable', `Asana answered ${res.status}: redirect refused`, 502);
    }
    // ponytail: Retry-After is not honoured; the next 5-minute poll is later than Asana's usual wait.
    if (res.status === 429) throw new ApiError('rate_limited', 'Asana rate limit reached; the next sync retries', 502);
    if (res.status === 401) throw new ApiError('credentials_invalid', 'Asana refused the token', 400);
    if (res.status >= 500) throw new ApiError('upstream_unavailable', `Asana answered ${res.status}`, 502);
    const body = (await res.json().catch(() => null)) as (Page<T> & { errors?: { message?: unknown }[] }) | null;
    if (!res.ok) {
        const first = body?.errors?.[0]?.message;
        const message = clean(`Asana: ${typeof first === 'string' ? first : `answered ${res.status}`}`);
        // A deleted task answers 404; a 403 is one object the token cannot see, not a bad token.
        if (res.status === 404) throw new ApiError('not_found', message, 404);
        throw new ApiError('validation_error', message, 400);
    }
    if (!body || body.data === undefined) throw new ApiError('validation_error', `Asana answered ${res.status} without data`, 400);
    return body;
}

/** Every page of a list endpoint (`limit` + `offset`). */
async function listAll<T>(token: string, path: string, query: Record<string, string>): Promise<T[]> {
    const out: T[] = [];
    let offset: string | null = null;
    for (;;) {
        const qs = new URLSearchParams({ ...query, limit: String(AS_PAGE), ...(offset ? { offset } : {}) });
        const page: Page<T[]> = await asanaRequest<T[]>(token, 'GET', `${path}?${qs.toString()}`);
        out.push(...page.data);
        offset = page.next_page?.offset ?? null;
        if (!offset) return out;
    }
}

export async function me(token: string): Promise<{ key_owner_name: string; workspaces: IAsanaProject[] }> {
    const { data } = await asanaRequest<{ name: string; workspaces: IAsanaProject[] }>(token, 'GET', '/users/me?opt_fields=name,workspaces.name');
    return { key_owner_name: data.name, workspaces: data.workspaces.map((w) => ({ gid: w.gid, name: w.name })) };
}

export async function listProjects(token: string, workspaceGid: string): Promise<IAsanaProject[]> {
    const rows = await listAll<IAsanaProject>(token, `/workspaces/${encodeURIComponent(workspaceGid)}/projects`, { archived: 'false', opt_fields: 'name' });
    return rows.map((p) => ({ gid: p.gid, name: p.name }));
}

export async function listSections(token: string, projectGid: string): Promise<IAsanaProject[]> {
    const rows = await listAll<IAsanaProject>(token, `/projects/${encodeURIComponent(projectGid)}/sections`, { opt_fields: 'name' });
    return rows.map((s) => ({ gid: s.gid, name: s.name }));
}

/**
 * The project's tasks. With no `since`, incomplete tasks only (`completed_since=now`); with one, tasks modified since it,
 * incomplete or completed since it, so a task finished in Asana is seen once.
 */
export async function listTasks(token: string, q: { projectGid: string; since: string | null }): Promise<AsTask[]> {
    return listAll<AsTask>(token, `/projects/${encodeURIComponent(q.projectGid)}/tasks`, {
        completed_since: q.since ?? 'now',
        ...(q.since ? { modified_since: q.since } : {}),
        opt_fields: TASK_FIELDS,
    });
}

/** A comment ("story") on the task; returns its gid. */
export async function postStory(token: string, taskGid: string, text: string): Promise<string> {
    const { data } = await asanaRequest<{ gid: string }>(token, 'POST', `/tasks/${encodeURIComponent(taskGid)}/stories`, { text });
    return data.gid;
}

export async function completeTask(token: string, taskGid: string): Promise<void> {
    await asanaRequest(token, 'PUT', `/tasks/${encodeURIComponent(taskGid)}`, { completed: true });
}
