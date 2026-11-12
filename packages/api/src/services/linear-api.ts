import type { ILinearTeam } from '@atlas/shared';
import { ApiError } from '../utils/errors.js';
import { testApiBase } from './git-providers/host-env.js';

// Linear GraphQL client (ADR 0046). Written from Linear's documented schema; no
// real workspace was available, so every shape is unverified until pilot P10.

/** Test-only override via ATLAS_LINEAR_API_URL (loopback, test runs only); the key never leaves for another host. */
function linearApiUrl(): string {
    return testApiBase('ATLAS_LINEAR_API_URL', 'http://127.0.0.1:6090/graphql') ?? 'https://api.linear.app/graphql';
}

interface LnUser {
    id: string;
    name: string;
    guest: boolean;
}
export interface LnIssue {
    id: string;
    identifier: string;
    title: string;
    description: string | null;
    url: string;
    updatedAt: string;
    state: { type: string };
    creator: LnUser | null;
    labels: { nodes: { name: string }[] };
    team: { id: string };
}
export interface LnComment {
    id: string;
    body: string;
    createdAt: string;
    user: LnUser | null;
}

const LN_PAGE = 50;
const LN_MAX_PAGES = 5; // ponytail: 250 issues per source per pass; narrow the labels if a backlog is bigger

interface GqlError {
    message?: unknown;
    extensions?: { code?: unknown };
}

/** One GraphQL call. Never follows a redirect (fetch would resend the body to whatever Location names). Every thrown message is key-free and ≤300 chars. */
async function linearRequest<T>(
    key: string,
    operationName: string,
    query: string,
    variables: Record<string, unknown>,
): Promise<T> {
    const clean = (s: string): string => (key ? s.split(key).join('***') : s).slice(0, 300);
    let res: Response;
    try {
        res = await fetch(linearApiUrl(), {
            method: 'POST',
            redirect: 'manual',
            headers: {
                // ponytail: a personal key goes bare, an OAuth token needs `Bearer`; confirm L1 in pilot P10.
                Authorization: key,
                'content-type': 'application/json',
            },
            body: JSON.stringify({ operationName, query, variables }),
            signal: AbortSignal.timeout(15_000),
        });
    } catch (err) {
        throw new ApiError('upstream_unavailable', clean(`Linear is unreachable: ${err instanceof Error ? err.message : String(err)}`), 502);
    }
    if (res.status >= 300 && res.status < 400) {
        await res.text().catch(() => ''); // release the socket
        throw new ApiError('upstream_unavailable', `Linear answered ${res.status}: redirect refused`, 502);
    }
    if (res.status === 429) throw new ApiError('rate_limited', 'Linear rate limit reached; the next sync retries', 502);
    if (res.status === 401 || res.status === 403) throw new ApiError('credentials_invalid', 'Linear refused the API key', 400);
    if (res.status >= 500) throw new ApiError('upstream_unavailable', `Linear answered ${res.status}`, 502);
    // Linear reports GraphQL failures (rate limits included) with a 4xx and an errors[] body, so read it before judging the status.
    const body = (await res.json().catch(() => null)) as { data?: T; errors?: GqlError[] } | null;
    const first = body?.errors?.[0];
    if (first) {
        const code = first.extensions?.code;
        if (code === 'RATELIMITED') throw new ApiError('rate_limited', 'Linear rate limit reached; the next sync retries', 502);
        if (code === 'AUTHENTICATION_ERROR' || code === 'FORBIDDEN') throw new ApiError('credentials_invalid', 'Linear refused the API key', 400);
        const message = clean(`Linear: ${typeof first.message === 'string' ? first.message : 'request refused'}`);
        // ponytail: a deleted issue is assumed to answer "Entity not found" (or code NOT_FOUND); confirm in pilot P10.
        if (code === 'NOT_FOUND' || /not found/i.test(message)) throw new ApiError('not_found', message, 404);
        throw new ApiError('validation_error', message, 400);
    }
    if (!res.ok || !body?.data) throw new ApiError('validation_error', `Linear answered ${res.status} without data`, 400);
    return body.data;
}

export async function viewer(key: string): Promise<{ key_owner_name: string; workspace_name: string }> {
    const d = await linearRequest<{ viewer: { name: string; organization: { name: string } } }>(
        key,
        'AtlasViewer',
        'query AtlasViewer { viewer { name organization { name } } }',
        {},
    );
    return { key_owner_name: d.viewer.name, workspace_name: d.viewer.organization.name };
}

const TEAMS_MAX_PAGES = 10; // ponytail: 1,000 teams; raise it if a workspace has more

export async function listTeams(key: string): Promise<ILinearTeam[]> {
    const teams: ILinearTeam[] = [];
    let after: string | null = null;
    for (let page = 0; page < TEAMS_MAX_PAGES; page++) {
        const d: { teams: { nodes: ILinearTeam[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await linearRequest(
            key,
            'AtlasTeams',
            'query AtlasTeams($after: String) { teams(first: 100, after: $after) { nodes { id key name } pageInfo { hasNextPage endCursor } } }',
            { after },
        );
        teams.push(...d.teams.nodes);
        if (!d.teams.pageInfo.hasNextPage || !d.teams.pageInfo.endCursor) break;
        after = d.teams.pageInfo.endCursor;
    }
    return teams;
}

// ponytail: orderBy updatedAt is assumed newest first; the direction is unverified (pilot P10). A capped pass keeps the watermark either way.
const ISSUES_QUERY = `query AtlasIssues($filter: IssueFilter, $first: Int!, $after: String) {
  issues(filter: $filter, first: $first, after: $after, orderBy: updatedAt) {
    nodes {
      id identifier title description url updatedAt
      state { type }
      creator { id name guest }
      labels { nodes { name } }
      team { id }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

export async function listIssues(
    key: string,
    q: { teamId: string; labels: string[]; since: string | null },
): Promise<{ issues: LnIssue[]; capped: boolean }> {
    const filter = {
        team: { id: { eq: q.teamId } },
        and: q.labels.map((l) => ({ labels: { some: { name: { eqIgnoreCase: l } } } })),
        ...(q.since ? { updatedAt: { gt: q.since } } : { state: { type: { nin: ['triage', 'completed', 'canceled'] } } }),
    };
    const issues: LnIssue[] = [];
    let after: string | null = null;
    for (let page = 0; page < LN_MAX_PAGES; page++) {
        const d: { issues: { nodes: LnIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await linearRequest(
            key,
            'AtlasIssues',
            ISSUES_QUERY,
            { filter, first: LN_PAGE, after },
        );
        issues.push(...d.issues.nodes);
        if (!d.issues.pageInfo.hasNextPage || !d.issues.pageInfo.endCursor) return { issues, capped: false };
        after = d.issues.pageInfo.endCursor;
    }
    return { issues, capped: true };
}

/** The issue's first 100 comments. */
export async function listComments(key: string, issueId: string): Promise<LnComment[]> {
    const d = await linearRequest<{ issue: { comments: { nodes: LnComment[] } } }>(
        key,
        'AtlasComments',
        `query AtlasComments($id: String!) { issue(id: $id) { comments(first: 100) { nodes { id body createdAt user { id name guest } } } } }`,
        { id: issueId },
    );
    return d.issue.comments.nodes;
}

/** Returns the new comment's id. */
export async function postComment(key: string, issueId: string, body: string): Promise<string> {
    const d = await linearRequest<{ commentCreate: { success: boolean; comment: { id: string } | null } }>(
        key,
        'AtlasCommentCreate',
        'mutation AtlasCommentCreate($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }',
        { input: { issueId, body } },
    );
    if (!d.commentCreate.success || !d.commentCreate.comment) throw new ApiError('validation_error', 'Linear: the comment was not created', 400);
    return d.commentCreate.comment.id;
}

/** The team's 'completed' state with the lowest position; null when it has none. */
export async function firstCompletedState(key: string, teamId: string): Promise<string | null> {
    const d = await linearRequest<{ team: { states: { nodes: { id: string; type: string; position: number }[] } } }>(
        key,
        'AtlasCompletedStates',
        'query AtlasCompletedStates($id: String!) { team(id: $id) { states { nodes { id type position } } } }',
        { id: teamId },
    );
    const done = d.team.states.nodes.filter((s) => s.type === 'completed').sort((a, b) => a.position - b.position);
    return done[0]?.id ?? null;
}

export async function moveIssue(key: string, issueId: string, stateId: string): Promise<void> {
    const d = await linearRequest<{ issueUpdate: { success: boolean } }>(
        key,
        'AtlasIssueUpdate',
        'mutation AtlasIssueUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }',
        { id: issueId, input: { stateId } },
    );
    if (!d.issueUpdate.success) throw new ApiError('validation_error', 'Linear: the issue was not moved', 400);
}
