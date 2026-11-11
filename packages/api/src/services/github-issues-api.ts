import { ApiError } from '../utils/errors.js';
import { GITHUB_HEADERS } from './external-links.js';
import { githubApiBase } from './github-host.js';

export interface GhIssue {
    number: number;
    title: string;
    body: string | null;
    html_url: string;
    state: 'open' | 'closed';
    user: { login: string } | null;
    author_association: string;
    labels: { name: string }[];
    comments: number;
    updated_at: string;
    pull_request?: unknown;
}
export interface GhComment {
    id: number;
    user: { login: string } | null;
    author_association: string;
    body: string | null;
    created_at: string;
}

export const GH_MAX_PAGES = 5; // ponytail: 500 issues per source per sync; narrow the labels if a backlog is bigger

// The rel="next" URL as a path on the API base. A Link pointing anywhere else is
// refused: the token must only ever be sent to githubApiBase().
function nextPath(link: string | null): string | null {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(link ?? '');
    if (!m) return null;
    const base = githubApiBase();
    const url = m[1] as string;
    if (!url.startsWith(`${base}/`)) {
        throw new ApiError('upstream_unavailable', 'GitHub returned a pagination link outside its API; sync stopped', 502);
    }
    return url.slice(base.length);
}

export async function ghRequest<T>(
    token: string,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
): Promise<{ data: T; next: string | null }> {
    const where = path.split('?')[0];
    let res: Response;
    try {
        res = await fetch(`${githubApiBase()}${path}`, {
            method,
            headers: {
                ...GITHUB_HEADERS(token),
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            signal: AbortSignal.timeout(15_000),
        });
    } catch (err) {
        const msg = (err instanceof Error ? err.message : String(err)).split(token).join('***');
        throw new ApiError('upstream_unavailable', `GitHub is unreachable: ${msg}`, 502);
    }
    if (!res.ok) {
        const h = res.headers;
        if (
            res.status === 429 ||
            (res.status === 403 && h.get('x-ratelimit-remaining') === '0') ||
            h.get('retry-after') !== null
        ) {
            throw new ApiError('rate_limited', 'GitHub rate limit reached; the next sync retries', 502);
        }
        if (res.status === 401 || res.status === 403) {
            throw new ApiError('credentials_invalid', `GitHub refused the credential (${res.status}) on ${where}`, 400);
        }
        if (res.status === 404) {
            throw new ApiError('not_found', `GitHub: ${where} not found (or the credential cannot see it)`, 404);
        }
        if (res.status >= 500) throw new ApiError('upstream_unavailable', `GitHub ${res.status} on ${where}`, 502);
        const msg = ((await res.json().catch(() => null)) as { message?: unknown } | null)?.message;
        throw new ApiError(
            'validation_error',
            `GitHub ${res.status} on ${where}: ${typeof msg === 'string' ? msg.slice(0, 300).split(token).join('***') : 'request refused'}`,
            400,
        );
    }
    const data = res.status === 204 ? (undefined as T) : ((await res.json()) as T);
    return { data, next: nextPath(res.headers.get('link')) };
}

export async function listIssues(
    token: string,
    repo: string,
    q: { labels: string[]; since: string | null },
): Promise<{ issues: GhIssue[]; capped: boolean }> {
    const labels = q.labels.map(encodeURIComponent).join(',');
    const state = q.since === null ? 'state=open' : `state=all&since=${encodeURIComponent(q.since)}`;
    let path: string | null = `/repos/${repo}/issues?labels=${labels}&per_page=100&sort=updated&direction=desc&${state}`;
    const issues: GhIssue[] = [];
    for (let page = 0; page < GH_MAX_PAGES && path; page++) {
        const r: { data: GhIssue[]; next: string | null } = await ghRequest<GhIssue[]>(token, 'GET', path);
        issues.push(...r.data);
        path = r.next;
    }
    return { issues, capped: path !== null };
}

export async function listComments(token: string, repo: string, number: number): Promise<GhComment[]> {
    return (await ghRequest<GhComment[]>(token, 'GET', `/repos/${repo}/issues/${number}/comments?per_page=100`)).data;
}

export async function postComment(token: string, repo: string, number: number, body: string): Promise<number> {
    const { data } = await ghRequest<{ id?: unknown }>(token, 'POST', `/repos/${repo}/issues/${number}/comments`, { body });
    // A transferred issue answers 301 and fetch re-sends the POST as a GET: nothing was posted.
    if (typeof data?.id !== 'number') throw new ApiError('upstream_unavailable', `GitHub did not create the comment on #${number}`, 502);
    return data.id;
}

export async function closeIssue(token: string, repo: string, number: number): Promise<void> {
    await ghRequest(token, 'PATCH', `/repos/${repo}/issues/${number}`, { state: 'closed', state_reason: 'completed' });
}
