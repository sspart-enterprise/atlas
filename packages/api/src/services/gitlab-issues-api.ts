import { ApiError } from '../utils/errors.js';
import { glSend } from './git-providers/gitlab.js';

// GitLab Issues over REST v4. Every call goes through glSend, so the token is
// only ever sent as PRIVATE-TOKEN to gitlabApiBase() and a redirect is refused.

export interface GlIssue {
    iid: number;
    title: string;
    description: string | null;
    web_url: string;
    state: 'opened' | 'closed';
    author: { id: number; username: string } | null;
    labels: string[];
    user_notes_count: number;
    updated_at: string;
}
export interface GlNote {
    id: number;
    body: string;
    system: boolean;
    author: { id: number; username: string } | null;
    created_at: string;
}

export const GL_MAX_PAGES = 5; // ponytail: 500 issues per source per sync, as GitHub

const issuesOf = (project: string) => `/projects/${encodeURIComponent(project)}/issues`;

/** The statuses mapped as github-issues-api's ghRequest maps GitHub's. */
async function glRequest<T>(token: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<{ data: T; nextPage: string | null }> {
    const where = path.split('?')[0];
    const scrub = (s: string) => s.split(token).join('***');
    let res: Response;
    try {
        res = await glSend(method, path, token, body);
    } catch (err) {
        throw new ApiError('upstream_unavailable', `GitLab is unreachable: ${scrub(err instanceof Error ? err.message : String(err))}`, 502);
    }
    if (!res.ok) {
        const msg = ((await res.json().catch(() => null)) as { message?: unknown } | null)?.message;
        if (res.status === 429 || res.headers.get('retry-after') !== null) {
            throw new ApiError('rate_limited', 'GitLab rate limit reached; the next sync retries', 502);
        }
        if (res.status === 401 || res.status === 403) {
            throw new ApiError('credentials_invalid', `GitLab refused the credential (${res.status}) on ${where}`, 400);
        }
        if (res.status === 404) throw new ApiError('not_found', `GitLab: ${where} not found (or the credential cannot see it)`, 404);
        if (res.status >= 500) throw new ApiError('upstream_unavailable', `GitLab ${res.status} on ${where}`, 502);
        throw new ApiError(
            'validation_error',
            `GitLab ${res.status} on ${where}: ${typeof msg === 'string' ? scrub(msg.slice(0, 300)) : 'request refused'}`,
            400,
        );
    }
    const data = (await res.json()) as T;
    // A page number only: the next request is built on our own path, never on a URL GitLab returned.
    const next = res.headers.get('x-next-page') ?? '';
    return { data, nextPage: /^\d+$/.test(next) ? next : null };
}

export async function listIssues(
    token: string,
    project: string,
    q: { labels: string[]; since: string | null },
): Promise<{ issues: GlIssue[]; capped: boolean }> {
    const labels = q.labels.map(encodeURIComponent).join(',');
    const window = q.since === null ? 'state=opened' : `updated_after=${encodeURIComponent(q.since)}`;
    const path = `${issuesOf(project)}?labels=${labels}&order_by=updated_at&sort=desc&per_page=100&${window}`;
    const issues: GlIssue[] = [];
    let page: string | null = '1';
    for (let n = 0; n < GL_MAX_PAGES && page; n++) {
        const r: { data: GlIssue[]; nextPage: string | null } = await glRequest<GlIssue[]>(token, 'GET', page === '1' ? path : `${path}&page=${page}`);
        issues.push(...r.data);
        page = r.nextPage;
    }
    return { issues, capped: page !== null };
}

export async function listNotes(token: string, project: string, iid: number): Promise<GlNote[]> {
    return (await glRequest<GlNote[]>(token, 'GET', `${issuesOf(project)}/${iid}/notes?sort=asc&order_by=created_at&per_page=100`)).data;
}

/** The user's effective role on the project (inherited from groups included); 0 when not a member. */
export async function accessLevel(token: string, project: string, userId: number): Promise<number> {
    try {
        const { data } = await glRequest<{ access_level?: unknown }>(token, 'GET', `/projects/${encodeURIComponent(project)}/members/all/${userId}`);
        return typeof data.access_level === 'number' ? data.access_level : 0;
    } catch (err) {
        if (err instanceof ApiError && err.kind === 'not_found') return 0;
        throw err;
    }
}

export async function postNote(token: string, project: string, iid: number, body: string): Promise<number> {
    const { data } = await glRequest<{ id?: unknown }>(token, 'POST', `${issuesOf(project)}/${iid}/notes`, { body });
    if (typeof data?.id !== 'number') throw new ApiError('upstream_unavailable', `GitLab did not create the note on #${iid}`, 502);
    return data.id;
}

export async function closeIssue(token: string, project: string, iid: number): Promise<void> {
    await glRequest(token, 'PUT', `${issuesOf(project)}/${iid}`, { state_event: 'close' });
}

/** The create-time probe: can this token read the project's issues? */
export async function probeIssues(token: string, project: string): Promise<void> {
    await glRequest(token, 'GET', `${issuesOf(project)}?per_page=1`);
}
