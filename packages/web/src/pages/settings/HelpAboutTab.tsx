import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import GitHubIcon from '@mui/icons-material/GitHub';
import MenuBookRounded from '@mui/icons-material/MenuBookRounded';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { useAbout } from '../../hooks/useAbout.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { setGetStartedHidden } from '../../utils/getStarted.js';
import { SettingsSection } from './SettingsSection.js';

export const FEEDBACK_URL = 'https://github.com/sspartorg/atlas/issues';
export const REPO_URL = 'https://github.com/sspartorg/atlas';
export const DOCS_URL = 'https://github.com/sspartorg/atlas/tree/main/docs';

const LINK_SX = {
    color: ATLAS_PALETTE.brandBlue,
    textDecoration: 'none',
    wordBreak: 'break-all',
    '&:hover': { textDecoration: 'underline' },
} as const;

type FactRowProps = {
    label: string;
    children: React.ReactNode;
};

export function FactRow({ label, children }: FactRowProps) {
    return (
        <>
            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>{label}</Typography>
            <Box sx={{ fontSize: 13, color: ATLAS_PALETTE.slate, minWidth: 0 }}>{children}</Box>
        </>
    );
}

export function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
    return (
        <Box component="a" href={href} target="_blank" rel="noreferrer" sx={LINK_SX}>
            {children}
        </Box>
    );
}

export function HelpAboutTab() {
    const { data: about } = useAbout();
    const me = useCurrentUser();
    const navigate = useNavigate();
    return (
        <Box>
            <SettingsSection
                title="About Atlas"
                subtitle="Atlas coordinates AI coding agents for your organisation: one server holds the work, and each person's runner executes it on their own machine with their own logins."
            >
                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: 'max-content 1fr',
                        gap: '10px 24px',
                        fontSize: 13,
                        alignItems: 'baseline',
                    }}
                >
                    <FactRow label="Version">
                        <Typography
                            component="span"
                            sx={{
                                fontSize: 13,
                                fontFamily: '"JetBrains Mono", monospace',
                                color: ATLAS_PALETTE.slate,
                            }}
                        >
                            {about?.version ?? '…'}
                        </Typography>
                        {' · '}
                        <Box component={RouterLink} to="/about" sx={LINK_SX}>
                            Release info
                        </Box>
                    </FactRow>

                    <FactRow label="Repository">
                        <ExternalLink href={REPO_URL}>github.com/sspartorg/atlas</ExternalLink>
                    </FactRow>

                    <FactRow label="Documentation">
                        <ExternalLink href={DOCS_URL}>Docs on GitHub</ExternalLink>
                        <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, mt: 0.5 }}>
                            Root overview, section pages, and per-page walkthroughs for every route
                            in Atlas.
                        </Typography>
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

            <SettingsSection title="Credits" subtitle="Who built Atlas, and how it got here.">
                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: 'max-content 1fr',
                        gap: '10px 24px',
                        fontSize: 13,
                        alignItems: 'baseline',
                    }}
                >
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
                        <Typography
                            component="span"
                            sx={{ fontSize: 13, color: ATLAS_PALETTE.slate }}
                        >
                            Claude Code CLI (primary agent) · Playwright MCP (screenshots +
                            verification)
                        </Typography>
                    </FactRow>

                    <FactRow label="Stack">
                        <Typography
                            component="span"
                            sx={{ fontSize: 13, color: ATLAS_PALETTE.slate }}
                        >
                            React 19 · MUI · Fastify · Postgres 16 · Knex · Zod · node-pty ·
                            xterm.js · MCP · pnpm monorepo
                        </Typography>
                    </FactRow>

                    <FactRow label="Timeline">
                        <Typography
                            component="span"
                            sx={{ fontSize: 13, color: ATLAS_PALETTE.slate }}
                        >
                            First commit May 2026 · v1.0 shipped July 2026 · ~2 months of nights
                            &amp; weekends
                        </Typography>
                    </FactRow>

                    <FactRow label="Scope">
                        <Typography
                            component="span"
                            sx={{ fontSize: 13, color: ATLAS_PALETTE.slate }}
                        >
                            32 user-facing pages · 16 seeded agent roles · 13 consolidated MCP tools
                            · projects → tasks → sub-tasks
                        </Typography>
                    </FactRow>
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
        </Box>
    );
}
