import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import Skeleton from '@mui/material/Skeleton';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import GitHubIcon from '@mui/icons-material/GitHub';
import MenuBookRounded from '@mui/icons-material/MenuBookRounded';
import { useNavigate } from 'react-router-dom';
import { useCurrentUser } from '../hooks/useAuth.js';
import { setGetStartedHidden } from '../utils/getStarted.js';
import { useAbout } from '../hooks/useAbout.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { PageHeader } from '../components/PageHeader.js';
import { ApiErrorAlert } from '../components/ApiErrorAlert.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { SettingsSection } from './settings/SettingsSection.js';

const FEEDBACK_URL = 'https://github.com/sspartorg/atlas/issues';
const REPO_URL = 'https://github.com/sspartorg/atlas';
const DOCS_URL = 'https://github.com/sspartorg/atlas/tree/main/docs';

const LINK_SX = {
    color: ATLAS_PALETTE.brandBlue,
    textDecoration: 'none',
    wordBreak: 'break-all',
    '&:hover': { textDecoration: 'underline' },
} as const;

function FactRow({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <>
            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>{label}</Typography>
            <Box sx={{ fontSize: 13, color: ATLAS_PALETTE.slate, minWidth: 0 }}>{children}</Box>
        </>
    );
}

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
    return (
        <Box component="a" href={href} target="_blank" rel="noreferrer" sx={LINK_SX}>
            {children}
        </Box>
    );
}

function Plain({ children }: { children: React.ReactNode }) {
    return (
        <Typography component="span" sx={{ fontSize: 13, color: ATLAS_PALETTE.slate }}>
            {children}
        </Typography>
    );
}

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
            sx={{
                fontSize: 13,
                fontFamily: '"JetBrains Mono", monospace',
                color: ATLAS_PALETTE.slate,
            }}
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
    useSetPageTitle('Help & About');
    const { data: about, isLoading, error } = useAbout();
    const me = useCurrentUser();
    const navigate = useNavigate();

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="help"
                title="Help & About"
                subtitle="Atlas coordinates AI coding agents for your organisation: one server holds the work, and each person's runner executes it on their own machine with their own logins."
            />

            {error && (
                <ApiErrorAlert
                    error={error}
                    contextLabel="Couldn't load the server build"
                    sx={{ mb: 4 }}
                />
            )}

            <SettingsSection title="Build">
                {isLoading ? (
                    <Skeleton variant="rounded" height={140} />
                ) : (
                    about && (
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
                    )
                )}
            </SettingsSection>

            <SettingsSection title="Help" subtitle="Docs, source, and the Get started checklist.">
                <Box sx={GRID_SX}>
                    <FactRow label="Documentation">
                        <ExternalLink href={DOCS_URL}>Docs on GitHub</ExternalLink>
                        <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                            Root overview, section pages, and per-page walkthroughs for every route
                            in Atlas.
                        </Typography>
                    </FactRow>
                    <FactRow label="Source">
                        <ExternalLink href={REPO_URL}>github.com/sspartorg/atlas</ExternalLink>
                    </FactRow>
                </Box>
                <Box sx={{ mt: 4, display: 'flex', gap: 2, flexWrap: 'wrap' }}>
                    <Button
                        variant="outlined"
                        startIcon={<GitHubIcon />}
                        href={REPO_URL}
                        target="_blank"
                        rel="noreferrer"
                        sx={{ textTransform: 'none' }}
                    >
                        Open on GitHub
                    </Button>
                    <Button
                        variant="outlined"
                        startIcon={<MenuBookRounded />}
                        href={DOCS_URL}
                        target="_blank"
                        rel="noreferrer"
                        sx={{ textTransform: 'none' }}
                    >
                        Open docs
                    </Button>
                    {me && (
                        <Button
                            variant="outlined"
                            onClick={() => {
                                setGetStartedHidden(me.id, false);
                                navigate('/');
                            }}
                            sx={{ textTransform: 'none' }}
                        >
                            Show the Get started checklist
                        </Button>
                    )}
                </Box>
            </SettingsSection>

            <SettingsSection
                title="Report a bug"
                subtitle="Found something broken? Open the tracker below."
            >
                <Button
                    variant="contained"
                    startIcon={<OpenInNewRounded />}
                    href={FEEDBACK_URL}
                    target="_blank"
                    rel="noreferrer"
                    sx={{ textTransform: 'none' }}
                >
                    Open GitHub Issues
                </Button>
            </SettingsSection>

            <SettingsSection title="Credits" subtitle="Who built Atlas, and how it got here.">
                <Box sx={GRID_SX}>
                    <FactRow label="Author">
                        <Typography
                            component="span"
                            sx={{ fontSize: 13, color: ATLAS_PALETTE.slate, fontWeight: 500 }}
                        >
                            sspart
                        </Typography>
                        {' · '}
                        <ExternalLink href="mailto:sspart.org@gmail.com">
                            sspart.org@gmail.com
                        </ExternalLink>
                    </FactRow>
                    <FactRow label="Built with">
                        <Plain>
                            Claude Code CLI (primary agent) · Playwright MCP (screenshots +
                            verification)
                        </Plain>
                    </FactRow>
                    <FactRow label="Stack">
                        <Plain>
                            React 19 · MUI · Fastify · Postgres 16 · Knex · Zod · node-pty ·
                            xterm.js · MCP · pnpm monorepo
                        </Plain>
                    </FactRow>
                    <FactRow label="Timeline">
                        <Plain>
                            First commit May 2026 · v1.0 shipped July 2026 · ~2 months of nights
                            &amp; weekends
                        </Plain>
                    </FactRow>
                    <FactRow label="Scope">
                        <Plain>
                            32 user-facing pages · 16 seeded agent roles · 13 consolidated MCP tools
                            · projects → tasks → sub-tasks
                        </Plain>
                    </FactRow>
                </Box>
            </SettingsSection>
        </Box>
    );
}
