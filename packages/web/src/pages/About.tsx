import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Skeleton from '@mui/material/Skeleton';
import { useAbout } from '../hooks/useAbout.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { PageHeader } from '../components/PageHeader.js';
import { ApiErrorAlert } from '../components/ApiErrorAlert.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { SettingsSection } from './settings/SettingsSection.js';
import {
    DOCS_URL,
    ExternalLink,
    FactRow,
    FEEDBACK_URL,
    REPO_URL,
} from './settings/HelpAboutTab.js';

const GRID_SX = {
    display: 'grid',
    gridTemplateColumns: 'max-content 1fr',
    gap: '10px 24px',
    fontSize: 13,
    alignItems: 'baseline',
} as const;

function Mono({ children }: { children: React.ReactNode }) {
    return (
        <Typography
            component="span"
            sx={{ fontSize: 13, fontFamily: '"JetBrains Mono", monospace', color: ATLAS_PALETTE.slate }}
        >
            {children}
        </Typography>
    );
}

function builtAt(raw: string | null): string {
    if (!raw) return '—';
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? raw : d.toLocaleString();
}

export function About() {
    useSetPageTitle('About');
    const { data: about, isLoading, error } = useAbout();

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="info"
                title="About Atlas"
                subtitle="The build this server runs, and where to find docs, source and the issue tracker."
            />

            {error && <ApiErrorAlert error={error} contextLabel="Couldn't load the server build" sx={{ mb: 4 }} />}

            <SettingsSection title="Build">
                {isLoading ? (
                    <Skeleton variant="rounded" height={140} />
                ) : about && (
                    <Box sx={GRID_SX}>
                        <FactRow label="Version">
                            <Mono>{about.version}</Mono>
                            {' · '}
                            <ExternalLink
                                href={`https://github.com/sspartorg/atlas/releases/tag/v${about.version}`}
                            >
                                Release notes
                            </ExternalLink>
                        </FactRow>
                        <FactRow label="Commit">
                            <Mono>{about.commit ?? '—'}</Mono>
                        </FactRow>
                        <FactRow label="Built">
                            <Mono>{builtAt(about.build_date)}</Mono>
                        </FactRow>
                        <FactRow label="Database schema">
                            <Mono>{about.schema_version ?? '—'}</Mono>
                        </FactRow>
                        <FactRow label="Runner">
                            <Mono>protocol {about.runner_version}</Mono>
                        </FactRow>
                        <FactRow label="Node">
                            <Mono>{about.node_version}</Mono>
                        </FactRow>
                    </Box>
                )}
            </SettingsSection>

            <SettingsSection title="Links">
                <Box sx={GRID_SX}>
                    <FactRow label="Docs">
                        <ExternalLink href={DOCS_URL}>Docs on GitHub</ExternalLink>
                    </FactRow>
                    <FactRow label="Source">
                        <ExternalLink href={REPO_URL}>github.com/sspartorg/atlas</ExternalLink>
                    </FactRow>
                    <FactRow label="Report an issue">
                        <ExternalLink href={FEEDBACK_URL}>GitHub Issues</ExternalLink>
                    </FactRow>
                </Box>
            </SettingsSection>
        </Box>
    );
}
