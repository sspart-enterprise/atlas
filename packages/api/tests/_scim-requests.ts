// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// SCIM bodies as Okta and Entra ID send them (ADR 0044), for the api tests.
// Each builder returns the request body; `findUser` returns the query string.

const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

const members = (ids: string[]) => ids.map((value) => ({ value }));

export const OKTA = {
    findUser: (userName = 'ada@example.com') => `filter=${encodeURIComponent(`userName eq "${userName}"`)}&startIndex=1&count=100`,
    createUser: (email = 'ada@example.com', given = 'Ada', family = 'Lovelace') => ({
        schemas: [USER],
        userName: email,
        name: { givenName: given, familyName: family },
        emails: [{ primary: true, value: email, type: 'work' }],
        displayName: `${given} ${family}`,
        locale: 'en-US',
        groups: [],
        password: 'never-stored',
        active: true,
    }),
    replaceUser: (email = 'ada@example.com', given = 'Ada', family = 'Lovelace', active = true) => ({ ...OKTA.createUser(email, given, family), active }),
    deactivate: () => ({ schemas: [PATCH], Operations: [{ op: 'replace', value: { active: false } }] }),
    reactivate: () => ({ schemas: [PATCH], Operations: [{ op: 'replace', value: { active: true } }] }),
    updateUser: (given: string) => ({ schemas: [PATCH], Operations: [{ op: 'replace', value: { 'name.givenName': given } }] }),
    createGroup: (displayName: string, ids: string[] = []) => ({ schemas: [GROUP], displayName, members: members(ids) }),
    addMembers: (ids: string[]) => ({ schemas: [PATCH], Operations: [{ op: 'add', path: 'members', value: members(ids) }] }),
    removeMember: (id: string) => ({ schemas: [PATCH], Operations: [{ op: 'remove', path: `members[value eq "${id}"]` }] }),
    renameGroup: (displayName: string) => ({ schemas: [PATCH], Operations: [{ op: 'replace', value: { id: 'ignored', displayName } }] }),
};

export const ENTRA = {
    findUser: (upn = 'ada@contoso.onmicrosoft.com') => `filter=${encodeURIComponent(`userName eq "${upn}"`)}`,
    createUser: (upn = 'ada@contoso.onmicrosoft.com', email = 'ada@example.com', externalId = 'ada') => ({
        schemas: [USER, ENTERPRISE],
        externalId,
        userName: upn,
        active: true,
        displayName: 'Ada Lovelace',
        emails: [{ primary: true, type: 'work', value: email }],
        name: { formatted: 'Ada Lovelace', familyName: 'Lovelace', givenName: 'Ada' },
        title: 'Engineer',
        preferredLanguage: 'en-GB',
        [ENTERPRISE]: { department: 'R&D', manager: { value: 'boss' } },
    }),
    replaceUser: (upn = 'ada@contoso.onmicrosoft.com', email = 'ada@example.com') => ({ ...ENTRA.createUser(upn, email), displayName: 'Ada L.' }),
    deactivate: () => ({ schemas: [PATCH], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] }),
    reactivate: () => ({ schemas: [PATCH], Operations: [{ op: 'Replace', path: 'active', value: 'True' }] }),
    updateUser: () => ({
        schemas: [PATCH],
        Operations: [
            { op: 'Replace', path: 'displayName', value: 'Ada King' },
            { op: 'Replace', path: 'emails[type eq "work"].value', value: 'ada.king@example.com' },
            { op: 'Replace', path: 'name.givenName', value: 'Ada' },
            { op: 'Replace', path: 'name.familyName', value: 'King' },
            { op: 'Add', path: 'title', value: 'Countess' },
            { op: 'Add', path: `${ENTERPRISE}:department`, value: 'Maths' },
            { op: 'Add', path: 'preferredLanguage', value: 'en-GB' },
            { op: 'Add', path: 'addresses[type eq "work"].locality', value: 'London' },
        ],
    }),
    createGroup: (displayName: string, externalId: string, ids: string[] = []) => ({ schemas: [GROUP], externalId, displayName, members: members(ids) }),
    addMembers: (ids: string[]) => ({ schemas: [PATCH], Operations: [{ op: 'Add', path: 'members', value: members(ids) }] }),
    removeMember: (id: string) => ({ schemas: [PATCH], Operations: [{ op: 'Remove', path: 'members', value: [{ value: id }] }] }),
    renameGroup: (displayName: string) => ({ schemas: [PATCH], Operations: [{ op: 'Replace', path: 'displayName', value: displayName }] }),
};
