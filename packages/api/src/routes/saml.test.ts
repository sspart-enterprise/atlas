import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SsoProvisionModule from '../services/sso-provision.js';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { testLicense } from '../../tests/_license.js';
import { ALG, makeKeyPair, makeSamlIdp, readAuthnRequest, SP_ACS, TRANSIENT, type IResponseOpts, type ISignedResponse } from '../../tests/_mock-saml.js';
import { installLicense, loadLicense } from '../services/license.js';
import { samlFlowSetCookie } from '../services/saml-cache.js';
import { buildApp } from '../server.js';

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// M1: a failure that is not an SsoLoginError (a bug, a DB error) must still be audited.
const boom = vi.hoisted(() => ({ next: null as Error | null }));
vi.mock('../services/sso-provision.js', async (orig) => {
    const actual = await orig<typeof SsoProvisionModule>();
    return {
        ...actual,
        provisionSsoUser: async (...args: Parameters<typeof actual.provisionSsoUser>) => {
            const e = boom.next;
            boom.next = null;
            if (e) throw e;
            return actual.provisionSsoUser(...args);
        },
    };
});

// Wave 7 Task 5: SAML endpoints and assertion validation, against real signed
// responses (xml-crypto 6.4.0 + node-saml 5.2.0). Attack cases follow the
// reviewer's probe harness in .superpowers/sdd/samlprobe (F25: these are the
// runtime verification the wave deferred).

const idp = makeSamlIdp();
const logs: string[] = [];
let app: FastifyInstance;

beforeAll(async () => {
    app = await buildApp({ logger: { level: 'warn', stream: { write: (l: string) => void logs.push(l) } } });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    logs.length = 0;
    boom.next = null;
    await installLicense(testLicense({ seats: 10 }), { user_id: null, ip: null }, 'upload');
    await loadLicense();
    await testDb
        .updateTable('org_settings')
        .set({
            sso_protocol: 'saml',
            saml_idp_entity_id: idp.entityId,
            saml_idp_sso_url: idp.ssoUrl,
            saml_idp_certs: [idp.certPem],
            oidc_allowed_domains: ['example.com'],
            oidc_admin_group: 'atlas-admins',
        })
        .execute();
    await testDb.insertInto('teams').values({ id: 'team-eng', name: 'Eng', idp_group: 'engineering' }).execute();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

const setCookies = (res: LightMyRequestResponse): string[] => {
    const h = res.headers['set-cookie'];
    return h === undefined ? [] : Array.isArray(h) ? h : [String(h)];
};

/** SP-initiated: the request ID and the flow cookie the browser carries back. */
async function start(): Promise<{ id: string; cookie: string; location: string }> {
    const res = await app.inject({ method: 'GET', url: '/api/auth/saml/start' });
    expect(res.statusCode).toBe(302);
    const location = String(res.headers['location']);
    const cookie = setCookies(res)[0]!.split(';')[0]!;
    return { id: readAuthnRequest(location).id, cookie, location };
}

function acs(resp: ISignedResponse | string, cookie?: string, inj: FastifyInstance = app): Promise<LightMyRequestResponse> {
    const b64 = typeof resp === 'string' ? resp : resp.b64;
    return inj.inject({
        method: 'POST',
        url: '/api/auth/saml/acs',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://idp.test', ...(cookie ? { cookie } : {}) },
        payload: `SAMLResponse=${encodeURIComponent(b64)}&RelayState=${encodeURIComponent('https://evil.example/steal')}`,
    });
}

/** Start, then post the IdP's answer to that request. */
async function login(o: IResponseOpts = {}): Promise<LightMyRequestResponse> {
    const s = await start();
    return acs(idp.response({ inResponseTo: s.id, ...o }), s.cookie);
}

function signedIn(res: LightMyRequestResponse): void {
    expect(res.statusCode).toBe(303);
    expect(res.headers['location']).toBe('/');
    expect(setCookies(res).some((c) => c.startsWith('atlas_session=') && !c.startsWith('atlas_session=;'))).toBe(true);
}

function refused(res: LightMyRequestResponse, code = 'sso_failed'): void {
    expect(res.statusCode).toBe(303);
    expect(res.headers['location']).toBe(`/login?error=${code}`);
    expect(setCookies(res).some((c) => c.startsWith('atlas_session='))).toBe(false);
    expect(setCookies(res)).toContain('atlas_saml=; HttpOnly; Secure; SameSite=None; Path=/api/auth/saml/acs; Max-Age=0');
}

const users = () => testDb.selectFrom('users').select(['email', 'saml_subject']).execute();
const audits = (action: string) => testDb.selectFrom('audit_log').select(['user_id', 'detail']).where('action', '=', action).execute();
const lastReason = () => {
    const line = [...logs].reverse().find((l) => l.includes('[saml] login failed'));
    return line ? (JSON.parse(line) as { reason: string }).reason : '';
};
const setIdpInitiated = (on: boolean) => testDb.updateTable('org_settings').set({ saml_idp_initiated: on }).execute();

describe('SAML sign-in', () => {
    it('a) SP-initiated signs Ada in, into the mapped team, and audits auth.login', async () => {
        signedIn(await login());
        const ada = await testDb.selectFrom('users').selectAll().where('email', '=', 'ada@example.com').executeTakeFirstOrThrow();
        expect(ada).toMatchObject({ saml_subject: 'https://idp.test/saml ada-1', display_name: 'Ada Lovelace', org_role: 'member' });
        expect(await testDb.selectFrom('team_members').select('team_id').where('user_id', '=', ada.id).execute()).toEqual([{ team_id: 'team-eng' }]);
        expect(await audits('auth.login')).toEqual([{ user_id: ada.id, detail: { method: 'saml' } }]);
        expect(await audits('auth.login_failed')).toEqual([]);
        // The session works.
        const session = setCookies(await login()).find((c) => c.startsWith('atlas_session='))!.split(';')[0]!;
        const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: session } });
        expect(me.statusCode).toBe(200);
        expect(JSON.parse(me.body)).toMatchObject({ email: 'ada@example.com' });
    });

    it('b) Entra claim URIs and Okta names both work with nothing configured; a configured groups attribute is the only one read', async () => {
        signedIn(
            await login({
                attributes: {
                    'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress': 'ada@example.com',
                    'http://schemas.microsoft.com/identity/claims/displayname': 'Ada (Entra)',
                    'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': ['engineering', 'atlas-admins'],
                },
            }),
        );
        expect(await testDb.selectFrom('users').select(['display_name', 'org_role']).executeTakeFirst()).toEqual({ display_name: 'Ada (Entra)', org_role: 'admin' });
        await testDb.updateTable('org_settings').set({ saml_groups_attribute: 'memberOf', saml_email_attribute: 'mail', saml_name_attribute: 'cn' }).execute();
        signedIn(await login({ attributes: { mail: 'ada@example.com', cn: 'Ada (cn)', groups: ['engineering', 'atlas-admins'], memberOf: 'other' } }));
        const ada = await testDb.selectFrom('users').select(['id', 'display_name', 'org_role']).executeTakeFirstOrThrow();
        // Display name is set at creation only; the role follows memberOf (no admin group there).
        expect(ada.org_role).toBe('member');
        expect(await testDb.selectFrom('team_members').select('team_id').where('user_id', '=', ada.id).execute()).toEqual([]);
    });

    it('b2) an email NameID stands in for a missing email attribute; no email at all is refused; an Entra overage leaves groups unknown', async () => {
        await testDb.insertInto('teams').values({ id: 'team-x', name: 'X', idp_group: 'x' }).execute();
        signedIn(await login({ nameId: 'ada@example.com', nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress', attributes: { groups: ['x'] } }));
        const ada = await testDb.selectFrom('users').select(['id', 'email']).executeTakeFirstOrThrow();
        expect(ada.email).toBe('ada@example.com');
        signedIn(
            await login({
                nameId: 'ada@example.com',
                nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
                attributes: { 'http://schemas.microsoft.com/claims/groups.link': 'https://graph/x' },
            }),
        );
        expect(await testDb.selectFrom('team_members').select('team_id').where('user_id', '=', ada.id).execute()).toEqual([{ team_id: 'team-x' }]);
        refused(await login({ nameId: 'bo-1', attributes: { displayName: 'Bo' } }));
        expect(lastReason()).toBe('the assertion carries no email');
        // The first default present decides: a non-string `email` is unknown, never a cue to read `mail`.
        refused(await login({ nameId: 'bo-1', attributes: { email: '<x:v xmlns:x="urn:x">bo@example.com</x:v>', mail: 'bo@example.com' } }));
        expect(lastReason()).toBe('the assertion carries no email');
    });

    it('c) an unsigned assertion inside a signed response is refused', async () => {
        refused(await login({ signAssertion: false, signResponse: true }));
        expect(await users()).toEqual([]);
        // Both signed is fine.
        signedIn(await login({ signResponse: true }));
    });

    it('d) XSW1–XSW8 are refused and the evil email never gets in', async () => {
        for (const n of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
            const s = await start();
            const res = await acs(idp.xsw(n, { inResponseTo: s.id, evilEmail: 'mallory@example.com' }), s.cookie);
            refused(res);
        }
        expect(await users()).toEqual([]);
        expect(await audits('auth.login_failed')).toHaveLength(8);
    });

    it('e) a comment in the NameID or the email attribute is refused, injected after or before signing', async () => {
        refused(await login({ afterSign: (x) => x.replace('>ada-1<', '>ada-1<!---->.evil<') }));
        expect(lastReason()).toBe('the response contains a forbidden XML node (type 8)');
        refused(await login({ attributes: { email: 'ada@example.com<!---->.evil.io' } }));
        refused(await login({ nameId: 'ada<!-- x -->-1' }));
        expect(await users()).toEqual([]);
    });

    it('f) a Reference URI pointing at another element (the Response, or a decoy Id) is refused', async () => {
        refused(await login({ afterSign: (x) => x.replace(/URI="#[^"]+"/, () => `URI="#${/<samlp:Response[^>]* ID="([^"]+)"/.exec(x)![1]}"`) }));
        refused(await login({ afterSign: (x) => x.replace('<samlp:Status>', `<samlp:Status><samlp:StatusDetail Id="${/<saml:Assertion[^>]* ID="([^"]+)"/.exec(x)![1]}"/>`) }));
        expect(await users()).toEqual([]);
    });

    it('g) two assertions are refused, even two copies of the signed one', async () => {
        refused(await login({ afterSign: (x) => x.replace(/<saml:Assertion[\s\S]*<\/saml:Assertion>/, (m) => m + m) }));
        expect(lastReason()).toBe('expected exactly one Assertion, found 2');
        refused(await login({ afterSign: (x) => x.replace(/<saml:Assertion[\s\S]*<\/saml:Assertion>/, '') }));
        expect(lastReason()).toBe('expected exactly one Assertion, found 0');
        refused(await login({ afterSign: (x) => x.replace(/(<saml:Assertion[^>]*) ID="[^"]+"/, '$1') }));
        expect(lastReason()).toBe('the assertion has no ID');
    });

    it('h) cert pinning: an attacker key with its own cert in KeyInfo is refused; our key with KeyInfo stripped signs in', async () => {
        refused(await login({ key: makeKeyPair('evil.example') }));
        signedIn(await login({ keyInfo: false }));
    });

    it('i) time: NotOnOrAfter 2 min ago is within skew; 4 min ago, or NotBefore 4 min ahead, is refused', async () => {
        refused(await login({ notOnOrAfter: Date.now() - 240_000 }));
        refused(await login({ notBefore: Date.now() + 240_000 }));
        expect(await users()).toEqual([]);
        signedIn(await login({ notOnOrAfter: Date.now() - 120_000 }));
    });

    it('j) a wrong audience is refused', async () => {
        refused(await login({ audience: 'https://other.example/sp' }));
    });

    it('k) a replay is refused, also on a second app instance and when posted twice at once', async () => {
        await setIdpInitiated(true);
        const once = idp.response({});
        signedIn(await acs(once));
        refused(await acs(once));
        const other = await buildApp({ logger: false });
        try {
            refused(await acs(once, undefined, other));
            const twice = idp.response({});
            const results = await Promise.all([acs(twice), acs(twice, undefined, other)]);
            expect(results.filter((r) => r.headers['location'] === '/')).toHaveLength(1);
        } finally {
            await other.close();
        }
        // SP-initiated: the request ID is used up, so the same answer twice fails.
        const s = await start();
        const sp = idp.response({ inResponseTo: s.id });
        signedIn(await acs(sp, s.cookie));
        refused(await acs(sp, s.cookie));
    });

    it('k2) the replay row lives until the latest NotOnOrAfter + 180 s, so a skewed late replay is still caught', async () => {
        await setIdpInitiated(true);
        const noa = Date.now() - 120_000;
        const late = idp.response({ notOnOrAfter: noa });
        signedIn(await acs(late));
        const row = await testDb.selectFrom('saml_assertion_ids').select('expires_at').executeTakeFirstOrThrow();
        expect(Math.abs(new Date(row.expires_at as unknown as string).getTime() - (noa + 180_000))).toBeLessThan(2000);
        refused(await acs(late));
    });

    it('l) SHA-1 (digest or rsa-sha1 signature) is refused even though it verifies', async () => {
        refused(await login({ digest: ALG.sha1 }));
        expect(lastReason()).toBe(`DigestMethod algorithm not allowed: ${ALG.sha1}`);
        refused(await login({ sigAlg: ALG.rsaSha1 }));
        expect(lastReason()).toBe(`SignatureMethod algorithm not allowed: ${ALG.rsaSha1}`);
    });

    it('F7) dsa-sha1, hmac-sha1, an unknown or missing Algorithm are refused; rsa-sha512 with sha512 signs in', async () => {
        for (const alg of [ALG.dsaSha1, ALG.hmacSha1, 'urn:x:unknown'])
            refused(await login({ afterSign: (x) => x.replace(`Algorithm="${ALG.rsaSha256}"`, `Algorithm="${alg}"`) }));
        refused(await login({ afterSign: (x) => x.replace(` Algorithm="${ALG.sha256}"`, '') }));
        expect(lastReason()).toBe('DigestMethod algorithm not allowed: (none)');
        signedIn(await login({ sigAlg: ALG.rsaSha512, digest: ALG.sha512 }));
        // rsa-sha384 / sha384 are not on the allowlist (xml-crypto 6.4.0 cannot verify them; ADR 0043),
        // so they are refused before verification with the allowlist reason.
        refused(await login({ sigAlg: ALG.rsaSha512, afterSign: (x) => x.replace(`Algorithm="${ALG.rsaSha512}"`, `Algorithm="${ALG.rsaSha384}"`) }));
        expect(lastReason()).toBe(`SignatureMethod algorithm not allowed: ${ALG.rsaSha384}`);
        refused(await login({ afterSign: (x) => x.replace(`Algorithm="${ALG.sha256}"`, `Algorithm="${ALG.sha384}"`) }));
        expect(lastReason()).toBe(`DigestMethod algorithm not allowed: ${ALG.sha384}`);
    });

    it('m) a wrong issuer signed with the real key is refused', async () => {
        refused(await login({ issuer: 'https://evil.example/idp' }));
        expect(await users()).toEqual([]);
    });

    it('n) a wrong Destination or Recipient is refused; no Destination is accepted', async () => {
        refused(await login({ destination: 'https://other.example/acs' }));
        expect(lastReason()).toBe('wrong Destination: https://other.example/acs');
        refused(await login({ recipient: 'https://other.example/acs' }));
        signedIn(await login({ destination: null }));
    });

    it('o) an InResponseTo never issued, already used, or older than 10 minutes is refused', async () => {
        refused(await acs(idp.response({ inResponseTo: '_never' }), `atlas_saml=${samlFlowSetCookie('_never').split(';')[0]!.slice('atlas_saml='.length)}`));
        const s = await start();
        await sql`UPDATE saml_requests SET created_at = now() - interval '11 minutes'`.execute(testDb);
        refused(await acs(idp.response({ inResponseTo: s.id }), s.cookie));
        expect(await users()).toEqual([]);
    });

    it('p) IdP-initiated: off refuses; on signs in and ignores a foreign RelayState; a replay is still refused', async () => {
        const unsolicited = idp.response({});
        refused(await acs(unsolicited));
        expect(lastReason()).toBe('an unsolicited response while IdP-initiated login is off');
        await setIdpInitiated(true);
        const fresh = idp.response({});
        const res = await acs(fresh);
        signedIn(res);
        expect(res.headers['location']).toBe('/');
        refused(await acs(fresh));
    });

    it('q) a transient NameID and a DOCTYPE are refused', async () => {
        refused(await login({ nameIdFormat: TRANSIENT }));
        expect(lastReason()).toBe('a transient NameID cannot identify a person');
        refused(await login({ afterSign: (x) => `<!DOCTYPE x>${x}` }));
        expect(await users()).toEqual([]);
    });

    it('r) rotation: with two certs either signs in; the old one removed is refused', async () => {
        const next = makeSamlIdp({ cn: 'next.idp.test' });
        await testDb.updateTable('org_settings').set({ saml_idp_certs: [idp.certPem, next.certPem] }).execute();
        signedIn(await login());
        signedIn(await login({ key: next.pair }));
        await testDb.updateTable('org_settings').set({ saml_idp_certs: [next.certPem] }).execute();
        refused(await login());
        signedIn(await login({ key: next.pair }));
    });

    it('s) an EncryptedAssertion is refused', async () => {
        refused(await login({ afterSign: (x) => x.replace('</samlp:Status>', '</samlp:Status><saml:EncryptedAssertion/>') }));
        expect(lastReason()).toBe('encrypted assertions are not supported');
    });

    it('t) a failed login writes auth.login_failed { method: saml } and logs the reason, never the response', async () => {
        const bad = idp.response({ audience: 'https://other.example/sp' });
        const s = await start();
        refused(await acs(idp.response({ inResponseTo: s.id, audience: 'https://other.example/sp' }), s.cookie));
        expect(await audits('auth.login_failed')).toEqual([{ user_id: null, detail: { method: 'saml' } }]);
        expect(lastReason()).not.toBe('');
        expect(logs.join('\n')).not.toContain(bad.b64.slice(0, 40));
        expect(logs.join('\n')).not.toContain('SAMLResponse');
    });

    it('u) /start redirects to the IdP Redirect URL with an AuthnRequest whose ID is stored', async () => {
        const s = await start();
        expect(s.location.startsWith(`${idp.ssoUrl}?SAMLRequest=`)).toBe(true);
        const req = readAuthnRequest(s.location);
        expect(req.acs).toBe(SP_ACS);
        expect(req.destination).toBe(idp.ssoUrl);
        expect(req.issuer).toBe('http://localhost:4000/api/auth/saml/metadata');
        expect(req.id).toMatch(/^_[0-9a-f]{40}$/);
        expect(new URL(s.location).searchParams.get('RelayState')).toBeNull();
        expect(await testDb.selectFrom('saml_requests').select('id').execute()).toEqual([{ id: req.id }]);
        expect(s.cookie).toBe(samlFlowSetCookie(req.id).split(';')[0]);
    });

    it('v) /saml/start while OIDC is active, and /oidc/start while SAML is active, land on sso_failed', async () => {
        const oidc = await app.inject({ method: 'GET', url: '/api/auth/oidc/start' });
        expect(oidc.headers['location']).toBe('/login?error=sso_failed');
        await testDb.updateTable('org_settings').set({ sso_protocol: 'oidc' }).execute();
        const saml = await app.inject({ method: 'GET', url: '/api/auth/saml/start' });
        expect(saml.statusCode).toBe(302);
        expect(saml.headers['location']).toBe('/login?error=sso_failed');
        expect(saml.headers['set-cookie']).toBeUndefined();
        // SAML chosen but no IdP stored yet.
        await testDb.updateTable('org_settings').set({ sso_protocol: 'saml', saml_idp_certs: [] }).execute();
        expect((await app.inject({ method: 'GET', url: '/api/auth/saml/start' })).headers['location']).toBe('/login?error=sso_failed');
    });

    it('w) GET /api/auth/saml/metadata is public and serves SP metadata', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/auth/saml/metadata' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('application/samlmetadata+xml');
        expect(res.body).toContain('entityID="http://localhost:4000/api/auth/saml/metadata"');
    });
});

describe('SAML hardening (F5–F8, M1, M2)', () => {
    it('F5: with OIDC active, a validly signed response for a stored SAML IdP is refused and the SAML tables are untouched', async () => {
        await testDb.insertInto('saml_requests').values({ id: '_pending', value: 'x' }).execute();
        await testDb.updateTable('org_settings').set({ sso_protocol: 'oidc' }).execute();
        const cookie = samlFlowSetCookie('_pending').split(';')[0]!;
        refused(await acs(idp.response({ inResponseTo: '_pending' }), cookie));
        expect(await testDb.selectFrom('saml_requests').select('id').execute()).toEqual([{ id: '_pending' }]);
        expect(await testDb.selectFrom('saml_assertion_ids').select('key').execute()).toEqual([]);
        expect(lastReason()).toBe('SAML is not the active single sign-on protocol');
    });

    it('F6: a missing, foreign or tampered flow cookie is refused and the request ID is not consumed; success clears the cookie', async () => {
        const s = await start();
        const resp = idp.response({ inResponseTo: s.id });
        const other = await start();
        for (const cookie of [undefined, other.cookie, `${s.cookie.slice(0, -2)}xx`]) {
            refused(await acs(resp, cookie));
            expect(lastReason()).toBe('the login was not started in this browser');
        }
        expect((await testDb.selectFrom('saml_requests').select('id').where('id', '=', s.id).execute()).length).toBe(1);
        const ok = await acs(resp, s.cookie);
        signedIn(ok);
        expect(setCookies(ok)).toContain('atlas_saml=; HttpOnly; Secure; SameSite=None; Path=/api/auth/saml/acs; Max-Age=0');
        expect((await testDb.selectFrom('saml_requests').select('id').where('id', '=', s.id).execute()).length).toBe(0);
    });

    it('F8: a late bearer confirmation for our ACS is refused even if another, timely one names another Recipient', async () => {
        const now = Date.now();
        refused(
            await login({
                confirmations: [
                    { recipient: SP_ACS, notOnOrAfter: now - 240_000 },
                    { recipient: 'https://other.example/acs', notOnOrAfter: now + 300_000 },
                ],
            }),
        );
        // A non-bearer method or a confirmation not yet valid does not count either.
        refused(await login({ confirmations: [{ method: 'urn:oasis:names:tc:SAML:2.0:cm:holder-of-key' }] }));
        refused(await login({ confirmations: [{ notBefore: now + 240_000 }] }));
        signedIn(await login({ confirmations: [{ notBefore: now - 1000 }] }));
    });

    it('F8: a confirmation answering another request than the Response is refused; IdP-initiated with an InResponseTo in the confirmation too', async () => {
        refused(await login({ confirmations: [{ inResponseTo: '_another' }] }));
        await setIdpInitiated(true);
        refused(await acs(idp.response({ confirmations: [{ inResponseTo: '_another' }] })));
        // A captured IdP-initiated assertion behind a forged Response InResponseTo.
        const s = await start();
        const captured = idp.response({});
        // The Response is unsigned, so its InResponseTo is the poster's to choose: with IdP-initiated
        // login on, a fresh assertion with no InResponseTo of its own signs in either way (it could be
        // posted unsolicited). What binds a login to a request is the confirmation, refused above.
        const forged = Buffer.from(captured.xml.replace(/(<samlp:Response[^>]*?) Version=/, `$1 InResponseTo="${s.id}" Version=`)).toString('base64');
        signedIn(await acs(forged, s.cookie));
        expect(await users()).toEqual([{ email: 'ada@example.com', saml_subject: 'https://idp.test/saml ada-1' }]);
    });

    it('XML: a declaration is accepted; a PI, CDATA or text outside the root is refused', async () => {
        signedIn(await login({ afterSign: (x) => `<?xml version="1.0" encoding="UTF-8"?>\n${x}` }));
        refused(await login({ afterSign: (x) => `<?xml version="1.0"?><?evil x?>${x}` }));
        expect(lastReason()).toBe('the response contains a forbidden XML node (type 7)');
        refused(await login({ afterSign: (x) => x.replace('<samlp:Status>', '<samlp:Status><![CDATA[x]]>') }));
        expect(lastReason()).toBe('the response contains a forbidden XML node (type 4)');
        refused(await login({ afterSign: (x) => `${x}junk` }));
        refused(await login({ afterSign: (x) => x.replace(/^<samlp:Response/, '<samlp:Response').replace('</samlp:Response>', '</samlp:Response><x/>') }));
        // Not XML, and a root that is not a Response.
        refused(await acs(Buffer.from('<<<').toString('base64')));
        expect(lastReason()).toBe('the response is not well-formed XML');
        refused(await acs(Buffer.from(idp.assertionXml().xml).toString('base64')));
        expect(lastReason()).toBe('the root is not a SAML protocol Response');
    });

    it('a post with no SAMLResponse is refused', async () => {
        refused(await app.inject({ method: 'POST', url: '/api/auth/saml/acs', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'RelayState=x' }));
        expect(lastReason()).toBe('no SAMLResponse');
        refused(await app.inject({ method: 'POST', url: '/api/auth/saml/acs' }));
    });

    it('M1: a non-SsoLoginError inside verify still writes one auth.login_failed and lands on sso_failed', async () => {
        boom.next = new TypeError('cannot read x of undefined');
        refused(await login());
        expect(await audits('auth.login_failed')).toEqual([{ user_id: null, detail: { method: 'saml' } }]);
        expect(lastReason()).toBe('cannot read x of undefined');
        // A thrown non-Error is logged as its string.
        boom.next = 'plain string' as never;
        refused(await login());
        expect(lastReason()).toBe('plain string');
        // A refusal the login page has copy for keeps its code.
        refused(await login({ attributes: { email: 'ada@evil.io' } }), 'domain_not_allowed');
    });

    it('M2: junk posted while OIDC is active, or with SAML chosen but no IdP, writes no audit row; with SAML configured it writes one', async () => {
        const junk = Buffer.from('junk').toString('base64');
        await testDb.updateTable('org_settings').set({ sso_protocol: 'oidc' }).execute();
        refused(await acs(junk));
        await testDb.updateTable('org_settings').set({ sso_protocol: 'saml', saml_idp_entity_id: null }).execute();
        refused(await acs(junk));
        expect(lastReason()).toBe('SAML is not configured');
        expect(await audits('auth.login_failed')).toEqual([]);
        await testDb.updateTable('org_settings').set({ saml_idp_entity_id: idp.entityId }).execute();
        refused(await acs(junk));
        expect(await audits('auth.login_failed')).toHaveLength(1);
    });
});
