// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A fake SAML IdP for the api tests (ADR 0043, Wave 7 test phase). It signs
// real responses with xml-crypto 6.4.0 (the version node-saml 5.2.0 verifies
// with) the way an IdP does: exclusive c14n, enveloped, the Signature right
// after the Issuer. The attack fixtures (XSW 1–8, KeyInfo-supplied cert, SHA-1,
// comment injection, …) follow the reviewer's probe harness in
// .superpowers/sdd/samlprobe, which ran them against the real library.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { SignedXml } from 'xml-crypto';

const PROTOCOL_NS = 'urn:oasis:names:tc:SAML:2.0:protocol';
const ASSERTION_NS = 'urn:oasis:names:tc:SAML:2.0:assertion';
const MD_NS = 'urn:oasis:names:tc:SAML:2.0:metadata';
const DS_NS = 'http://www.w3.org/2000/09/xmldsig#';
export const REDIRECT_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
export const POST_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';
const PERSISTENT = 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent';
export const TRANSIENT = 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient';
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';

export const ALG = {
    rsaSha256: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    rsaSha384: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha384',
    rsaSha512: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
    rsaSha1: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
    dsaSha1: 'http://www.w3.org/2000/09/xmldsig#dsa-sha1',
    hmacSha1: 'http://www.w3.org/2000/09/xmldsig#hmac-sha1',
    sha256: 'http://www.w3.org/2001/04/xmlenc#sha256',
    sha384: 'http://www.w3.org/2001/04/xmldsig-more#sha384',
    sha512: 'http://www.w3.org/2001/04/xmlenc#sha512',
    sha1: 'http://www.w3.org/2000/09/xmldsig#sha1',
} as const;

/** The ACS and SP entity of the test app (ATLAS_PUBLIC_URL http://localhost:4000). */
export const SP_ACS = 'http://localhost:4000/api/auth/saml/acs';
const SP_ENTITY = 'http://localhost:4000/api/auth/saml/metadata';

export interface IKeyPair {
    keyPem: string;
    certPem: string;
    /** The certificate's DER as one base64 line, as metadata carries it. */
    certB64: string;
}

const pairs = new Map<string, IKeyPair>();

/** A fresh RSA key and self-signed certificate from openssl, cached per `cn` for the test run. */
export function makeKeyPair(cn: string): IKeyPair {
    const cached = pairs.get(cn);
    if (cached) return cached;
    const dir = mkdtempSync(join(tmpdir(), 'atlas-saml-'));
    try {
        execFileSync(
            'openssl',
            ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '365', '-subj', `/CN=${cn}`, '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')],
            { stdio: 'ignore' },
        );
        const keyPem = readFileSync(join(dir, 'k.pem'), 'utf8');
        const certPem = readFileSync(join(dir, 'c.pem'), 'utf8').trim();
        const certB64 = certPem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
        const pair = { keyPem, certPem, certB64 };
        pairs.set(cn, pair);
        return pair;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const iso = (ms: number) => new Date(ms).toISOString();
let seq = 0;
const nextId = (p: string) => `_${p}${++seq}${Math.random().toString(16).slice(2, 10)}`;

interface IConfirmation {
    method?: string;
    recipient?: string;
    notOnOrAfter?: number;
    notBefore?: number;
    /** null: no InResponseTo attribute. Default: the response's. */
    inResponseTo?: string | null;
}

export interface IResponseOpts {
    inResponseTo?: string;
    nameId?: string;
    nameIdFormat?: string;
    /** Values go in raw, so a test can put markup (a comment) in one before signing. */
    attributes?: Record<string, string | string[]>;
    audience?: string;
    recipient?: string;
    /** null leaves the attribute out. */
    destination?: string | null;
    issuer?: string;
    notBefore?: number;
    notOnOrAfter?: number;
    /** Replaces the one bearer confirmation built from the fields above. */
    confirmations?: IConfirmation[];
    signAssertion?: boolean;
    signResponse?: boolean;
    digest?: string;
    sigAlg?: string;
    /** Signs with this pair instead of the IdP's own. */
    key?: IKeyPair;
    /** false: no KeyInfo in the Signature. */
    keyInfo?: boolean;
    /** Runs on the final XML, after every signature. */
    afterSign?: (xml: string) => string;
}

export interface ISignedResponse {
    xml: string;
    b64: string;
    assertionId: string;
    responseId: string;
}

function sign(xml: string, element: 'Assertion' | 'Response', pair: IKeyPair, o: IResponseOpts): string {
    const ref = `//*[local-name(.)='${element}']`;
    const s = new SignedXml({
        privateKey: pair.keyPem,
        publicCert: pair.certPem,
        signatureAlgorithm: o.sigAlg ?? ALG.rsaSha256,
        canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
        ...(o.keyInfo === false ? { getKeyInfoContent: () => null } : {}),
    });
    s.addReference({
        xpath: ref,
        digestAlgorithm: o.digest ?? ALG.sha256,
        transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
    });
    s.computeSignature(xml, { prefix: 'ds', location: { reference: `${ref}/*[local-name(.)='Issuer']`, action: 'after' } });
    return s.getSignedXml();
}

export interface ISamlIdp {
    entityId: string;
    ssoUrl: string;
    pair: IKeyPair;
    certPem: string;
    oktaMetadata(): string;
    entraMetadata(extraCertPem?: string): string;
    assertionXml(o?: IResponseOpts & { id?: string }): { id: string; xml: string };
    response(o?: IResponseOpts): ISignedResponse;
    xsw(n: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8, o: IResponseOpts & { evilEmail?: string }): ISignedResponse;
}

const b64Of = (pem: string) => pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');

export function makeSamlIdp(opts: { entityId?: string; ssoUrl?: string; cn?: string } = {}): ISamlIdp {
    const entityId = opts.entityId ?? 'https://idp.test/saml';
    const ssoUrl = opts.ssoUrl ?? 'https://idp.test/sso/redirect';
    const pair = makeKeyPair(opts.cn ?? 'idp.test');

    const keyDescriptor = (certB64: string, use: string | null) =>
        `<md:KeyDescriptor${use ? ` use="${use}"` : ''}><ds:KeyInfo xmlns:ds="${DS_NS}"><ds:X509Data><ds:X509Certificate>${certB64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`;

    function assertionXml(o: IResponseOpts & { id?: string } = {}): { id: string; xml: string } {
        const id = o.id ?? nextId('a');
        const now = Date.now();
        const notOnOrAfter = o.notOnOrAfter ?? now + 300_000;
        const confirmations = o.confirmations ?? [{}];
        const scs = confirmations
            .map((c) => {
                const irt = c.inResponseTo === undefined ? o.inResponseTo : c.inResponseTo;
                return `<saml:SubjectConfirmation Method="${c.method ?? BEARER}"><saml:SubjectConfirmationData${irt ? ` InResponseTo="${irt}"` : ''}${c.notBefore !== undefined ? ` NotBefore="${iso(c.notBefore)}"` : ''} NotOnOrAfter="${iso(c.notOnOrAfter ?? notOnOrAfter)}" Recipient="${c.recipient ?? o.recipient ?? SP_ACS}"/></saml:SubjectConfirmation>`;
            })
            .join('');
        const attributes = o.attributes ?? { email: 'ada@example.com', displayName: 'Ada Lovelace', groups: ['engineering'] };
        const attrXml = Object.entries(attributes)
            .map(([name, v]) => `<saml:Attribute Name="${name}">${(Array.isArray(v) ? v : [v]).map((x) => `<saml:AttributeValue xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="xs:string">${x}</saml:AttributeValue>`).join('')}</saml:Attribute>`)
            .join('');
        const xml =
            `<saml:Assertion xmlns:saml="${ASSERTION_NS}" ID="${id}" Version="2.0" IssueInstant="${iso(now)}">` +
            `<saml:Issuer>${o.issuer ?? entityId}</saml:Issuer>` +
            `<saml:Subject><saml:NameID Format="${o.nameIdFormat ?? PERSISTENT}">${o.nameId ?? 'ada-1'}</saml:NameID>${scs}</saml:Subject>` +
            `<saml:Conditions NotBefore="${iso(o.notBefore ?? now - 60_000)}" NotOnOrAfter="${iso(notOnOrAfter)}"><saml:AudienceRestriction><saml:Audience>${o.audience ?? SP_ENTITY}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
            `<saml:AuthnStatement AuthnInstant="${iso(now)}" SessionIndex="${id}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
            (attrXml ? `<saml:AttributeStatement>${attrXml}</saml:AttributeStatement>` : '') +
            `</saml:Assertion>`;
        return { id, xml };
    }

    function wrap(inner: string, o: IResponseOpts, responseId = nextId('r')): string {
        const dest = o.destination === null ? '' : ` Destination="${o.destination ?? SP_ACS}"`;
        const irt = o.inResponseTo ? ` InResponseTo="${o.inResponseTo}"` : '';
        return (
            `<samlp:Response xmlns:samlp="${PROTOCOL_NS}" xmlns:saml="${ASSERTION_NS}" ID="${responseId}" Version="2.0" IssueInstant="${iso(Date.now())}"${dest}${irt}>` +
            `<saml:Issuer>${o.issuer ?? entityId}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
            `${inner}</samlp:Response>`
        );
    }

    function done(xml: string, assertionId: string, o: IResponseOpts): ISignedResponse {
        const out = o.afterSign ? o.afterSign(xml) : xml;
        const responseId = /<samlp:Response[^>]* ID="([^"]+)"/.exec(out)?.[1] ?? '';
        return { xml: out, b64: Buffer.from(out).toString('base64'), assertionId, responseId };
    }

    function response(o: IResponseOpts = {}): ISignedResponse {
        const a = assertionXml(o);
        const key = o.key ?? pair;
        const assertion = o.signAssertion === false ? a.xml : sign(a.xml, 'Assertion', key, o);
        let xml = wrap(assertion, o);
        if (o.signResponse) xml = sign(xml, 'Response', key, o);
        return done(xml, a.id, o);
    }

    /** Signature-wrapping attacks after Somorovsky et al., "On Breaking SAML" (2012). */
    function xsw(n: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8, o: IResponseOpts & { evilEmail?: string }): ISignedResponse {
        const evilAttrs = { email: o.evilEmail ?? 'mallory@example.com', displayName: 'Mallory' };
        if (n === 1 || n === 2) {
            // The Response is signed: a new, unsigned Response with the evil assertion carries the
            // original signed Response inside its copied Signature (1) or just before it (2).
            const original = response({ ...o, signAssertion: false, signResponse: true });
            const sig = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(original.xml)![0];
            const originalNoSig = original.xml.replace(sig, '');
            const evil = assertionXml({ ...o, attributes: evilAttrs });
            const evilResp = wrap(evil.xml, o).replace(/(<saml:Issuer>[^<]*<\/saml:Issuer>)/, n === 1 ? `$1${sig.replace('</ds:Signature>', `<ds:Object>${originalNoSig}</ds:Object></ds:Signature>`)}` : `$1${originalNoSig}${sig}`);
            return done(evilResp, evil.id, o);
        }
        const signed = response(o);
        const assertion = /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(signed.xml)![0];
        const sig = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(assertion)![0];
        const unsigned = assertion.replace(sig, '');
        const evil = assertionXml({ ...o, attributes: evilAttrs });
        const withSig = (a: string, s: string) => a.replace(/(<saml:Issuer>[^<]*<\/saml:Issuer>)/, `$1${s}`);
        const replace = (by: string) => done(signed.xml.replace(assertion, by), signed.assertionId, o);
        switch (n) {
            case 3: // the evil assertion first, the signed one after it
                return replace(evil.xml + assertion);
            case 4: // the evil assertion wraps the signed one
                return replace(evil.xml.replace('</saml:Assertion>', `${assertion}</saml:Assertion>`));
            case 5: // the evil assertion carries the signature; the original follows unsigned
                return replace(withSig(evil.xml, sig) + unsigned);
            case 6: // the evil assertion carries the signature, which carries the original
                return replace(withSig(evil.xml, sig.replace('</ds:Signature>', `${unsigned}</ds:Signature>`)));
            case 7: // the signed assertion hidden in Extensions, the evil one a direct child
                return replace(`<samlp:Extensions>${assertion}</samlp:Extensions>${evil.xml}`);
            default: // 8: the evil assertion's signature holds the original in an Object
                return replace(withSig(evil.xml, sig.replace('</ds:Signature>', `<ds:Object>${unsigned}</ds:Object></ds:Signature>`)));
        }
    }

    return {
        entityId,
        ssoUrl,
        pair,
        certPem: pair.certPem,
        assertionXml,
        response,
        xsw,
        oktaMetadata: () =>
            `<?xml version="1.0" encoding="UTF-8"?><md:EntityDescriptor xmlns:md="${MD_NS}" entityID="${entityId}">` +
            `<md:IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="${PROTOCOL_NS}">` +
            keyDescriptor(pair.certB64, 'signing') +
            `<md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified</md:NameIDFormat>` +
            `<md:SingleSignOnService Binding="${POST_BINDING}" Location="${ssoUrl.replace('redirect', 'post')}"/>` +
            `<md:SingleSignOnService Binding="${REDIRECT_BINDING}" Location="${ssoUrl}"/>` +
            `</md:IDPSSODescriptor></md:EntityDescriptor>`,
        entraMetadata: (extraCertPem?: string) => {
            const roleCert = makeKeyPair('role.idp.test').certB64;
            const encCert = makeKeyPair('enc.idp.test').certB64;
            return (
                `<?xml version="1.0" encoding="utf-8"?><EntityDescriptor xmlns="${MD_NS}" xmlns:md="${MD_NS}" ID="_e1" entityID="${entityId}">` +
                `<RoleDescriptor xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:fed="http://docs.oasis-open.org/wsfed/federation/200706" xsi:type="fed:SecurityTokenServiceType" protocolSupportEnumeration="http://docs.oasis-open.org/wsfed/federation/200706">` +
                keyDescriptor(roleCert, 'signing') +
                `<md:SingleSignOnService Binding="${REDIRECT_BINDING}" Location="https://role.idp.test/sso"/>` +
                `</RoleDescriptor>` +
                `<IDPSSODescriptor protocolSupportEnumeration="${PROTOCOL_NS}">` +
                keyDescriptor(pair.certB64, 'signing') +
                (extraCertPem ? keyDescriptor(b64Of(extraCertPem), null) : '') +
                keyDescriptor(encCert, 'encryption') +
                `<SingleSignOnService Binding="${REDIRECT_BINDING}" Location="${ssoUrl}"/>` +
                `<SingleSignOnService Binding="${POST_BINDING}" Location="${ssoUrl}"/>` +
                `</IDPSSODescriptor></EntityDescriptor>`
            );
        },
    };
}

/** The AuthnRequest an HTTP-Redirect URL carries (DEFLATE + base64). */
export function readAuthnRequest(location: string): { id: string; acs: string; issuer: string; destination: string; xml: string } {
    const req = new URL(location).searchParams.get('SAMLRequest') ?? '';
    const xml = inflateRawSync(Buffer.from(req, 'base64')).toString('utf8');
    const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(xml)?.[1] ?? '';
    return { id: attr('ID'), acs: attr('AssertionConsumerServiceURL'), destination: attr('Destination'), issuer: /<(?:saml:)?Issuer[^>]*>([^<]*)</.exec(xml)?.[1] ?? '', xml };
}
