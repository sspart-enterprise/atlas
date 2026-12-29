// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { expect, type APIRequestContext } from '@playwright/test';
import { ENTRA, OKTA } from '../../packages/api/tests/_scim-requests.js';
import { API } from './api.js';

// An IdP's SCIM client against the e2e API (ADR 0044): the request bodies Okta
// and Entra ID send (packages/api/tests/_scim-requests.ts), with the statuses
// the real clients expect. Pass a request context with no session cookie: the
// bearer is the only principal.

const SCIM_JSON = 'application/scim+json';

export function scimClient(request: APIRequestContext, token: string, dialect: 'okta' | 'entra') {
    const headers = { authorization: `Bearer ${token}`, 'content-type': SCIM_JSON };
    async function call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, expected: number[], data?: unknown): Promise<T> {
        const res = await request.fetch(`${API}/api/scim/v2${path}`, { method, headers, ...(data === undefined ? {} : { data: JSON.stringify(data) }) });
        expect(expected, `${method} ${path} → ${res.status()}: ${await res.text()}`).toContain(res.status());
        if (res.status() === 204) return undefined as T;
        expect(res.headers()['content-type']).toContain(SCIM_JSON);
        return (await res.json()) as T;
    }
    return {
        /** The resources an exact `userName eq` filter finds. */
        async findUser(userName: string): Promise<Array<{ id: string; userName: string }>> {
            const q = dialect === 'okta' ? OKTA.findUser(userName) : ENTRA.findUser(userName);
            return (await call<{ Resources: Array<{ id: string; userName: string }> }>('GET', `/Users?${q}`, [200])).Resources;
        },
        /** Okta sends the email as userName; Entra a UPN (`upn`, default the email) plus the email and an externalId. */
        async createUser(email: string, given: string, family: string, upn = email): Promise<string> {
            const name = { givenName: given, familyName: family };
            const body =
                dialect === 'okta'
                    ? OKTA.createUser(email, given, family)
                    : { ...ENTRA.createUser(upn, email, given.toLowerCase()), displayName: `${given} ${family}`, name: { ...name, formatted: `${given} ${family}` } };
            return (await call<{ id: string }>('POST', '/Users', [201], body)).id;
        },
        /** Okta: no-path `replace {active:false}`; Entra: `Replace path active "False"`. */
        async deactivate(id: string): Promise<void> {
            await call('PATCH', `/Users/${id}`, [200, 204], dialect === 'okta' ? OKTA.deactivate() : ENTRA.deactivate());
        },
        /** Push a group with these members; Entra's externalId is the group's Object ID. */
        async pushGroup(name: string, memberIds: string[], externalId?: string): Promise<string> {
            const body = dialect === 'entra' && externalId ? ENTRA.createGroup(name, externalId, memberIds) : OKTA.createGroup(name, memberIds);
            return (await call<{ id: string }>('POST', '/Groups', [201], body)).id;
        },
    };
}
