// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { X509Certificate } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import type { ISamlCertInfo } from '@atlas/shared';
import { ApiError } from '../utils/errors.js';
import { publicOrigin } from './principal.js';

// Untrusted IdP metadata is parsed here; SP metadata is a template so an admin
// can have it before any IdP exists (the library's generator needs an IdP cert).

const MD = 'urn:oasis:names:tc:SAML:2.0:metadata';
const DS = 'http://www.w3.org/2000/09/xmldsig#';
const REDIRECT = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
const MAX_XML = 200_000;
const MAX_ENTITY_ID = 1024;

const bad = (msg: string) => new ApiError('validation_error', msg, 400);

function children(el: Element, ns: string, name: string): Element[] {
    return Array.from(el.getElementsByTagNameNS(ns, name)) as Element[];
}

export function parseIdpMetadata(xml: string): { entity_id: string; sso_url: string; certs: string[] } {
    // DOCTYPE and comments are refused up front, so no entity can ever be expanded.
    if (/<!DOCTYPE/i.test(xml)) throw bad('The metadata must not contain a DOCTYPE.');
    if (xml.length > MAX_XML || xml.includes('<!--')) throw bad('The metadata is not valid XML.');
    let doc: Document;
    try {
        const fail = (m: string) => {
            throw new Error(m);
        };
        doc = new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } }).parseFromString(xml, 'text/xml') as unknown as Document;
    } catch {
        throw bad('The metadata is not valid XML.');
    }
    // xmldom returns no root (and reports nothing) for some non-XML input.
    if (!doc?.documentElement) throw bad('The metadata is not valid XML.');
    // Federation metadata may wrap several descriptors in EntitiesDescriptor; take the one that is an IdP.
    const idps = children(doc.documentElement, MD, 'IDPSSODescriptor');
    if (idps.length > 1) throw bad('The metadata describes more than one identity provider; paste the metadata of one.');
    const idp = idps[0] ?? (doc.documentElement.localName === 'IDPSSODescriptor' ? doc.documentElement : undefined);
    if (!idp) throw bad('The metadata has no identity provider (IDPSSODescriptor).');
    let ed: Element | null = idp.parentNode as Element | null;
    while (ed && !(ed.namespaceURI === MD && ed.localName === 'EntityDescriptor')) ed = ed.parentNode as Element | null;
    const entityId = ed?.getAttribute('entityID')?.trim() ?? '';
    if (!entityId || entityId.length > MAX_ENTITY_ID) throw bad('The metadata is not valid XML.');

    // Direct children only: a RoleDescriptor must not contribute endpoints or keys.
    const direct = (name: string) => Array.from(idp.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).namespaceURI === MD && (n as Element).localName === name);
    const sso = direct('SingleSignOnService').find((e) => e.getAttribute('Binding') === REDIRECT);
    const ssoUrl = sso?.getAttribute('Location')?.trim();
    if (!ssoUrl) throw bad('The metadata has no HTTP-Redirect SingleSignOnService.');
    let u: URL;
    try {
        u = new URL(ssoUrl);
    } catch {
        throw bad('The SingleSignOnService URL must be https.');
    }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback))) throw bad('The SingleSignOnService URL must be https.');
    if (u.username || u.password) throw bad('The SingleSignOnService URL must not contain a user name or password.');

    const certs: string[] = [];
    for (const kd of direct('KeyDescriptor')) {
        const use = kd.getAttribute('use');
        if (use && use !== 'signing') continue;
        for (const c of children(kd, DS, 'X509Certificate')) {
            const b64 = (c.textContent ?? '').replace(/\s+/g, '');
            let pem: string;
            try {
                pem = new X509Certificate(Buffer.from(b64, 'base64')).toString().trim();
            } catch {
                throw bad('A certificate in the metadata could not be read.');
            }
            if (!certs.includes(pem)) certs.push(pem);
        }
    }
    if (certs.length === 0) throw bad('The metadata has no signing certificate.');
    return { entity_id: entityId, sso_url: u.toString(), certs };
}

export function samlCertInfo(pem: string): ISamlCertInfo {
    const c = new X509Certificate(pem);
    return { sha256: c.fingerprint256, subject: c.subject, not_after: new Date(c.validTo).toISOString() };
}

export const spEntityId = (): string => `${publicOrigin()}/api/auth/saml/metadata`;
export const acsUrl = (): string => `${publicOrigin()}/api/auth/saml/acs`;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function spMetadataXml(): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<EntityDescriptor xmlns="${MD}" entityID="${esc(spEntityId())}">
  <SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${esc(acsUrl())}" index="0" isDefault="true"/>
  </SPSSODescriptor>
</EntityDescriptor>
`;
}
