// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeKeyPair, makeSamlIdp, POST_BINDING, REDIRECT_BINDING } from '../../tests/_mock-saml.js';
import { acsUrl, parseIdpMetadata, samlCertInfo, spEntityId, spMetadataXml } from './saml-metadata.js';

// Wave 7 Task 4: untrusted IdP metadata in, SP metadata out.

const idp = makeSamlIdp();
const MD = 'urn:oasis:names:tc:SAML:2.0:metadata';
const DS = 'http://www.w3.org/2000/09/xmldsig#';

/** A one-IdP metadata document with the given SSO services and signing cert. */
function md(opts: { entityId?: string; sso?: { binding: string; location: string }[]; certB64?: string | null } = {}): string {
    const sso = opts.sso ?? [{ binding: REDIRECT_BINDING, location: 'https://idp.test/sso' }];
    const cert = opts.certB64 === null ? '' : `<KeyDescriptor><ds:KeyInfo xmlns:ds="${DS}"><ds:X509Data><ds:X509Certificate>${opts.certB64 ?? idp.pair.certB64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></KeyDescriptor>`;
    return `<EntityDescriptor xmlns="${MD}" entityID="${opts.entityId ?? 'https://idp.test/saml'}"><IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">${cert}${sso.map((s) => `<SingleSignOnService Binding="${s.binding}" Location="${s.location}"/>`).join('')}</IDPSSODescriptor></EntityDescriptor>`;
}

const refusal = (xml: string) => {
    try {
        parseIdpMetadata(xml);
    } catch (err) {
        return { status: (err as { status?: number }).status, message: (err as Error).message };
    }
    return null;
};

describe('parseIdpMetadata', () => {
    it('a) Okta: the entity, the Redirect URL (not POST) and one cert', () => {
        const r = parseIdpMetadata(idp.oktaMetadata());
        expect(r.entity_id).toBe('https://idp.test/saml');
        expect(r.sso_url).toBe('https://idp.test/sso/redirect');
        expect(r.certs).toEqual([new X509Certificate(idp.pair.certPem).toString().trim()]);
    });

    it('b) Entra: the RoleDescriptor is skipped, two signing certs kept, the encryption cert left out', () => {
        const second = makeKeyPair('second.idp.test');
        const r = parseIdpMetadata(idp.entraMetadata(second.certPem));
        expect(r.sso_url).toBe('https://idp.test/sso/redirect');
        expect(r.certs.map((c) => new X509Certificate(c).subject)).toEqual(['CN=idp.test', 'CN=second.idp.test']);
        // The same cert twice is kept once.
        expect(parseIdpMetadata(idp.entraMetadata(idp.pair.certPem)).certs).toHaveLength(1);
        // A bare IDPSSODescriptor root has no EntityDescriptor, so no entity ID.
        expect(refusal(`<IDPSSODescriptor xmlns="${MD}"/>`)).toEqual({ status: 400, message: 'The metadata is not valid XML.' });
    });

    it('c) refuses non-XML, DOCTYPE, POST-only, an http SSO URL and no cert', () => {
        expect(refusal('not xml')).toEqual({ status: 400, message: 'The metadata is not valid XML.' });
        expect(refusal('')).toEqual({ status: 400, message: 'The metadata is not valid XML.' });
        expect(refusal('<a><b></a>')).toEqual({ status: 400, message: 'The metadata is not valid XML.' });
        expect(refusal(`<!DOCTYPE x [<!ENTITY e "x">]>${md()}`)).toEqual({ status: 400, message: 'The metadata must not contain a DOCTYPE.' });
        expect(refusal(md({ sso: [{ binding: POST_BINDING, location: 'https://idp.test/sso' }] }))?.message).toBe('The metadata has no HTTP-Redirect SingleSignOnService.');
        expect(refusal(md({ sso: [{ binding: REDIRECT_BINDING, location: 'http://idp.test/sso' }] }))?.message).toBe('The SingleSignOnService URL must be https.');
        expect(refusal(md({ sso: [{ binding: REDIRECT_BINDING, location: 'not a url' }] }))?.message).toBe('The SingleSignOnService URL must be https.');
        expect(refusal(md({ certB64: null }))?.message).toBe('The metadata has no signing certificate.');
        expect(refusal(`<EntityDescriptor xmlns="${MD}" entityID="x"/>`)?.message).toBe('The metadata has no identity provider (IDPSSODescriptor).');
    });

    it('extras: a comment, oversized XML, a long or missing entityID and an unreadable cert are refused; loopback http is allowed', () => {
        expect(refusal(md().replace('<IDPSSODescriptor', '<!-- x --><IDPSSODescriptor'))?.message).toBe('The metadata is not valid XML.');
        expect(refusal(md() + ' '.repeat(200_001))?.message).toBe('The metadata is not valid XML.');
        expect(refusal(md({ entityId: `https://idp.test/${'x'.repeat(1024)}` }))?.message).toBe('The metadata is not valid XML.');
        expect(refusal(md({ entityId: '  ' }))?.message).toBe('The metadata is not valid XML.');
        expect(refusal(md({ certB64: 'bm90IGEgY2VydA==' }))?.message).toBe('A certificate in the metadata could not be read.');
        for (const host of ['localhost', '127.0.0.1', '[::1]'])
            expect(parseIdpMetadata(md({ sso: [{ binding: REDIRECT_BINDING, location: `http://${host}:6097/sso` }] })).sso_url).toBe(`http://${host}:6097/sso`);
    });

    it('fix round: two IdP descriptors and a user:password SSO URL are 400', () => {
        const one = md();
        const two = `<EntitiesDescriptor xmlns="${MD}">${one}${one}</EntitiesDescriptor>`;
        expect(refusal(two)).toEqual({ status: 400, message: 'The metadata describes more than one identity provider; paste the metadata of one.' });
        // One IdP inside an EntitiesDescriptor is fine.
        expect(parseIdpMetadata(`<EntitiesDescriptor xmlns="${MD}">${one}</EntitiesDescriptor>`).entity_id).toBe('https://idp.test/saml');
        expect(refusal(md({ sso: [{ binding: REDIRECT_BINDING, location: 'https://u:p@idp.test/sso' }] }))?.message).toBe(
            'The SingleSignOnService URL must not contain a user name or password.',
        );
    });
});

describe('SP metadata and cert info', () => {
    it('d) SP metadata names the entity and ACS, wants signed assertions and signs no requests', () => {
        expect(spEntityId()).toBe('http://localhost:4000/api/auth/saml/metadata');
        expect(acsUrl()).toBe('http://localhost:4000/api/auth/saml/acs');
        const xml = spMetadataXml();
        expect(xml).toContain('entityID="http://localhost:4000/api/auth/saml/metadata"');
        expect(xml).toContain('Location="http://localhost:4000/api/auth/saml/acs"');
        expect(xml).toContain('WantAssertionsSigned="true"');
        expect(xml).toContain('AuthnRequestsSigned="false"');
    });

    it('e) samlCertInfo gives the sha256 fingerprint, subject and expiry', () => {
        const info = samlCertInfo(idp.pair.certPem);
        const x = new X509Certificate(idp.pair.certPem);
        expect(info).toEqual({ sha256: x.fingerprint256, subject: 'CN=idp.test', not_after: new Date(x.validTo).toISOString() });
        expect(Date.parse(info.not_after)).toBeGreaterThan(Date.now());
    });
});
