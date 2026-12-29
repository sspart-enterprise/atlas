// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IExternalCiCheck } from '@atlas/shared';
import { CI_MAX_PAGES, type CiResult } from '../ci-routing.js';
import { credentialsService } from '../credentials.js';
import type { OpenPullRequestResult } from '../worktree-orchestrator.js';
import type { GitProvider, PullRequests } from './index.js';
import { CredentialMismatchError } from './provider-id.js';

// What Bitbucket Cloud and Data Center share: the REST client, the build-status
// fold and the open flow. Each edition supplies its own paths and bodies.

export interface BbStatus {
    state?: unknown;
    key?: unknown;
    name?: unknown;
    description?: unknown;
}

const FAILED = new Set(['FAILED', 'STOPPED', 'CANCELLED']);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);

/** Decision 7. Pure; both editions fold here. UNKNOWN and any other state are not counted. */
export function bitbucketCi(statuses: BbStatus[]): CiResult | null {
    const failing: IExternalCiCheck[] = statuses
        .filter((s) => typeof s.state === 'string' && FAILED.has(s.state))
        .map((s) => ({ name: str(s.name) ?? str(s.key) ?? 'build', detail: str(s.description) }));
    if (failing.length > 0) return { state: 'failure', failing };
    if (statuses.some((s) => s.state === 'INPROGRESS')) return { state: 'pending', failing: [] };
    if (statuses.some((s) => s.state === 'SUCCESSFUL')) return { state: 'success', failing: [] };
    return null;
}

export type BbResult<T> = { ok: true; status: number; body: T } | { ok: false; status: number; message: string };

/** Cloud's error text (`{ error: { message } }`), Data Center's (`{ errors: [{ message }] }`), else the raw body. */
function errorText(json: unknown, text: string): string {
    const j = json as { error?: { message?: unknown }; errors?: { message?: unknown }[] } | null;
    const m = j?.error?.message ?? (Array.isArray(j?.errors) ? j.errors[0]?.message : undefined);
    return typeof m === 'string' ? m : text;
}

/** fetch(base + path) with `Authorization: Bearer`, JSON headers, a 10 s timeout. Never throws; a network error is status 0.
 *  `message` is the API's error text (≤500 chars) with the token scrubbed. A 2xx body that is not JSON reads as `{}`. */
export async function bbRequest<T>(base: string, method: 'GET' | 'POST' | 'PUT', path: string, token: string, body?: unknown): Promise<BbResult<T>> {
    const scrub = (s: string) => s.split(token).join('***').slice(0, 500);
    let r: Response;
    let text: string;
    try {
        r = await fetch(`${base}${path}`, {
            method,
            // Never followed: fetch strips only Authorization on a cross-origin
            // redirect, so following one would hand a POST body (and, same-origin,
            // the token) to whatever Location names.
            redirect: 'manual',
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'User-Agent': 'atlas/git-providers',
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(10_000),
        });
        // Read in full either way so undici releases the socket.
        text = await r.text();
    } catch (err) {
        return { ok: false, status: 0, message: scrub((err as Error).message) };
    }
    if (r.status >= 300 && r.status < 400) {
        return {
            ok: false,
            status: r.status,
            message: `the Bitbucket API at ${new URL(base).host} answered ${r.status}: redirect refused. A moved or renamed repository redirects there: point the repo URL at its new path`,
        };
    }
    let json: unknown = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = null;
    }
    // Callers read every field as `unknown`-typed optional, so `{}` is a safe empty body.
    if (r.ok) return { ok: true, status: r.status, body: (json ?? {}) as T };
    return { ok: false, status: r.status, message: scrub(errorText(json, text)) };
}

/** One page of a list: Cloud names the next page's URL, Data Center its start. */
export interface BbPage {
    values?: unknown;
    next?: unknown;
    isLastPage?: unknown;
    nextPageStart?: unknown;
}

/** Every page's `values` of one GET, `next(body)` naming the next page's path (null at the last, false to refuse it).
 *  Null when any page fails or is refused: half the statuses could hide the one red build. */
export async function bbAllValues(
    base: string,
    path: string,
    token: string,
    next: (body: BbPage) => string | null | false,
): Promise<BbStatus[] | null> {
    const all: BbStatus[] = [];
    let at: string | null | false = path;
    for (let page = 0; at; page++) {
        if (page === CI_MAX_PAGES) return null;
        const r: BbResult<BbPage> = await bbRequest<BbPage>(base, 'GET', at, token);
        if (!r.ok || !Array.isArray(r.body.values)) return null;
        all.push(...(r.body.values as BbStatus[]));
        at = next(r.body);
    }
    return at === false ? null : all;
}

type OpenPrInput = Parameters<PullRequests['open']>[0];

const failed = (error: string): OpenPullRequestResult => ({ opened: false, url: null, alreadyExists: false, error });

/** The shared open flow of Decision 5: find → update → (refused) comment, else create. */
export async function bbOpen(
    input: OpenPrInput,
    provider: GitProvider,
    calls: {
        findOpen(token: string): Promise<{ url: string; update(token: string): Promise<boolean>; comment(token: string): Promise<void> } | null>;
        create(token: string): Promise<BbResult<{ url: string }>>;
    },
): Promise<OpenPullRequestResult> {
    const { gitUrl, credentialId } = input;
    // The same texts as openPullRequest and GitLab's, so a missing credential reads the same on every host.
    if (!credentialId) return failed('project credential_id is not configured — set it in Project Settings and re-run');
    let token: string | null;
    try {
        // With the URL: a credential of another provider is refused before its token is decrypted.
        token = await credentialsService.getToken(credentialId, gitUrl);
    } catch (err) {
        if (err instanceof CredentialMismatchError) return failed(err.message);
        token = null;
    }
    if (!token) return failed(`project credential ${credentialId} not found or token unreadable — re-attach it in Project Settings`);
    const open = await calls.findOpen(token);
    if (open) {
        // The description carries the run receipt: when the update is refused, it still reaches the PR as a comment.
        if (!(await open.update(token))) await open.comment(token);
        return { opened: false, url: open.url, alreadyExists: true };
    }
    const r = await calls.create(token);
    if (r.ok) return { opened: true, url: r.body.url, alreadyExists: false };
    return failed(`${provider.label} refused the pull request (${r.status}): ${r.message}`);
}
