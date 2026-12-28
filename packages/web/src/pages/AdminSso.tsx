import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import TextField from '@mui/material/TextField';
import type { IOrgSettings, SsoProtocol } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useSettings, useUpdateSso } from '../hooks/useSettings.js';
import { COLOR } from '../theme/colors.js';
import { SamlForm } from './admin-sso/SamlForm.js';
import { ScimTokens } from './admin-sso/ScimTokens.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';

function OidcForm({ org }: { org: IOrgSettings }) {
    const save = useUpdateSso();
    const [issuer, setIssuer] = useState(org.oidc_issuer ?? '');
    const [clientId, setClientId] = useState(org.oidc_client_id ?? '');
    // Write-only: the API never returns the secret, only whether one is saved.
    const [secret, setSecret] = useState('');
    const [domains, setDomains] = useState(org.oidc_allowed_domains.join(', '));
    const [adminGroup, setAdminGroup] = useState(org.oidc_admin_group ?? '');
    const [groupsClaim, setGroupsClaim] = useState(org.oidc_groups_claim);
    const [groupsScope, setGroupsScope] = useState(org.oidc_groups_scope);

    const domainList = domains
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean);
    const ready =
        issuer.trim() &&
        clientId.trim() &&
        adminGroup.trim() &&
        groupsClaim.trim() &&
        domainList.length > 0;

    return (
        <Stack
            component="form"
            spacing={1.5}
            onSubmit={(e) => {
                e.preventDefault();
                save.mutate(
                    {
                        issuer: issuer.trim(),
                        client_id: clientId.trim(),
                        allowed_domains: domainList,
                        admin_group: adminGroup.trim(),
                        groups_claim: groupsClaim.trim(),
                        groups_scope: groupsScope.trim(),
                        ...(secret ? { client_secret: secret } : {}),
                    },
                    { onSuccess: () => setSecret('') }
                );
            }}
        >
            <TextField
                label="Issuer URL"
                required
                value={issuer}
                onChange={(e) => setIssuer(e.target.value)}
                helperText="Your identity provider's OIDC issuer, e.g. https://login.example.com"
            />
            <TextField
                label="Client ID"
                required
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
            />
            <TextField
                label="Client secret"
                type="password"
                autoComplete="new-password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                helperText={
                    org.oidc_client_secret_set
                        ? 'A secret is saved. Leave blank to keep it.'
                        : 'No secret saved yet. Single sign-on needs one.'
                }
            />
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
                label="Groups claim"
                required
                value={groupsClaim}
                onChange={(e) => setGroupsClaim(e.target.value)}
                helperText="The claim that lists a person's groups. Okta and Keycloak: groups. Entra ID: groups (it sends group Object IDs)."
            />
            <TextField
                label="Extra scope"
                value={groupsScope}
                onChange={(e) => setGroupsScope(e.target.value)}
                helperText="Requested with openid email profile. Okta needs groups. Leave blank for Entra ID and Google."
            />
            {save.error && <Alert severity="error">{save.error.message}</Alert>}
            {save.isSuccess && !save.isPending && (
                <Alert severity="success">Single sign-on saved.</Alert>
            )}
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

function SsoBody({ org }: { org: IOrgSettings }) {
    const [protocol, setProtocol] = useState<SsoProtocol>(org.sso_protocol);
    return (
        <Stack spacing={1.5}>
            <ToggleButtonGroup
                exclusive
                color="primary"
                aria-label="Protocol"
                value={protocol}
                onChange={(_, v: SsoProtocol | null) => v && setProtocol(v)}
                sx={{ alignSelf: 'flex-start' }}
            >
                <ToggleButton value="oidc">OpenID Connect</ToggleButton>
                <ToggleButton value="saml">SAML 2.0</ToggleButton>
            </ToggleButtonGroup>
            {/* Both stay mounted so switching the toggle keeps unsaved input. */}
            <Box hidden={protocol !== 'saml'}>
                <SamlForm org={org} />
            </Box>
            <Box hidden={protocol !== 'oidc'}>
                <OidcForm org={org} />
            </Box>
            <ScimTokens org={org} />
        </Stack>
    );
}

/** Admin → SSO: the identity provider people sign in with. */
export function AdminSso() {
    useSetPageTitle('SSO');
    const user = useCurrentUser();
    const { data } = useSettings();

    if (user && user.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="security"
                title="SSO"
                subtitle="The identity provider people sign in with. One protocol is active at a time. Changes are audited."
            />
            {!user || !data ? (
                <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                    <CircularProgress size={32} sx={{ color: COLOR.brand.fg }} />
                </Box>
            ) : (
                <SettingsSection>
                    <SsoBody org={data} />
                </SettingsSection>
            )}
        </Box>
    );
}
