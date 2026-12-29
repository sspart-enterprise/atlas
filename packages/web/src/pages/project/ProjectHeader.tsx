// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { memo } from 'react';
import Box from '@mui/material/Box';
import type { IProject, IProjectRepo } from '@atlas/shared';
import { Breadcrumb } from '../../components/index.js';
import { VISUALLY_HIDDEN } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { ProjectActionsMenu } from './ProjectActionsMenu.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { PAGE_TITLE_SX } from '../../components/PageHeader.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    project: IProject;
    /** ADR 0018 — the project's repos; 0..N, all equal. */
    repos: IProjectRepo[];
    displayId: string;
    guardrailsActive: boolean;
    lastActivity: string;
    onRename: () => void;
    onEditGuardrails: () => void;
    onViewRepos: () => void;
    onManageSecrets: () => void;
    onDelete: () => void;
    // Theme 09b — AI-Readiness Agent trigger
    onGenerateAiScaffold?: () => void;
    aiScaffoldEnabled?: boolean;
}

const MONO = '"JetBrains Mono", monospace';

const PILL_SX = {
    display: 'inline-flex',
    alignItems: 'center',
    height: 22,
    px: 0.625,
    borderRadius: '6px',
    background: COLOR.neutral.bg,
    color: COLOR.text.primary,
    fontFamily: MONO,
    fontSize: 11.5,
    fontWeight: 500,
} as const;

function repoCountLabel(n: number): string {
    if (n === 0) return 'Add a repo';
    return n === 1 ? '1 repo' : `${n} repos`;
}

export const ProjectHeader = memo(function ProjectHeader({
    project,
    repos,
    displayId,
    guardrailsActive,
    lastActivity,
    onRename,
    onEditGuardrails,
    onViewRepos,
    onManageSecrets,
    onDelete,
    onGenerateAiScaffold,
    aiScaffoldEnabled,
}: Props) {
    const { canAdmin } = useProjectRole(project.id);
    return (
        <Box sx={{ mb: 2.5 }}>
            {/* the phone's top bar already shows the project name + "Project" subtitle;
                the breadcrumb's last segment would repeat that. Hide on small. */}
            <Box sx={{ display: { xs: 'none', md: 'block' } }}>
                <Breadcrumb
                    items={[{ label: 'Projects', href: '/projects' }, { label: project.name }]}
                />
            </Box>

            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Box
                        sx={{
                            display: 'flex',
                            alignItems: 'baseline',
                            gap: 1,
                            mb: 0.75,
                            flexWrap: 'wrap',
                        }}
                    >
                        <SspartText
                            as='h1'
                            sx={(theme) => ({
                                ...PAGE_TITLE_SX,
                                // Out of sight on mobile — the phone's top bar already shows the project
                                // name — but still the page's h1 for screen readers (display:none
                                // left the phone page with no heading at all).
                                [theme.breakpoints.down('md')]: VISUALLY_HIDDEN,
                            })}
                        >
                            {project.name}
                        </SspartText>
                        <SspartText variant='caption' tone='secondary' mono as='p'>
                            {displayId}
                        </SspartText>
                    </Box>

                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, flexWrap: 'wrap' }}>
                        {/* ADR 0018 — a project holds 0..N equal repos, so the
                            header counts them and sends you to the Repos tab.
                            It used to special-case exactly one repo and print
                            its URL + branch, which read as "the project's
                            repo"; with a repo-less project now the normal
                            first state, the old "no repo URL set" was a dead
                            end on every new project. */}
                        <Box
                            component="button"
                            type="button"
                            onClick={onViewRepos}
                            sx={{ ...PILL_SX, border: 'none', cursor: 'pointer' }}
                        >
                            {repoCountLabel(repos.length)}
                        </Box>

                        {guardrailsActive && (
                            <Box
                                component="button"
                                type="button"
                                onClick={onEditGuardrails}
                                sx={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 0.375,
                                    height: 22,
                                    px: 0.625,
                                    border: 'none',
                                    borderRadius: '6px',
                                    background: 'rgba(70,33,124,.08)',
                                    color: COLOR.brand.fg,
                                    fontSize: 11.5,
                                    fontWeight: 600,
                                    fontFamily: 'inherit',
                                    textDecoration: 'none',
                                    cursor: 'pointer',
                                    '&:hover': { background: 'rgba(70,33,124,.14)' },
                                }}
                            >
                                <SspartIcon name='shield' size={14} />
                                Guard-rails active
                            </Box>
                        )}

                        <SspartText variant='caption' tone='secondary' as='p'>
                            Last activity {lastActivity}
                        </SspartText>
                    </Box>
                </Box>

                {/* Every item but "Edit guard-rails" is a project-admin write. */}
                {canAdmin && (
                    <ProjectActionsMenu
                        onRename={onRename}
                        onEditGuardrails={onEditGuardrails}
                        onManageSecrets={onManageSecrets}
                        onDelete={onDelete}
                        {...(onGenerateAiScaffold ? { onGenerateAiScaffold } : {})}
                        {...(aiScaffoldEnabled !== undefined ? { aiScaffoldEnabled } : {})}
                    />
                )}
            </Box>
        </Box>
    );
});
