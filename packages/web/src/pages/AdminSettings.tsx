import Box from '@mui/material/Box';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { JiraTab } from './settings/JiraTab.js';
import { ModelRegistryTab } from './settings/ModelRegistryTab.js';
import { SharedSecretsTab } from './settings/SharedSecretsTab.js';
import { NotFound } from './NotFound.js';

const SECTIONS = {
    secrets: {
        title: 'Shared secrets',
        icon: 'token',
        subtitle: 'Org-wide secrets that project setup scripts reference. Encrypted at rest.',
        Body: SharedSecretsTab,
    },
    models: {
        title: 'Model registry',
        icon: 'memory',
        subtitle: 'The models each AI CLI may run. Agent pickers offer only these.',
        Body: ModelRegistryTab,
    },
    jira: {
        title: 'Jira',
        icon: 'sync',
        subtitle: 'The Jira connection and import poller. Sources live on each project.',
        Body: JiraTab,
    },
} as const;

/** Spec §9: the org-level tabs that used to sit in Settings, now under Admin (org admins only). */
export function AdminSettings({ section }: { section: keyof typeof SECTIONS }) {
    const { title, icon, subtitle, Body } = SECTIONS[section];
    useSetPageTitle(title);
    const user = useCurrentUser();

    if (user && user.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader icon={icon} title={title} subtitle={subtitle} />
            <Body />
        </Box>
    );
}
