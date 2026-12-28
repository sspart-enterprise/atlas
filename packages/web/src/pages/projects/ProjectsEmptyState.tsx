import Box from '@mui/material/Box';
import Alert from '@mui/material/Alert';
import { Link as RouterLink } from 'react-router-dom';
import { HeroEmptyState } from '../../components/HeroEmptyState.js';
import { HeroActionCard } from '../../components/HeroActionCard.js';
import { COLOR } from '../../theme/colors.js';
import { useCredentials } from '../../hooks/useCredentials.js';

import { SspartIcon } from '@sspart/ui/icon';

interface IProjectsEmptyStateProps {
    onNewProject: () => void;
}

export function ProjectsEmptyState({ onNewProject }: IProjectsEmptyStateProps) {
    // F-007 — this hint rendered unconditionally, telling an Owner who already
    // has a credential to go and add one, and naming a PAT even when the saved
    // credential is a GitHub App.
    const { data: credentials } = useCredentials();
    // Only hide the hint once we positively know a credential exists.
    // While the query is still loading, `credentials` is undefined and the
    // hint shows — the pre-F-007 behaviour — so it never flashes in late.
    const noCredentials = (credentials?.length ?? 0) === 0;
    return (
        <HeroEmptyState
            titleComponent="h1"
            icon={
                <SspartIcon
                    name='folder-open'
                    size={28}
                    style={{
                        color: COLOR.brand.fg
                    }} />
            }
            title="No projects yet."
            description={
                <>
                    A project holds your Tasks and the repos they work on. Create one, then add its
                    repos — Atlas clones each into your workspace folder in the background.
                </>
            }
            primaryAction={
                <HeroActionCard
                    icon={<SspartIcon
                        name='plus'
                        size={20}
                        style={{
                            color: COLOR.brand.fg
                        }} />}
                    title="Add your first project"
                    description={
                        <>
                            Give it a name and a 3-letter issue key. You&apos;ll add its repos
                            next.
                        </>
                    }
                    cta={{
                        label: 'New Project',
                        icon: <SspartIcon name='plus' size={24} />,
                        onClick: onNewProject,
                    }}
                />
            }
            supplemental={
                noCredentials ? (
                    <Alert
                        icon={<SspartIcon
                            name='info'
                            size={24}
                            style={{
                                color: COLOR.brand.fg
                            }} />}
                        sx={{
                            bgcolor: COLOR.neutral.bg,
                            color: COLOR.text.primary,
                            textAlign: 'left',
                            '& .MuiAlert-message': { fontSize: 13, lineHeight: 1.6 },
                        }}
                    >
                        <Box component="span" sx={{ fontWeight: 600 }}>
                            Cloning a private repo?
                        </Box>{' '}
                        Add a credential in{' '}
                        <Box
                            component={RouterLink}
                            to="/admin/credentials"
                            sx={{
                                color: COLOR.brand.fg,
                                fontWeight: 500,
                            }}
                        >
                            Admin → Service credentials
                        </Box>{' '}
                        before you add the repo. Atlas encrypts it with AES-256-GCM and never writes
                        it to disk in plaintext.
                    </Alert>
                ) : undefined
            }
        />
    );
}
