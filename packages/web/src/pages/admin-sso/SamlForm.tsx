import { useRef, useState, type ChangeEvent } from 'react';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormHelperText from '@mui/material/FormHelperText';
import InputAdornment from '@mui/material/InputAdornment';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { IOrgSettings } from '@atlas/shared';
import { useUpdateSso } from '../../hooks/useSettings.js';
import { SspartButton, SspartIconButton } from '@sspart/ui/button';
import Box from '@mui/material/Box';
import { SspartAlert } from '@sspart/ui/feedback';

export function CopyField({ label, value }: { label: string; value: string }) {
    return (
        <TextField
            label={label}
            value={value}
            slotProps={{
                input: {
                    readOnly: true,
                    endAdornment: (
                        <InputAdornment position="end">
                            <SspartIconButton
                                icon='copy'
                                label={`Copy ${label}`}
                                onClick={() => void navigator.clipboard?.writeText(value)} />
                        </InputAdornment>
                    ),
                },
            }}
        />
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
        <Stack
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
            <Link href="/api/auth/saml/metadata" sx={{ alignSelf: 'flex-start' }}>
                Download Atlas metadata
            </Link>
            <Stack spacing={0.5}>
                <TextField
                    label="Identity provider metadata"
                    multiline
                    rows={8}
                    value={metadata}
                    onChange={(e) => setMetadata(e.target.value)}
                    error={metadataError}
                    helperText={
                        metadataError
                            ? save.error?.message
                            : org.saml_idp_entity_id
                            ? `Saved: ${org.saml_idp_entity_id}. Paste new metadata to replace it.`
                            : 'Paste the federation metadata XML from Okta or Entra ID.'
                    }
                />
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
                    <Typography key={c.sha256} variant='caption' data-testid="saml-cert" component='p'>
                        Certificate {c.sha256.slice(0, 11)}… expires {new Date(c.not_after).toLocaleDateString()}
                    </Typography>
                ))}
            </Stack>
            <TextField
                label="Allowed domains"
                required
                value={domains}
                onChange={(e) => setDomains(e.target.value)}
                helperText="Comma-separated email domains that may sign in, e.g. example.com"
            />
            <TextField
                label="Admin group"
                required
                value={adminGroup}
                onChange={(e) => setAdminGroup(e.target.value)}
                helperText="Members of this group sign in as org admins."
            />
            <TextField
                label="Email attribute"
                value={emailAttr}
                onChange={(e) => setEmailAttr(e.target.value)}
                helperText="Leave blank for the Okta and Entra ID defaults."
            />
            <TextField
                label="Name attribute"
                value={nameAttr}
                onChange={(e) => setNameAttr(e.target.value)}
                helperText="Leave blank for the Okta and Entra ID defaults."
            />
            <TextField
                label="Groups attribute"
                value={groupsAttr}
                onChange={(e) => setGroupsAttr(e.target.value)}
                helperText="Leave blank for the Okta and Entra ID defaults. Entra ID sends group Object IDs; map those on Admin → Teams."
            />
            <FormControl>
                <FormControlLabel
                    control={
                        <Switch
                            checked={idpInitiated}
                            onChange={(e) => setIdpInitiated(e.target.checked)}
                            slotProps={{ input: { 'aria-describedby': 'saml-idp-initiated-help' } }}
                        />
                    }
                    label="Allow IdP-initiated sign-in"
                />
                <FormHelperText id="saml-idp-initiated-help">
                    Lets people start from the Okta or Microsoft app tile. Off: sign-in must start at Atlas. Off is safer.
                </FormHelperText>
            </FormControl>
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
        </Stack>
    );
}
