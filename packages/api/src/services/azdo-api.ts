import type { IAzdoProject } from '@atlas/shared';
import { ApiError } from '../utils/errors.js';
import { testApiBase } from './git-providers/host-env.js';

// Azure DevOps Boards REST client (ADR 0054). Written from Microsoft's
// documented REST API 7.1; no real organization was available, so every shape
// is unverified until the ADR's "Verify against real Azure DevOps" checklist.

/** The org URL and a token: the org's personal access token, or (`bearer`) a member's OAuth access token. */
export interface AzdoCreds {
    orgUrl: string;
    token: string;
    bearer?: boolean;
}

/** A work item, with its HTML description already turned into plain text. */
export interface AzWorkItem {
    id: number;
    title: string;
    description: string | null;
    state: string;
    type: string;
    team_project: string;
    changed_at: string;
    created_by: string | null;
}

const API_VERSION = '7.1';
const BATCH = 200;
const FIELDS = ['System.Title', 'System.Description', 'System.State', 'System.ChangedDate', 'System.WorkItemType', 'System.TeamProject', 'System.CreatedBy'];

/** Test-only override via ATLAS_AZDO_API_URL (loopback, test runs only); the token never leaves for another host. */
function base(c: AzdoCreds): string {
    return testApiBase('ATLAS_AZDO_API_URL', 'http://127.0.0.1:6087') ?? c.orgUrl;
}

export const workItemUrl = (orgUrl: string, teamProject: string, id: number) => `${orgUrl}/${encodeURIComponent(teamProject)}/_workitems/edit/${id}`;

const seg = (s: string) => encodeURIComponent(s);
const wiqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * One REST call. Never follows a redirect: Azure DevOps answers a bad PAT with a 302 or a 203 sign-in page, so both
 * (and any 2xx that is not JSON) are credentials_invalid. Every thrown message is token-free and ≤300 chars.
 */
async function azdoRequest<T>(
    c: AzdoCreds,
    method: string,
    path: string,
    opts: { body?: unknown; contentType?: string; apiVersion?: string } = {},
): Promise<T> {
    const basic = Buffer.from(`:${c.token}`).toString('base64');
    const clean = (s: string): string => [c.token, basic].reduce((t, secret) => (secret ? t.split(secret).join('***') : t), s).slice(0, 300);
    const url = `${base(c)}/${path}${path.includes('?') ? '&' : '?'}api-version=${opts.apiVersion ?? API_VERSION}`;
    let res: Response;
    try {
        res = await fetch(url, {
            method,
            redirect: 'manual',
            headers: {
                Authorization: c.bearer ? `Bearer ${c.token}` : `Basic ${basic}`,
                accept: 'application/json',
                // Asks for a 401 instead of the sign-in redirect.
                'X-TFS-FedAuthRedirect': 'Suppress',
                ...(opts.body !== undefined ? { 'content-type': opts.contentType ?? 'application/json' } : {}),
            },
            ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
            signal: AbortSignal.timeout(15_000),
        });
    } catch (err) {
        throw new ApiError('upstream_unavailable', clean(`Azure DevOps is unreachable: ${err instanceof Error ? err.message : String(err)}`), 502);
    }
    const refused = () => new ApiError('credentials_invalid', 'Azure DevOps refused the access token', 400);
    if (res.status === 203 || (res.status >= 300 && res.status < 400) || res.status === 401 || res.status === 403) {
        await res.text().catch(() => ''); // release the socket
        throw refused();
    }
    if (res.status === 429) {
        await res.text().catch(() => '');
        const after = Number(res.headers.get('retry-after'));
        // The wait goes in details, not the message: the message must repeat exactly for "notify once per streak".
        throw new ApiError('rate_limited', 'Azure DevOps rate limit reached; the next sync retries', 502, Number.isFinite(after) && after > 0 ? { retry_after_seconds: after } : undefined);
    }
    if (res.status >= 500) {
        await res.text().catch(() => '');
        throw new ApiError('upstream_unavailable', `Azure DevOps answered ${res.status}`, 502);
    }
    const text = await res.text().catch(() => '');
    let body: unknown = null;
    try {
        body = text ? JSON.parse(text) : null;
    } catch {
        body = undefined;
    }
    if (res.ok) {
        if (body === undefined || body === null) throw refused();
        return body as T;
    }
    const msg = (body as { message?: unknown } | null | undefined)?.message;
    const message = clean(`Azure DevOps: ${typeof msg === 'string' ? msg : `answered ${res.status}`}`);
    if (res.status === 404) throw new ApiError('not_found', message, 404);
    throw new ApiError('validation_error', message, 400);
}

/** The token's owner (the connect probe). */
export async function connectionData(c: AzdoCreds): Promise<{ key_owner_name: string | null }> {
    // ponytail: connectionData wants a preview api-version; confirm on a real org.
    const d = await azdoRequest<{ authenticatedUser?: { providerDisplayName?: string } }>(c, 'GET', '_apis/connectionData', { apiVersion: '7.1-preview' });
    return { key_owner_name: d.authenticatedUser?.providerDisplayName ?? null };
}

// ponytail: the first 500 projects; follow x-ms-continuationtoken if an org has more.
export async function listProjects(c: AzdoCreds): Promise<IAzdoProject[]> {
    const d = await azdoRequest<{ value: { id: string; name: string }[] }>(c, 'GET', '_apis/projects?$top=500');
    return d.value.map((p) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
}

interface AreaNode {
    name: string;
    children?: AreaNode[];
}

/** Every area path to depth 5, as System.AreaPath spells it (`Project\Team\Sub`). */
export async function listAreas(c: AzdoCreds, project: string): Promise<string[]> {
    const root = await azdoRequest<AreaNode>(c, 'GET', `${seg(project)}/_apis/wit/classificationnodes/areas?$depth=5`);
    const out: string[] = [];
    const walk = (n: AreaNode, path: string) => {
        out.push(path);
        for (const k of n.children ?? []) walk(k, `${path}\\${k.name}`);
    };
    walk(root, root.name);
    return out;
}

export async function listStates(c: AzdoCreds, project: string, type: string): Promise<string[]> {
    const d = await azdoRequest<{ value: { name: string }[] }>(c, 'GET', `${seg(project)}/_apis/wit/workitemtypes/${seg(type)}/states`);
    return d.value.map((s) => s.name);
}

export interface WorkItemQuery {
    areaPath: string;
    types: string[];
    finished: string[];
    since: string | null;
    /** A member's own WHERE fragment (personal sources), ANDed on in parentheses; `@Me` is the token's user. */
    clause?: string | null;
}

/**
 * The WHERE clause: the area with one of the types. A first sync (no `since`) skips finished states; later
 * passes ask for everything changed since, in any state, so a move to done is seen.
 */
export function workItemWhere(q: WorkItemQuery): string {
    const where = [
        '[System.TeamProject] = @project',
        `[System.AreaPath] UNDER ${wiqlString(q.areaPath)}`,
        `[System.WorkItemType] IN (${q.types.map(wiqlString).join(', ')})`,
        q.since ? `[System.ChangedDate] > ${wiqlString(q.since)}` : `[System.State] NOT IN (${q.finished.map(wiqlString).join(', ')})`,
        ...(q.clause ? [`(${q.clause})`] : []),
    ];
    if (q.clause && !balanced(q.clause)) throw new ApiError('validation_error', 'Azure DevOps rejects this query: unbalanced parentheses or quotes', 400);
    return where.join(' AND ');
}

/** A clause that closes a parenthesis it didn't open could OR its way out of the source's scope. */
function balanced(clause: string): boolean {
    let depth = 0;
    let quote: string | null = null;
    for (const ch of clause) {
        if (quote) {
            // WIQL doubles a quote to escape it: '' closes and reopens, which nets out.
            if (ch === quote) quote = null;
        } else if (ch === "'" || ch === '"') quote = ch;
        else if (ch === '(') depth++;
        else if (ch === ')' && --depth < 0) return false;
    }
    return depth === 0 && quote === null;
}

/** The ids the query matches, oldest change first. Azure's message for a bad clause comes back as a validation_error. */
export async function queryWorkItemIds(c: AzdoCreds, project: string, q: WorkItemQuery, top?: number): Promise<number[]> {
    const query = `SELECT [System.Id] FROM WorkItems WHERE ${workItemWhere(q)} ORDER BY [System.ChangedDate] ASC`;
    // timePrecision: without it WIQL compares dates by day only.
    // ponytail: WIQL refuses more than 20,000 results; add $top + paging if a source ever matches that many.
    const d = await azdoRequest<{ workItems: { id: number }[] }>(c, 'POST', `${seg(project)}/_apis/wit/wiql?timePrecision=true${top ? `&$top=${top}` : ''}`, {
        body: { query },
    });
    return d.workItems.map((w) => w.id);
}

export async function listWorkItems(c: AzdoCreds, project: string, q: WorkItemQuery): Promise<AzWorkItem[]> {
    return getWorkItems(c, await queryWorkItemIds(c, project, q));
}

export async function getWorkItems(c: AzdoCreds, ids: number[]): Promise<AzWorkItem[]> {
    const items: AzWorkItem[] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
        const batch = ids.slice(i, i + BATCH);
        // errorPolicy=omit: an item deleted since the query comes back null instead of failing the batch.
        const r = await azdoRequest<{ value: ({ id: number; fields: Record<string, unknown> } | null)[] }>(
            c,
            'GET',
            `_apis/wit/workitems?ids=${batch.join(',')}&fields=${FIELDS.join(',')}&errorPolicy=omit`,
        );
        for (const w of r.value) if (w) items.push(toWorkItem(w));
    }
    return items;
}

function toWorkItem(w: { id: number; fields: Record<string, unknown> }): AzWorkItem {
    const f = w.fields;
    const str = (k: string) => (typeof f[k] === 'string' ? (f[k] as string) : '');
    const html = str('System.Description');
    const by = f['System.CreatedBy'] as { displayName?: unknown } | undefined;
    return {
        id: w.id,
        title: str('System.Title'),
        description: html ? htmlToText(html) : null,
        state: str('System.State'),
        type: str('System.WorkItemType'),
        team_project: str('System.TeamProject'),
        changed_at: str('System.ChangedDate'),
        created_by: typeof by?.displayName === 'string' ? by.displayName : null,
    };
}

export async function postComment(c: AzdoCreds, project: string, id: number, html: string): Promise<void> {
    await azdoRequest(c, 'POST', `${seg(project)}/_apis/wit/workItems/${id}/comments`, { body: { text: html }, apiVersion: '7.1-preview.4' });
}

export async function setState(c: AzdoCreds, id: number, state: string): Promise<void> {
    await azdoRequest(c, 'PATCH', `_apis/wit/workitems/${id}`, {
        body: [{ op: 'add', path: '/fields/System.State', value: state }],
        contentType: 'application/json-patch+json',
    });
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** System.Description is HTML: keep line breaks and list bullets, drop every tag, decode entities. Not a sanitiser: the result is quoted as text. */
export function htmlToText(html: string): string {
    return html
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<li\b[^>]*>/gi, '\n- ')
        .replace(/<\/(p|div|h[1-6]|tr|pre|blockquote|ul|ol)>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
            if (e[0] === '#') {
                const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
                return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
            }
            return ENTITIES[e.toLowerCase()] ?? m;
        })
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
