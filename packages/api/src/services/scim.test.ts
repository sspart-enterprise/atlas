// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { ScimPatchSchema, ScimUserSchema } from '@atlas/shared';
import { groupChangeFromPatch, groupChangeFromResource, parseUserFilter, ScimError, toScimGroup, userChangeFromPatch, userChangeFromResource } from './scim.js';
import { ENTRA, OKTA } from '../../tests/_scim-requests.js';

// Wave 7 Tasks 8/9: the pure halves of SCIM, fed the bodies Okta and Entra send.

const ops = (body: unknown) => ScimPatchSchema.parse(body).Operations;

describe('userChangeFromPatch', () => {
    it('a) Okta no-path replace {active:false} and Entra Replace path active "False" both deactivate', () => {
        expect(userChangeFromPatch(ops(OKTA.deactivate()))).toEqual({ active: false });
        expect(userChangeFromPatch(ops(ENTRA.deactivate()))).toEqual({ active: false });
        expect(userChangeFromPatch(ops(ENTRA.reactivate()))).toEqual({ active: true });
        expect(userChangeFromPatch(ops(OKTA.reactivate()))).toEqual({ active: true });
    });

    it('b) an Entra attribute update keeps displayName, email and the name parts only', () => {
        expect(userChangeFromPatch(ops(ENTRA.updateUser()))).toEqual({ displayName: 'Ada King', email: 'ada.king@example.com', givenName: 'Ada', familyName: 'King' });
    });

    it('extras: remove externalId, no-path dotted and nested name, the primary email, non-string displayName', () => {
        expect(userChangeFromPatch(ops({ Operations: [{ op: 'Remove', path: 'externalId' }, { op: 'remove', path: 'title' }] }))).toEqual({ externalId: null });
        expect(userChangeFromPatch(ops({ Operations: [{ op: 'replace', value: { 'name.givenName': 'A', name: { familyName: 'K', formatted: 'A K' }, userName: 'ak@example.com', externalId: 'x1' } }] }))).toEqual({
            givenName: 'A',
            familyName: 'K',
            formatted: 'A K',
            userName: 'ak@example.com',
            externalId: 'x1',
        });
        expect(userChangeFromPatch(ops({ Operations: [{ op: 'replace', path: 'emails', value: [{ value: 'b@x.io' }, { value: 'p@x.io', primary: 'True' }] }] }))).toEqual({ email: 'p@x.io' });
        expect(userChangeFromPatch(ops({ Operations: [{ op: 'replace', path: 'emails', value: [] }] }))).toEqual({});
        expect(userChangeFromPatch(ops({ Operations: [{ op: 'replace', path: 'name', value: 'not an object' }, { op: 'replace', value: ['array'] }] }))).toEqual({});
        expect(() => userChangeFromPatch(ops({ Operations: [{ op: 'replace', path: 'displayName', value: 7 }] }))).toThrow(ZodError);
        expect(() => userChangeFromPatch(ops({ Operations: [{ op: 'replace', path: 'active', value: 'no' }] }))).toThrow(ZodError);
    });
});

describe('userChangeFromResource', () => {
    it('maps the create body and clears an absent externalId', () => {
        expect(userChangeFromResource(ScimUserSchema.parse(OKTA.createUser()))).toEqual({
            userName: 'ada@example.com',
            externalId: null,
            displayName: 'Ada Lovelace',
            givenName: 'Ada',
            familyName: 'Lovelace',
            email: 'ada@example.com',
            active: true,
        });
        expect(userChangeFromResource(ScimUserSchema.parse({ userName: 'u', name: { formatted: 'F' } }))).toEqual({ userName: 'u', externalId: null, formatted: 'F' });
    });
});

describe('parseUserFilter', () => {
    it('c) the filters Okta and Entra send', () => {
        expect(parseUserFilter('userName eq "ada@example.com"')).toEqual({ attr: 'userName', value: 'ada@example.com' });
        expect(parseUserFilter('externalId eq "ada"')).toEqual({ attr: 'externalId', value: 'ada' });
        expect(parseUserFilter('emails[type eq "work"].value eq "a@b.c"')).toEqual({ attr: 'email', value: 'a@b.c' });
        expect(parseUserFilter('emails.value eq "a@b.c"')).toEqual({ attr: 'email', value: 'a@b.c' });
        expect(parseUserFilter('userName Eq "x\\"y"')).toEqual({ attr: 'userName', value: 'x"y' });
    });

    it('d) any other filter is an invalidFilter ScimError', () => {
        for (const f of ['userName sw "a"', 'title eq "x"', 'userName eq "a" or userName eq "b"']) {
            let err: unknown;
            try {
                parseUserFilter(f);
            } catch (e) {
                err = e;
            }
            expect(err).toBeInstanceOf(ScimError);
            expect(err).toMatchObject({ status: 400, scimType: 'invalidFilter', message: 'Unsupported filter' });
        }
    });
});

describe('groupChangeFromPatch', () => {
    it('Okta: members add and remove, and a no-path replace of the name', () => {
        expect(groupChangeFromPatch(ops(OKTA.addMembers(['u1', 'u2'])))).toEqual({ add: ['u1', 'u2'], remove: [] });
        expect(groupChangeFromPatch(ops(OKTA.removeMember('u1')))).toEqual({ add: [], remove: ['u1'] });
        expect(groupChangeFromPatch(ops(OKTA.renameGroup('Platform')))).toEqual({ add: [], remove: [], displayName: 'Platform' });
        // `members` inside a no-path value: add appends, replace sets the list.
        expect(groupChangeFromPatch(ops({ Operations: [{ op: 'add', value: { members: [{ value: 'u3' }] } }] }))).toEqual({ add: ['u3'], remove: [] });
        expect(groupChangeFromPatch(ops({ Operations: [{ op: 'replace', value: { members: [{ value: 'u4' }], externalId: 'g-1' } }] }))).toEqual({ add: [], remove: [], replaceMembers: ['u4'], externalId: 'g-1' });
        expect(groupChangeFromPatch(ops({ Operations: [{ op: 'replace', value: { members: 'nope' } }] }))).toEqual({ add: [], remove: [] });
    });

    it('F23: remove with no value removes all; later adds and removes edit that list; a filtered add is refused', () => {
        expect(groupChangeFromPatch(ops({ Operations: [{ op: 'remove', path: 'members' }, { op: 'add', path: 'members', value: [{ value: 'u1' }, { value: 'u2' }] }, { op: 'remove', path: 'members', value: [{ value: 'u2' }] }] }))).toEqual({
            add: [],
            remove: [],
            replaceMembers: ['u1'],
        });
        expect(groupChangeFromPatch(ops({ Operations: [{ op: 'replace', path: 'members', value: [{ value: 'a' }, {}, { value: '' }] }] }))).toEqual({ add: [], remove: [], replaceMembers: ['a'] });
        // A replace with no list changes nothing; a single (non-array) member value still counts.
        expect(groupChangeFromPatch(ops({ Operations: [{ op: 'replace', path: 'members' }, { op: 'add', path: 'members', value: { value: 'solo' } }] }))).toEqual({ add: ['solo'], remove: [] });
        expect(groupChangeFromPatch(ops({ Operations: [{ op: 'remove', path: 'members[value eq "a\\"b"]' }] }))).toEqual({ add: [], remove: ['a"b'] });
        expect(() => groupChangeFromPatch(ops({ Operations: [{ op: 'add', path: 'members[value eq "x"]', value: [] }] }))).toThrow('A filtered members path is only supported for remove');
        // remove of anything else, and unknown attributes, are ignored.
        expect(groupChangeFromPatch(ops({ Operations: [{ op: 'remove', path: 'displayName' }, { op: 'replace', path: 'title', value: 'x' }] }))).toEqual({ add: [], remove: [] });
    });

    it('groupChangeFromResource and toScimGroup', () => {
        expect(groupChangeFromResource({ displayName: 'Eng', externalId: 'oid-1', members: [{ value: 'u1' }] })).toEqual({ displayName: 'Eng', externalId: 'oid-1', add: [], remove: [], replaceMembers: ['u1'] });
        expect(groupChangeFromResource({ displayName: 'Eng' })).toEqual({ displayName: 'Eng', add: [], remove: [] });
        const team = { id: 't1', name: 'Eng', idp_group: 'Eng', created_at: '2026-01-01T00:00:00.000Z' } as never;
        expect(toScimGroup(team, null)).not.toHaveProperty('externalId');
        expect(toScimGroup(team, null)).not.toHaveProperty('members');
        expect(toScimGroup({ ...(team as object), idp_group: 'oid-1', created_at: new Date('2026-01-01T00:00:00Z') } as never, [{ user_id: 'u1', email: 'a@x.io' }])).toMatchObject({
            externalId: 'oid-1',
            members: [{ value: 'u1', display: 'a@x.io' }],
            meta: { created: '2026-01-01T00:00:00.000Z', location: 'http://localhost:4000/api/scim/v2/Groups/t1' },
        });
    });
});
