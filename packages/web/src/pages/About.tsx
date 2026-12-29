import Box from '@mui/material/Box';
import { useNavigate } from 'react-router-dom';
import { useCurrentUser } from '../hooks/useAuth.js';
import { setGetStartedHidden } from '../utils/getStarted.js';
import { useAbout } from '../hooks/useAbout.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { PageHeader } from '../components/PageHeader.js';
import { ApiErrorAlert } from '../components/ApiErrorAlert.js';
import { Attribution } from '../components/Attribution.js';
import { COLOR } from '../theme/colors.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartSkeleton } from '@sspart/ui/loading';

import { SspartText } from '@sspart/ui/layout';

const FEEDBACK_URL = 'https://github.com/sspart-enterprise/atlas/issues';
const REPO_URL = 'https://github.com/sspart-enterprise/atlas';
const NOTICE_URL = 'https://github.com/sspart-enterprise/atlas/blob/main/NOTICE';
const LICENCE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';
const DOCS_URL = 'https://github.com/sspart-enterprise/atlas/tree/main/docs';

const LINK_SX = {
    color: COLOR.brand.fg,
    textDecoration: 'none',
    wordBreak: 'break-all',
    '&:hover': { textDecoration: 'underline' },
} as const;

function FactRow({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <>
            <SspartText variant='body3' tone='secondary'>{label}</SspartText>
            <Box sx={{ fontSize: 13, color: COLOR.text.primary, minWidth: 0 }}>{children}</Box>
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
        <SspartText variant='body3' as='span'>
            {children}
        </SspartText>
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
        <SspartText variant='body3' mono as='span'>
            {children}
        </SspartText>
    );
}

function builtAt(raw: string): string {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? raw : d.toLocaleString();
}

export function About() {
    useSetPageTitle('Help & About');
    const { data: about, isLoading, error } = useAbout();
    const me = useCurrentUser();
    const navigate = useNavigate();

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="help"
                title="Help & About"
                subtitle="Atlas coordinates AI coding agents for your organisation: one server holds the work, and each person's runner executes it on their own machine with their own logins."
            />

            {error && (
                <ApiErrorAlert
                    error={error}
                    contextLabel="Couldn't load the server build"
                    sx={{ mb: 2 }}
                />
            )}

            <SettingsSection title="Build">
                {isLoading ? (
                    <SspartSkeleton variant='rect' height={140} />
                ) : (
                    about && (
                        <Box sx={GRID_SX}>
                            <FactRow label="Version">
                                <Mono>{about.version}</Mono>
                                {' · '}
                                <ExternalLink
                                    href={`https://github.com/sspart-enterprise/atlas/releases/tag/v${about.version}`}
                                >
                                    Release notes
                                </ExternalLink>
                            </FactRow>
                            {/* Only stamped when the image is built with them; hidden otherwise. */}
                            {about.commit && (
                                <FactRow label="Commit">
                                    <Mono>{about.commit}</Mono>
                                </FactRow>
                            )}
                            {about.build_date && (
                                <FactRow label="Built">
                                    <Mono>{builtAt(about.build_date)}</Mono>
                                </FactRow>
                            )}
                            <FactRow label="Database schema">
                                <Mono>{about.schema_version ?? '—'}</Mono>
                            </FactRow>
                            <FactRow label="Runner">
                                <Mono>protocol {about.runner_version}</Mono>
                            </FactRow>
                        </Box>
                    )
                )}
            </SettingsSection>

            <SettingsSection title="Help" subtitle="Docs, source, and the Get started checklist.">
                <Box sx={GRID_SX}>
                    <FactRow label="Documentation">
                        <ExternalLink href={DOCS_URL}>Docs on GitHub</ExternalLink>
                        <SspartText
                            variant='caption'
                            tone='secondary'
                            as='p'
                            sx={{
                                mt: 0.25
                            }}>
                            Root overview, section pages, and per-page walkthroughs for every route
                            in Atlas.
                        </SspartText>
                    </FactRow>
                    <FactRow label="Source code">
                        <ExternalLink href={REPO_URL}>github.com/sspart-enterprise/atlas</ExternalLink>
                    </FactRow>
                    {/* Appropriate Legal Notices (AGPL section 0): copyright, no warranty, the right to convey, where the licence is. NOTICE relies on this row. */}
                    <FactRow label="Licence">
                        <ExternalLink href={LICENCE_URL}>GNU AGPL, version 3</ExternalLink>
                        {' · '}
                        <ExternalLink href={NOTICE_URL}>Additional terms</ExternalLink>
                        <SspartText variant='caption' tone='secondary' as='p' sx={{ mt: 0.25 }}>
                            © 2026 Sspart Enterprise Private Limited. Atlas is free software: you may share and change it
                            under this licence. It comes with no warranty.
                        </SspartText>
                    </FactRow>
                </Box>
                <Box sx={{ mt: 2, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        icon='branch'
                        href={REPO_URL}
                        target="_blank">
                        Open on GitHub
                    </SspartButton>
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        icon='book'
                        href={DOCS_URL}
                        target="_blank">
                        Open docs
                    </SspartButton>
                    {me && (
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            onClick={() => {
                                setGetStartedHidden(me.id, false);
                                navigate('/');
                            }}
                        >
                            Show the Get started checklist
                        </SspartButton>
                    )}
                </Box>
            </SettingsSection>

            <SettingsSection
                title="Report a bug"
                subtitle="Found something broken? Open the tracker below."
            >
                <SspartButton icon='external' href={FEEDBACK_URL} target="_blank">
                    Open GitHub Issues
                </SspartButton>
            </SettingsSection>

            <SettingsSection title="Credits">
                <Box sx={GRID_SX}>
                    <FactRow label="Made by">
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
                            <Attribution prefix={null} height={28} />
                            <ExternalLink href="mailto:sspart.org@gmail.com">
                                sspart.org@gmail.com
                            </ExternalLink>
                        </Box>
                    </FactRow>
                    <FactRow label="Thanks">
                        <Plain>
                            To everyone who tested early builds and filed issues, and to the
                            open-source community Atlas stands on.
                        </Plain>
                    </FactRow>
                </Box>
            </SettingsSection>
        </Box>
    );
}
