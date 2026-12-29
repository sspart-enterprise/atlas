// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import {
    CreateLogSinkSchema,
    SetAzdoConnectionSchema,
    CreateScimTokenSchema,
    LogSinkDeadLetterActionSchema,
    RequiredToolsSchema,
    ScimBoolSchema,
    ScimGroupSchema,
    ScimPatchSchema,
    ScimUserSchema,
    SetupTestSchema,
    UpdateLogSinkSchema,
    UpdateProjectSchema,
    UpdateSsoSchema,
    type ScimPatchOp,
} from './index.js';

// Enterprise II shared contract: W7 SAML/SCIM, W8 log sinks, W11 required tools.

const oidc = { issuer: 'https://login.example.com', client_id: 'atlas', allowed_domains: ['example.com'], admin_group: 'atlas-admins' };
const saml = { protocol: 'saml' as const, allowed_domains: ['example.com'], admin_group: 'atlas-admins' };

describe('UpdateSsoSchema (W7 Task 1)', () => {
    it('a body with no protocol, or protocol oidc, is still OIDC', () => {
        expect(UpdateSsoSchema.parse(oidc)).toEqual(oidc);
        expect(UpdateSsoSchema.parse({ ...oidc, protocol: 'oidc' })).toMatchObject({ protocol: 'oidc' });
    });

    it('a SAML body needs domains and an admin group; metadata is optional', () => {
        expect(UpdateSsoSchema.safeParse(saml).success).toBe(true);
        expect(UpdateSsoSchema.safeParse({ ...saml, idp_metadata_xml: '<EntityDescriptor/>' }).success).toBe(true);
        expect(UpdateSsoSchema.safeParse({ protocol: 'saml', allowed_domains: ['example.com'] }).success).toBe(false);
    });

    it('refuses empty domains, an extra issuer (strict), metadata over 200 000 and a blank email attribute', () => {
        expect(UpdateSsoSchema.safeParse({ ...saml, allowed_domains: [] }).success).toBe(false);
        expect(UpdateSsoSchema.safeParse({ ...saml, issuer: 'https://idp' }).success).toBe(false);
        expect(UpdateSsoSchema.safeParse({ ...saml, idp_metadata_xml: 'x'.repeat(200_001) }).success).toBe(false);
        expect(UpdateSsoSchema.safeParse({ ...saml, email_attribute: '' }).success).toBe(false);
    });

    it('accepts email_attribute null and idp_initiated', () => {
        expect(UpdateSsoSchema.parse({ ...saml, email_attribute: null, idp_initiated: true })).toMatchObject({ email_attribute: null, idp_initiated: true });
    });
});

describe('CreateScimTokenSchema (W7 Task 1)', () => {
    it('trims the label and refuses an empty one', () => {
        expect(CreateScimTokenSchema.parse({ label: ' Okta ' })).toEqual({ label: 'Okta' });
        expect(CreateScimTokenSchema.safeParse({ label: '   ' }).success).toBe(false);
    });
});

describe('SCIM schemas (W7 Task 1)', () => {
    it('ScimBoolSchema reads Entra string booleans and refuses other strings', () => {
        expect(ScimBoolSchema.parse('False')).toBe(false);
        expect(ScimBoolSchema.parse('true')).toBe(true);
        expect(ScimBoolSchema.parse(false)).toBe(false);
        expect(ScimBoolSchema.safeParse('no').success).toBe(false);
    });

    it('ScimUserSchema keeps the stored attributes and strips the rest', () => {
        const user = ScimUserSchema.parse({
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
            userName: ' ada@example.com ',
            externalId: 'ext-1',
            displayName: 'Ada',
            name: { givenName: 'Ada', familyName: 'Lovelace', middleName: 'K' },
            emails: [{ value: 'ada@example.com', type: 'work', primary: 'True' }],
            active: 'False',
            title: 'Countess',
        });
        expect(user).toEqual({
            userName: 'ada@example.com',
            externalId: 'ext-1',
            displayName: 'Ada',
            name: { givenName: 'Ada', familyName: 'Lovelace' },
            emails: [{ value: 'ada@example.com', type: 'work', primary: true }],
            active: false,
        });
        expect(ScimUserSchema.safeParse({ userName: '  ' }).success).toBe(false);
    });

    it('ScimGroupSchema needs a display name; members are optional', () => {
        expect(ScimGroupSchema.parse({ displayName: ' Eng ', members: [{ value: 'u1', display: 'Ada' }] })).toEqual({ displayName: 'Eng', members: [{ value: 'u1' }] });
        expect(ScimGroupSchema.safeParse({ displayName: '' }).success).toBe(false);
        expect(ScimGroupSchema.safeParse({ displayName: 'Eng', externalId: ' ' }).success).toBe(false);
    });

    it('ScimPatchSchema lower-cases the op and refuses move and empty Operations', () => {
        const op: ScimPatchOp = ScimPatchSchema.parse({ Operations: [{ op: 'Replace', path: 'active', value: false }] }).Operations[0]!;
        expect(op).toEqual({ op: 'replace', path: 'active', value: false });
        expect(ScimPatchSchema.safeParse({ Operations: [{ op: 'move' }] }).success).toBe(false);
        expect(ScimPatchSchema.safeParse({ Operations: [] }).success).toBe(false);
    });
});

const webhook = { kind: 'webhook' as const, name: 'SIEM', url: 'https://siem.corp/in', secret: 's'.repeat(16) };
const syslog = { kind: 'syslog' as const, name: 'Syslog', host: 'logs.corp' };

describe('log sink schemas (W8 Task 1)', () => {
    it('a) a webhook needs https and a 16+ character secret; a valid one is enabled', () => {
        expect(CreateLogSinkSchema.parse(webhook)).toMatchObject({ enabled: true });
        expect(CreateLogSinkSchema.safeParse({ ...webhook, url: 'http://siem.corp/in' }).success).toBe(false);
        expect(CreateLogSinkSchema.safeParse({ ...webhook, secret: 's'.repeat(15) }).success).toBe(false);
    });

    it('b) syslog defaults to port 6514 and refuses a scheme or a path in the host', () => {
        expect(CreateLogSinkSchema.parse(syslog)).toMatchObject({ port: 6514 });
        expect(CreateLogSinkSchema.parse({ ...syslog, host: '[::1]', port: 514 })).toMatchObject({ host: '[::1]', port: 514 });
        expect(CreateLogSinkSchema.safeParse({ ...syslog, host: 'tls://logs.corp' }).success).toBe(false);
        expect(CreateLogSinkSchema.safeParse({ ...syslog, host: 'logs.corp/x' }).success).toBe(false);
        expect(CreateLogSinkSchema.safeParse({ ...syslog, host: 'a@logs.corp' }).success).toBe(false);
    });

    it('c) backfill_from must be a datetime; unknown keys are refused', () => {
        expect(CreateLogSinkSchema.safeParse({ ...syslog, backfill_from: 'yesterday' }).success).toBe(false);
        expect(CreateLogSinkSchema.safeParse({ ...syslog, backfill_from: '2026-11-01T00:00:00Z' }).success).toBe(true);
        expect(CreateLogSinkSchema.safeParse({ ...webhook, secret_enc: 'x' }).success).toBe(false);
    });

    it('d) an update refuses kind; { enabled: false } parses to exactly that', () => {
        expect(UpdateLogSinkSchema.safeParse({ kind: 'syslog' }).success).toBe(false);
        expect(UpdateLogSinkSchema.parse({ enabled: false })).toEqual({ enabled: false });
    });

    it('e) a dead-letter action is retry or discard', () => {
        expect(LogSinkDeadLetterActionSchema.parse({ action: 'retry' })).toEqual({ action: 'retry' });
        expect(LogSinkDeadLetterActionSchema.safeParse({ action: 'drop' }).success).toBe(false);
    });

    it('F4) a webhook URL with userinfo is refused on create and on update', () => {
        expect(CreateLogSinkSchema.safeParse({ ...webhook, url: 'https://u:p@siem.corp/in' }).success).toBe(false);
        expect(UpdateLogSinkSchema.safeParse({ url: 'https://u:p@siem.corp/in' }).success).toBe(false);
    });

    it('F19) an update mixing the two kinds is refused; one kind at a time parses', () => {
        expect(UpdateLogSinkSchema.safeParse({ host: 'logs.corp', url: 'https://siem.corp/in' }).success).toBe(false);
        expect(UpdateLogSinkSchema.safeParse({ port: 514, secret: 's'.repeat(16) }).success).toBe(false);
        expect(UpdateLogSinkSchema.parse({ url: 'https://siem.corp/in' })).toEqual({ url: 'https://siem.corp/in' });
        expect(UpdateLogSinkSchema.parse({ host: 'logs.corp', port: 514 })).toEqual({ host: 'logs.corp', port: 514 });
    });
});

describe('required tools (W11 Task 1)', () => {
    it('RequiredToolsSchema takes lowercase tool names, at most 20', () => {
        expect(RequiredToolsSchema.parse(['java', 'dotnet', 'g++'])).toEqual(['java', 'dotnet', 'g++']);
        expect(RequiredToolsSchema.safeParse(['Java']).success).toBe(false);
        expect(RequiredToolsSchema.safeParse(Array.from({ length: 21 }, (_, i) => `t${i}`)).success).toBe(false);
    });

    it('UpdateProjectSchema accepts required_tools; SetupTestSchema is strict', () => {
        expect(UpdateProjectSchema.parse({ required_tools: ['make'] })).toEqual({ required_tools: ['make'] });
        expect(SetupTestSchema.parse({ runner_id: 'r1' })).toEqual({ runner_id: 'r1' });
        expect(() => SetupTestSchema.parse({ runner_id: 'r1', extra: 1 })).toThrow();
    });
});

describe('Azure DevOps connection (ADR 0054)', () => {
    it('takes a dev.azure.com or visualstudio.com org URL and drops a trailing slash', () => {
        const ok = (org_url: string) => SetAzdoConnectionSchema.parse({ org_url, token: 't' }).org_url;
        expect(ok('https://dev.azure.com/fabrikam/')).toBe('https://dev.azure.com/fabrikam');
        expect(ok('https://fabrikam.visualstudio.com')).toBe('https://fabrikam.visualstudio.com');
        expect(SetAzdoConnectionSchema.safeParse({ org_url: 'http://dev.azure.com/x', token: 't' }).success).toBe(false);
    });
});
