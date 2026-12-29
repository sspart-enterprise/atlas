// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomBytes } from 'node:crypto';
import { SAML, ValidateInResponseTo, type Profile } from '@node-saml/node-saml';
import { DOMParser } from '@xmldom/xmldom';
import { db } from '../db/kysely-client.js';
import { writeAudit } from './audit.js';
import { PgSamlCache, SAML_REQUEST_TTL_MS, samlFlowCookieMatches } from './saml-cache.js';
import { acsUrl, spEntityId } from './saml-metadata.js';
import { createSession } from './sessions.js';
import { refreshStreamScopes } from './sse-streams.js';
import { provisionSsoUser, SsoLoginError, type ISsoIdentity } from './sso-provision.js';
import type { UserRow } from './users.js';

// SAML 2.0 Web SSO, SP side (ADR 0043). node-saml verifies the signature
// against the stored IdP certificates only, and checks issuer, audience, time
// and InResponseTo; Atlas refuses what 5.2.0 only logs or allows (see
// `assertSafeSamlXml` and `assertBearerToUs`) before and after it runs.

const PROTOCOL_NS = 'urn:oasis:names:tc:SAML:2.0:protocol';
const ASSERTION_NS = 'urn:oasis:names:tc:SAML:2.0:assertion';
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';
const TRANSIENT = 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient';
const EMAIL_FORMAT = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';
const SKEW_MS = 180_000;

// F7: an allowlist, so SHA-1 and anything else xml-crypto would accept is refused before verification.
// No SHA-384: xml-crypto 6.4.0 cannot verify rsa-sha384 or sha384, so advertising them would mislead (ADR 0043).
const SIGNATURE_ALGS = new Set([
    'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
]);
const DIGEST_ALGS = new Set([
    'http://www.w3.org/2001/04/xmlenc#sha256',
    'http://www.w3.org/2001/04/xmlenc#sha512',
]);

const EMAIL_ATTRS = ['email', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress', 'mail', 'urn:oid:0.9.2342.19200300.100.1.3'];
const NAME_ATTRS = ['displayName', 'http://schemas.microsoft.com/identity/claims/displayname', 'name'];
const GROUP_ATTRS = ['groups', 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups'];

const fail = (reason: string) => new SsoLoginError('sso_failed', reason);

async function orgSaml() {
    return db
        .selectFrom('org_settings')
        .select([
            'sso_protocol',
            'saml_idp_entity_id',
            'saml_idp_sso_url',
            'saml_idp_certs',
            'saml_email_attribute',
            'saml_name_attribute',
            'saml_groups_attribute',
            'saml_idp_initiated',
            'oidc_allowed_domains',
            'oidc_admin_group',
        ])
        .where('id', '=', 1)
        .executeTakeFirstOrThrow();
}

type SamlOrg = Awaited<ReturnType<typeof orgSaml>> & { saml_idp_entity_id: string; saml_idp_sso_url: string };

/** F5 / decision 9: SAML is the active protocol and an IdP is stored, else nothing SAML runs. */
async function activeSamlOrg(): Promise<SamlOrg> {
    const o = await orgSaml();
    if (o.sso_protocol !== 'saml') throw fail('SAML is not the active single sign-on protocol');
    const { saml_idp_entity_id: entityId, saml_idp_sso_url: ssoUrl } = o;
    if (!entityId || !ssoUrl || o.saml_idp_certs.length === 0) throw fail('SAML is not configured');
    return { ...o, saml_idp_entity_id: entityId, saml_idp_sso_url: ssoUrl };
}

// Built per call (ADR 0041): the IdP settings can change on another replica at any time.
function samlFor(o: SamlOrg, requestId?: string): SAML {
    return new SAML({
        callbackUrl: acsUrl(),
        entryPoint: o.saml_idp_sso_url,
        issuer: spEntityId(),
        audience: spEntityId(),
        idpIssuer: o.saml_idp_entity_id,
        idpCert: o.saml_idp_certs,
        wantAssertionsSigned: true,
        wantAuthnResponseSigned: false,
        // Also sets the replay row's expiry: the library saves each assertion ID
        // until its latest NotOnOrAfter + this skew, so a skewed late replay is caught.
        acceptedClockSkewMs: SKEW_MS,
        validateInResponseTo: o.saml_idp_initiated ? ValidateInResponseTo.ifPresent : ValidateInResponseTo.always,
        rejectReplayedAssertions: true,
        requestIdExpirationPeriodMs: SAML_REQUEST_TTL_MS,
        cacheProvider: new PgSamlCache(),
        identifierFormat: null,
        disableRequestedAuthnContext: true,
        ...(requestId ? { generateUniqueId: () => requestId } : {}),
    });
}

/** The IdP redirect URL, and the request ID the F6 flow cookie binds to this browser. */
export async function startSamlLogin(): Promise<{ url: string; requestId: string }> {
    const o = await activeSamlOrg();
    // An xs:ID must not start with a digit.
    const requestId = `_${randomBytes(20).toString('hex')}`;
    // No RelayState (decision 3): the ACS always lands on `/`.
    const url = await samlFor(o, requestId).getAuthorizeUrlAsync('', {});
    return { url, requestId };
}

function parseStrict(xml: string): Document {
    const reject = (m: string) => {
        throw new Error(m);
    };
    try {
        return new DOMParser({ errorHandler: { warning: reject, error: reject, fatalError: reject } }).parseFromString(xml, 'text/xml') as unknown as Document;
    } catch {
        throw fail('the response is not well-formed XML');
    }
}

const elementChildren = (el: Element, ns: string, name: string): Element[] =>
    Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).namespaceURI === ns && (n as Element).localName === name);

/**
 * Runs on the posted response before the library, only to refuse. Returns the
 * Response's InResponseTo and the one Assertion's ID, for the checks after it.
 */
function assertSafeSamlXml(xml: string): { inResponseTo: string | null; assertionId: string } {
    const doc = parseStrict(xml);
    // Comments (NameID truncation through c14n), PIs, CDATA, DOCTYPE and entities
    // (XXE) are refused anywhere. xmldom keeps the XML declaration as a PI named
    // `xml`; it is allowed only as the document's first node.
    const stack: Node[] = Array.from(doc.childNodes);
    while (stack.length > 0) {
        const n = stack.pop() as Node;
        if (n.nodeType === 7 && n.nodeName === 'xml' && n === doc.firstChild) continue;
        if ([4, 5, 6, 7, 8, 10].includes(n.nodeType)) throw fail(`the response contains a forbidden XML node (type ${n.nodeType})`);
        if (n.nodeType === 3 && n.parentNode === doc && (n.nodeValue ?? '').trim() !== '') throw fail('the response has text outside its root');
        stack.push(...Array.from(n.childNodes ?? []));
    }
    const root = doc.documentElement;
    if (!root || root.namespaceURI !== PROTOCOL_NS || root.localName !== 'Response') throw fail('the root is not a SAML protocol Response');
    if (root.getElementsByTagNameNS('*', 'EncryptedAssertion').length > 0) throw fail('encrypted assertions are not supported');
    // XSW: exactly one Assertion in the whole document (in any namespace), and
    // it is a direct child of the Response, so a hidden one cannot be read.
    const all = root.getElementsByTagNameNS('*', 'Assertion');
    const direct = elementChildren(root, ASSERTION_NS, 'Assertion');
    if (all.length !== 1 || direct.length !== 1 || all[0] !== direct[0]) throw fail(`expected exactly one Assertion, found ${all.length}`);
    const assertionId = direct[0]?.getAttribute('ID') ?? '';
    if (!assertionId) throw fail('the assertion has no ID');
    for (const name of ['SignatureMethod', 'DigestMethod'] as const) {
        const allowed = name === 'SignatureMethod' ? SIGNATURE_ALGS : DIGEST_ALGS;
        for (const el of Array.from(root.getElementsByTagNameNS('*', name))) {
            const alg = el.getAttribute('Algorithm') ?? '';
            if (!allowed.has(alg)) throw fail(`${name} algorithm not allowed: ${alg || '(none)'}`);
        }
    }
    const destination = root.getAttribute('Destination');
    if (root.hasAttribute('Destination') && destination !== acsUrl()) throw fail(`wrong Destination: ${destination}`);
    return { inResponseTo: root.getAttribute('InResponseTo') || null, assertionId };
}

/**
 * On the verified assertion: it is the Assertion that was posted (the signed
 * element is the one read), and at least one bearer SubjectConfirmation is
 * addressed to our ACS, is timely, and answers the same request as the
 * Response (F8). Recipient is an exact string compare, so the IdP's Reply URL
 * must be the ACS URL exactly.
 */
function assertBearerToUs(assertionXml: string, posted: { inResponseTo: string | null; assertionId: string }): void {
    const assertion = parseStrict(assertionXml).documentElement;
    if (!assertion || assertion.namespaceURI !== ASSERTION_NS || assertion.localName !== 'Assertion') throw fail('the verified data is not an Assertion');
    if (assertion.getAttribute('ID') !== posted.assertionId) throw fail('the verified assertion is not the posted one');
    const now = Date.now();
    const ok = elementChildren(assertion, ASSERTION_NS, 'Subject')
        .flatMap((s) => elementChildren(s, ASSERTION_NS, 'SubjectConfirmation'))
        .filter((sc) => sc.getAttribute('Method') === BEARER)
        .flatMap((sc) => elementChildren(sc, ASSERTION_NS, 'SubjectConfirmationData'))
        .some((d) => {
            const notOnOrAfter = Date.parse(d.getAttribute('NotOnOrAfter') ?? '');
            const notBefore = Date.parse(d.getAttribute('NotBefore') ?? '');
            const answers = d.getAttribute('InResponseTo') || null;
            return (
                d.getAttribute('Recipient') === acsUrl() &&
                notOnOrAfter > now - SKEW_MS &&
                (!d.hasAttribute('NotBefore') || notBefore <= now + SKEW_MS) &&
                (answers === null || answers === posted.inResponseTo)
            );
        });
    if (!ok) throw fail('no timely bearer SubjectConfirmation for this ACS and request');
}

/** One attribute's value(s) as strings, or null when absent or not all strings. */
function attrStrings(attrs: Record<string, unknown>, name: string): string[] | null {
    if (!Object.prototype.hasOwnProperty.call(attrs, name)) return null;
    const v = attrs[name];
    if (typeof v === 'string') return [v];
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;
}

/** The configured attribute, or the first present of the defaults (decision 7). */
function pick(attrs: Record<string, unknown>, configured: string | null, defaults: string[]): string[] | null {
    for (const name of configured ? [configured] : defaults) {
        const v = attrStrings(attrs, name);
        if (v) return v;
        // The first default present decides: a non-string value there is unknown, not a cue to read the next.
        if (configured === null && Object.prototype.hasOwnProperty.call(attrs, name)) return null;
    }
    return null;
}

/** Decisions 6 and 7. Read only from the verified profile, never the posted document. */
function identityFrom(profile: Profile, o: SamlOrg): ISsoIdentity {
    if (profile.issuer !== o.saml_idp_entity_id) throw fail('the assertion is from another issuer');
    if (!profile.nameID) throw fail('the assertion has no NameID');
    if (profile.nameIDFormat === TRANSIENT) throw fail('a transient NameID cannot identify a person');
    // `profile.attributes`, not top-level profile keys, so an attribute named
    // `issuer` or `nameID` cannot shadow the library's fields.
    const raw = profile['attributes'];
    const attrs: Record<string, unknown> = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const email =
        pick(attrs, o.saml_email_attribute, EMAIL_ATTRS)?.[0] ??
        (profile.nameIDFormat === EMAIL_FORMAT ? profile.nameID : undefined);
    if (!email) throw fail('the assertion carries no email');
    const groupsConfigured = o.saml_groups_attribute;
    // Entra's overage claim means "too many groups to list": unknown, never "none".
    const overage = !groupsConfigured && Object.prototype.hasOwnProperty.call(attrs, 'http://schemas.microsoft.com/claims/groups.link');
    return {
        protocol: 'saml',
        subject: `${o.saml_idp_entity_id} ${profile.nameID}`,
        email,
        name: pick(attrs, o.saml_name_attribute, NAME_ATTRS)?.[0] ?? null,
        groups: overage ? null : pick(attrs, groupsConfigured, GROUP_ATTRS),
    };
}

async function verify(
    o: SamlOrg,
    body: Record<string, string>,
    flowCookie: string | null,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ user: UserRow; session: { token: string; expires_at: Date } }> {
    const SAMLResponse = body['SAMLResponse'];
    if (typeof SAMLResponse !== 'string' || SAMLResponse === '') throw fail('no SAMLResponse');
    // Decoded exactly as the library decodes it, so both read the same bytes.
    const posted = assertSafeSamlXml(Buffer.from(SAMLResponse, 'base64').toString('utf8'));
    // F6: an answer to an SP-initiated request is accepted only in the browser that started it.
    if (posted.inResponseTo !== null) {
        if (!samlFlowCookieMatches(flowCookie ?? undefined, posted.inResponseTo)) throw fail('the login was not started in this browser');
    } else if (!o.saml_idp_initiated) {
        throw fail('an unsolicited response while IdP-initiated login is off');
    }
    let profile: Profile | null;
    try {
        ({ profile } = await samlFor(o).validatePostResponseAsync({ SAMLResponse }));
    } catch (err) {
        throw fail(err instanceof Error ? err.message : String(err));
    }
    if (!profile) throw fail('the response carries no login');
    // F9: optional in the 5.2.0 types; without it there is nothing verified to read.
    if (typeof profile.getAssertionXml !== 'function') throw fail('no verified assertion');
    assertBearerToUs(profile.getAssertionXml(), posted);
    const { user, teamsChanged } = await provisionSsoUser(identityFrom(profile, o), {
        adminGroup: o.oidc_admin_group,
        allowedDomains: o.oidc_allowed_domains,
    });
    if (teamsChanged) await refreshStreamScopes(user.id);
    await writeAudit({ user_id: user.id, action: 'auth.login', detail: { method: 'saml' }, ip: meta.ip });
    return { user, session: await createSession(user.id, meta) };
}

export async function finishSamlLogin(
    body: Record<string, string>,
    flowCookie: string | null,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ user: UserRow; session: { token: string; expires_at: Date } }> {
    // F5: before the library runs, so a stored-but-inactive IdP can sign no one in.
    // Outside the audit (M2): junk POSTed to the ACS of an install without SAML writes no row.
    const o = await activeSamlOrg();
    try {
        return await verify(o, body, flowCookie, meta);
    } catch (err) {
        // Every failure is audited (ADR 0043 decision 11), with no reason or response
        // content in the row: the reason goes to the log only.
        await writeAudit({ user_id: null, action: 'auth.login_failed', detail: { method: 'saml' }, ip: meta.ip });
        throw err;
    }
}
