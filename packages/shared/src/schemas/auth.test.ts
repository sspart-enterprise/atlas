import { describe, expect, it } from 'vitest';
import {
    LicenseUploadSchema,
    LoginSchema,
    SetupSchema,
    SsoConfigSchema,
    UpdateOrgSettingsSchema,
    UpdatePreferencesSchema,
} from './index.js';

const sso = {
    issuer: 'https://login.example.com',
    client_id: 'atlas',
    client_secret: 's3cret',
    allowed_domains: ['example.com'],
    admin_group: 'atlas-admins',
};

function setup(password: string) {
    return {
        setup_token: 'tok',
        admin: { email: 'admin@example.com', display_name: 'Admin', password },
        org_name: 'Acme',
        scheduling_timezone: 'Europe/London',
    };
}

describe('auth schemas', () => {
    it('SetupSchema rejects an 11-character password and accepts 12', () => {
        expect(SetupSchema.safeParse(setup('a'.repeat(11))).success).toBe(false);
        expect(SetupSchema.safeParse(setup('a'.repeat(12))).success).toBe(true);
    });

    it('SetupSchema accepts an optional licence and LicenseUploadSchema rejects a blank one', () => {
        expect(SetupSchema.safeParse({ ...setup('a'.repeat(12)), license: 'abc.def' }).success).toBe(true);
        expect(SetupSchema.safeParse({ ...setup('a'.repeat(12)), license: '' }).success).toBe(false);
        expect(LicenseUploadSchema.safeParse({ license: '  ' }).success).toBe(false);
        expect(LicenseUploadSchema.safeParse({ license: 'abc.def' }).success).toBe(true);
    });

    it('SetupSchema and UpdateOrgSettingsSchema refuse an unknown time zone (schedules would never fire)', () => {
        expect(SetupSchema.safeParse({ ...setup('a'.repeat(12)), scheduling_timezone: 'Mars/Base' }).success).toBe(false);
        expect(UpdateOrgSettingsSchema.safeParse({ scheduling_timezone: 'Mars/Base' }).success).toBe(false);
        for (const tz of ['UTC', 'Asia/Kolkata', 'America/New_York']) {
            expect(UpdateOrgSettingsSchema.safeParse({ scheduling_timezone: tz }).success).toBe(true);
        }
        expect(UpdateOrgSettingsSchema.safeParse({ org_name: '   ' }).success).toBe(false);
    });

    it('SetupSchema accepts an optional OIDC block', () => {
        expect(SetupSchema.safeParse({ ...setup('a'.repeat(12)), oidc: sso }).success).toBe(true);
    });

    it('SsoConfigSchema requires at least one allowed domain', () => {
        expect(SsoConfigSchema.safeParse({ ...sso, allowed_domains: [] }).success).toBe(false);
        expect(SsoConfigSchema.safeParse(sso).success).toBe(true);
    });

    it('SsoConfigSchema accepts space-separated scope tokens and a blank scope, and refuses quotes and control characters', () => {
        const ok = (groups_scope: string) => SsoConfigSchema.safeParse({ ...sso, groups_scope }).success;
        expect(ok('')).toBe(true);
        expect(ok('groups')).toBe(true);
        expect(ok('groups offline_access')).toBe(true);
        expect(ok('groups"')).toBe(false);
        expect(ok('a\nb')).toBe(false);
        expect(ok('a\\b')).toBe(false);
        expect(SsoConfigSchema.safeParse({ ...sso, groups_claim: '' }).success).toBe(false);
        expect(SsoConfigSchema.safeParse({ ...sso, groups_claim: 'roles' }).success).toBe(true);
        expect(SsoConfigSchema.safeParse(sso).success).toBe(true);
    });

    it('LoginSchema rejects a non-email', () => {
        expect(LoginSchema.safeParse({ email: 'nope', password: 'x' }).success).toBe(false);
        expect(LoginSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
    });

    it('UpdatePreferencesSchema lets null clear the notification token', () => {
        expect(UpdatePreferencesSchema.parse({ notify_token: null })).toEqual({ notify_token: null });
        expect(UpdatePreferencesSchema.safeParse({ terminal_idle_notify_seconds: -1 }).success).toBe(false);
    });
});
