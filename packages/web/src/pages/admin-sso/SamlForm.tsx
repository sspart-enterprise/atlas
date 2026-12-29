// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useRef, useState, type ChangeEvent } from 'react';
import type { IOrgSettings } from '@atlas/shared';
import { useUpdateSso } from '../../hooks/useSettings.js';
import { SspartButton, SspartIconButton } from '@sspart/ui/button';
import Box from '@mui/material/Box';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartSwitch, SspartTextField } from '@sspart/ui/inputs';

import { SspartText, SspartStack } from '@sspart/ui/layout';

import { TextLink } from '../../components/RouterLink.js';

export function CopyField({ label, value }: { label: string; value: string }) {
    return (
        <SspartTextField
            label={label}
            value={value}
            readOnly
            suffix={<SspartIconButton
                icon='copy'
                label={`Copy ${label}`}
                onClick={() => void navigator.clipboard?.writeText(value)} />} />
    );
}

/** Blank means "use the default", sent as null. */
const attr = (v: string): string | null => v.trim() || null;

export function SamlForm({ org }: { org: IOrgSettings }) {
    const save = useUpdateSso();
    const fileInput = useRef<HTMLInputElement>(null);
    const [metadata, setMetadata] = useState('');
    const [domains, setDomains] = useState(org.oidc_allowed_domains.join(', '));
    const [adminGroup, setAdminGroup] = useState(org.oidc_admin_group ?? '');
    const [emailAttr, setEmailAttr] = useState(org.saml_email_attribute ?? '');
    const [nameAttr, setNameAttr] = useState(org.saml_name_attribute ?? '');
    const [groupsAttr, setGroupsAttr] = useState(org.saml_groups_attribute ?? '');
    const [idpInitiated, setIdpInitiated] = useState(org.saml_idp_initiated);

    const domainList = domains
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean);
    // Bad metadata is the only SAML save failure the admin fixes in this field; the Alert below still repeats it.
    const metadataError = !!save.error && !!metadata.trim();
    const ready = adminGroup.trim() && domainList.length > 0 && (metadata.trim() || org.saml_idp_entity_id);

    const upload = (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) void file.text().then(setMetadata);
        e.target.value = '';
    };

    return (
        <SspartStack
            component="form"
            spacing={1.5}
            onSubmit={(e) => {
                e.preventDefault();
                save.mutate(
                    {
                        protocol: 'saml',
                        ...(metadata.trim() ? { idp_metadata_xml: metadata.trim() } : {}),
                        allowed_domains: domainList,
                        admin_group: adminGroup.trim(),
                        email_attribute: attr(emailAttr),
                        name_attribute: attr(nameAttr),
                        groups_attribute: attr(groupsAttr),
                        idp_initiated: idpInitiated,
                    },
                    { onSuccess: () => setMetadata('') }
                );
            }}
        >
            <CopyField label="Entity ID (Audience)" value={org.saml_sp_entity_id} />
            <CopyField label="ACS URL" value={org.saml_acs_url} />
            <TextLink href="/api/auth/saml/metadata" sx={{ alignSelf: 'flex-start' }}>
                Download Atlas metadata
            </TextLink>
            <SspartStack spacing={0.5}>
                <SspartTextField
                    label="Identity provider metadata"
                    multiline
                    rows={8}
                    value={metadata}
                    error={metadataError ? save.error?.message : null}
                    hint={org.saml_idp_entity_id
                        ? `Saved: ${org.saml_idp_entity_id}. Paste new metadata to replace it.`
                        : 'Paste the federation metadata XML from Okta or Entra ID.'}
                    onChange={setMetadata} />
                <Box
                    sx={{
                        alignSelf: 'flex-start'
                    }}>
                    <SspartButton tone='neutral' variant='outline' onClick={() => fileInput.current?.click()}>
                        Upload XML file
                    </SspartButton>
                </Box>
                <input
                    ref={fileInput}
                    hidden
                    type="file"
                    accept=".xml,application/xml,text/xml"
                    onChange={upload}
                    tabIndex={-1}
                    aria-hidden
                />
                {org.saml_idp_certs.map((c) => (
                    <SspartText key={c.sha256} variant='caption' as='p' data-testid="saml-cert">
                        Certificate {c.sha256.slice(0, 11)}… expires {new Date(c.not_after).toLocaleDateString()}
                    </SspartText>
                ))}
            </SspartStack>
            <SspartTextField
                label="Allowed domains"
                required
                value={domains}
                hint="Comma-separated email domains that may sign in, e.g. example.com"
                onChange={setDomains} />
            <SspartTextField
                label="Admin group"
                required
                value={adminGroup}
                hint="Members of this group sign in as org admins."
                onChange={setAdminGroup} />
            <SspartTextField
                label="Email attribute"
                value={emailAttr}
                hint="Leave blank for the Okta and Entra ID defaults."
                onChange={setEmailAttr} />
            <SspartTextField
                label="Name attribute"
                value={nameAttr}
                hint="Leave blank for the Okta and Entra ID defaults."
                onChange={setNameAttr} />
            <SspartTextField
                label="Groups attribute"
                value={groupsAttr}
                hint="Leave blank for the Okta and Entra ID defaults. Entra ID sends group Object IDs; map those on Admin → Teams."
                onChange={setGroupsAttr} />
            <SspartSwitch
                    size='small'
                    label="Allow IdP-initiated sign-in"
                    checked={idpInitiated}
                    onChange={setIdpInitiated}
                hint="Lets people start from the Okta or Microsoft app tile. Off: sign-in must start at Atlas. Off is safer." />
            {save.error && <SspartAlert tone="error">{save.error.message}</SspartAlert>}
            {save.isSuccess && !save.isPending && <SspartAlert tone="success">Single sign-on saved.</SspartAlert>}
            <Box
                sx={{
                    alignSelf: 'flex-start'
                }}>
                <SspartButton type="submit" disabled={!ready || save.isPending}>
                    Save
                </SspartButton>
            </Box>
        </SspartStack>
    );
}
