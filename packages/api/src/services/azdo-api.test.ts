// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { connectionData, htmlToText, listAreas, listProjects, listStates, listWorkItems, postComment, setState, workItemUrl } from './azdo-api.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')) as Record<string, unknown>;
const TOKEN = 'azdopat0000000000000000000000000000000000000001';
const BASIC = Buffer.from(`:${TOKEN}`).toString('base64');
const C = { orgUrl: 'https://dev.azure.com/example', token: TOKEN };

interface Call {
    url: string;
    init: RequestInit;
}
let calls: Call[] = [];

/** Stub fetch; `answer` gets each call and returns [status, body, headers?]; a string body is sent as is. */
function stub(answer: (c: Call, n: number) => [number, unknown, Record<string, string>?]) {
    calls = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
            const c: Call = { url, init };
            calls.push(c);
            const [status, body, headers] = answer(c, calls.length - 1);
            const text = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
            return new Response(text, { status, headers: headers ?? { 'content-type': 'application/json' } });
        }),
    );
}
const sent = (c: Call | undefined) => JSON.parse(String(c?.init.body)) as unknown;

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe('azdoRequest', () => {
    it('Basic auth of ":" + PAT, api-version=7.1, no redirects, the sign-in redirect suppressed', async () => {
        stub(() => [200, { value: [{ id: 'p2', name: 'Zeta' }, { id: 'p1', name: 'Alpha' }] }]);
        expect(await listProjects(C)).toEqual([
            { id: 'p1', name: 'Alpha' },
            { id: 'p2', name: 'Zeta' },
        ]);
        const c = calls[0] as Call;
        expect(c.url).toBe('https://dev.azure.com/example/_apis/projects?$top=500&api-version=7.1');
        const h = c.init.headers as Record<string, string>;
        expect(h['Authorization']).toBe(`Basic ${BASIC}`);
        expect(h['X-TFS-FedAuthRedirect']).toBe('Suppress');
        expect(c.init.redirect).toBe('manual');
    });

    it('401, 403, a 203 sign-in page, any 3xx and a 2xx that is not JSON are credentials_invalid', async () => {
        const answers: Array<[number, unknown, Record<string, string>?]> = [
            [401, {}],
            [403, {}],
            [203, '<html>Sign in</html>', { 'content-type': 'text/html' }],
            [302, undefined, { location: 'https://login.microsoftonline.com/' }],
            [200, '<html>Sign in</html>', { 'content-type': 'text/html' }],
        ];
        for (const a of answers) {
            stub(() => a);
            await expect(connectionData(C)).rejects.toMatchObject({ kind: 'credentials_invalid', status: 400, message: 'Azure DevOps refused the access token' });
        }
    });

    it('429 is rate_limited with Retry-After in details (not the message); 5xx is upstream_unavailable; 404 not_found; 400 validation_error', async () => {
        stub(() => [429, '', { 'retry-after': '30' }]);
        await expect(listProjects(C)).rejects.toMatchObject({
            kind: 'rate_limited',
            status: 502,
            message: 'Azure DevOps rate limit reached; the next sync retries',
            details: { retry_after_seconds: 30 },
        });
        stub(() => [503, {}]);
        await expect(listProjects(C)).rejects.toMatchObject({ kind: 'upstream_unavailable', message: 'Azure DevOps answered 503' });
        stub(() => [404, { message: 'TF401232: Work item 9 does not exist.' }]);
        await expect(setState(C, 9, 'Closed')).rejects.toMatchObject({ kind: 'not_found', message: 'Azure DevOps: TF401232: Work item 9 does not exist.' });
        stub(() => [400, { message: 'The field State contains the value Shipped that is not in the list of supported values' }]);
        await expect(setState(C, 9, 'Shipped')).rejects.toMatchObject({ kind: 'validation_error', status: 400 });
        stub(() => [409, 'nope', { 'content-type': 'text/plain' }]);
        await expect(setState(C, 9, 'x')).rejects.toMatchObject({ kind: 'validation_error', message: 'Azure DevOps: answered 409' });
    });

    it('a timeout is upstream_unavailable; the token and its Basic form never appear in a message, which is at most 300 chars', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error(`connect failed for ${TOKEN} / ${BASIC}`);
            }),
        );
        const e1 = await listProjects(C).catch((e: Error) => e);
        expect(e1.message).toMatch(/^Azure DevOps is unreachable: /);
        expect(e1.message).not.toContain(TOKEN);
        expect(e1.message).not.toContain(BASIC);
        stub(() => [400, { message: `bad ${TOKEN} ${'x'.repeat(500)}` }]);
        const e2 = await listProjects(C).catch((e: Error) => e);
        expect(e2.message).not.toContain(TOKEN);
        expect(e2.message.length).toBeLessThanOrEqual(300);
    });

    it('ATLAS_AZDO_API_URL replaces the org URL on a test run only, loopback only', async () => {
        vi.stubEnv('ATLAS_AZDO_API_URL', 'http://127.0.0.1:6087/');
        stub(() => [200, { value: [] }]);
        await listProjects(C);
        expect(calls[0]?.url).toBe('http://127.0.0.1:6087/_apis/projects?$top=500&api-version=7.1');
        vi.stubEnv('ATLAS_AZDO_API_URL', 'https://evil.example.com');
        await expect(listProjects(C)).rejects.toThrow(/ATLAS_AZDO_API_URL is a test-only override/);
    });
});

describe('calls', () => {
    it('connectionData reads authenticatedUser.providerDisplayName on a preview api-version', async () => {
        stub(() => [200, { authenticatedUser: { providerDisplayName: 'Pat PO' } }]);
        expect(await connectionData(C)).toEqual({ key_owner_name: 'Pat PO' });
        expect(calls[0]?.url).toBe('https://dev.azure.com/example/_apis/connectionData?api-version=7.1-preview');
        stub(() => [200, {}]);
        expect(await connectionData(C)).toEqual({ key_owner_name: null });
    });

    it('listAreas flattens the tree as System.AreaPath spells it; listStates names', async () => {
        stub(() => [200, { name: 'Fabrikam Web', children: [{ name: 'Team A', children: [{ name: 'API' }] }, { name: 'Team B' }] }]);
        expect(await listAreas(C, 'Fabrikam Web')).toEqual(['Fabrikam Web', 'Fabrikam Web\\Team A', 'Fabrikam Web\\Team A\\API', 'Fabrikam Web\\Team B']);
        expect(calls[0]?.url).toBe('https://dev.azure.com/example/Fabrikam%20Web/_apis/wit/classificationnodes/areas?$depth=5&api-version=7.1');
        stub(() => [200, { value: [{ name: 'New' }, { name: 'Closed' }] }]);
        expect(await listStates(C, 'p1', 'User Story')).toEqual(['New', 'Closed']);
        expect(calls[0]?.url).toBe('https://dev.azure.com/example/p1/_apis/wit/workitemtypes/User%20Story/states?api-version=7.1');
    });

    it('listWorkItems: a first sync skips finished states, quotes are escaped; then the fields batch (fixture)', async () => {
        stub((c) => (c.url.includes('/wiql') ? [200, { workItems: [{ id: 12 }, { id: 13 }] }] : [200, fixture('azdo-workitems.json')]));
        const items = await listWorkItems(C, 'p1', { areaPath: "Fabrikam\\O'Brien", types: ['Task', 'Bug'], finished: ['Closed', 'Done'], since: null });
        expect(calls[0]?.url).toBe('https://dev.azure.com/example/p1/_apis/wit/wiql?timePrecision=true&api-version=7.1');
        expect(calls[0]?.init.method).toBe('POST');
        expect(sent(calls[0])).toEqual({
            query:
                "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.AreaPath] UNDER 'Fabrikam\\O''Brien' AND [System.WorkItemType] IN ('Task', 'Bug') AND [System.State] NOT IN ('Closed', 'Done') ORDER BY [System.ChangedDate] ASC",
        });
        expect(calls[1]?.url).toMatch(/^https:\/\/dev\.azure\.com\/example\/_apis\/wit\/workitems\?ids=12,13&fields=System\.Title,.*&errorPolicy=omit&api-version=7\.1$/);
        expect(items).toEqual([
            {
                id: 12,
                title: 'Add a --version flag',
                description: 'The CLI should print its version.\n\n- Exit 0\n- One line & no <color>',
                state: 'New',
                type: 'Task',
                team_project: 'Fabrikam Web',
                changed_at: '2026-03-01T10:00:00.000Z',
                created_by: 'Pat PO',
            },
        ]);
    });

    it('listWorkItems: with since it filters ChangedDate in any state, and fetches 450 ids in batches of 200', async () => {
        const ids = Array.from({ length: 450 }, (_, i) => ({ id: i + 1 }));
        stub((c) => (c.url.includes('/wiql') ? [200, { workItems: ids }] : [200, { value: [] }]));
        await listWorkItems(C, 'p1', { areaPath: 'A', types: ['Task'], finished: ['Closed'], since: '2026-03-01T00:00:00.000Z' });
        expect((sent(calls[0]) as { query: string }).query).toContain("[System.ChangedDate] > '2026-03-01T00:00:00.000Z'");
        expect((sent(calls[0]) as { query: string }).query).not.toContain('NOT IN');
        expect(calls.slice(1).map((c) => new URL(c.url).searchParams.get('ids')?.split(',').length)).toEqual([200, 200, 50]);
    });

    it('postComment posts {text} on 7.1-preview.4 under the project; setState PATCHes a json-patch', async () => {
        stub(() => [200, { id: 1 }]);
        await postComment(C, 'Fabrikam Web', 12, '<b>Atlas</b>: done.');
        expect(calls[0]?.url).toBe('https://dev.azure.com/example/Fabrikam%20Web/_apis/wit/workItems/12/comments?api-version=7.1-preview.4');
        expect(sent(calls[0])).toEqual({ text: '<b>Atlas</b>: done.' });
        await setState(C, 12, 'Closed');
        expect(calls[1]?.init.method).toBe('PATCH');
        expect((calls[1]?.init.headers as Record<string, string>)['content-type']).toBe('application/json-patch+json');
        expect(sent(calls[1])).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Closed' }]);
    });

    it('workItemUrl encodes the project', () => {
        expect(workItemUrl('https://dev.azure.com/example', 'Fabrikam Web', 12)).toBe('https://dev.azure.com/example/Fabrikam%20Web/_workitems/edit/12');
    });
});

describe('htmlToText', () => {
    it('keeps breaks and bullets, drops tags and scripts, decodes named and numeric entities', () => {
        expect(htmlToText('<p>One<br/>Two</p><p>&quot;Three&quot; &#39;q&#39; &#x2713; &nbsp;x</p><script>alert(1)</script><b>bold</b>')).toBe(
            "One\nTwo\n\"Three\" 'q' ✓  x\nbold",
        );
        expect(htmlToText('&bogus; &#0; a<<b>')).toBe('&bogus; &#0; a');
        expect(htmlToText('<div>a</div>\n\n\n\n<div>b</div>')).toBe('a\n\nb');
    });
});

describe('listWorkItems — sparse fields', () => {
    it('reads missing or non-string fields as empty, and no description or author as null', async () => {
        stub((_c, n) => (n === 0 ? [200, { workItems: [{ id: 7 }] }] : [200, { value: [{ id: 7, fields: { 'System.Title': 42, 'System.CreatedBy': { displayName: 9 } } }] }]));
        expect(await listWorkItems(C, 'p1', { areaPath: 'A', types: ['Task'], finished: ['Closed'], since: null })).toEqual([
            { id: 7, title: '', description: null, state: '', type: '', team_project: '', changed_at: '', created_by: null },
        ]);
    });

    it('reports a network failure that is not an Error', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => Promise.reject('socket hang up')));
        await expect(listProjects(C)).rejects.toThrow('Azure DevOps is unreachable: socket hang up');
    });
});
