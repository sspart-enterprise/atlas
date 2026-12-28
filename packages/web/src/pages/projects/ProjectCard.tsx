import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import type { IProject, IProjectRepo } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { ProjectRowMenu } from './ProjectRowMenu.js';

interface IProjectCardProps {
    project: IProject;
    displayId: string;
    /** ADR 0018 — every repo of this project, in order; the list page fetches them all at once. */
    repos: IProjectRepo[];
    taskCount: number;
    subTaskCount: number;
    onDelete: () => void;
}

/**
 * A project holds 0..N equal repos (ADR 0018), so naming them beats showing
 * repos[0]'s URL as if it were "the project's repo" — which is what this card
 * and the Projects table both used to do.
 */
export function repoNames(repos: Pick<IProjectRepo, 'name'>[]): string {
    return repos.length === 0 ? 'No repos' : repos.map((r) => r.name).join(', ');
}

function repoCountLabel(n: number): string {
    if (n === 0) return 'No repos';
    return n === 1 ? '1 repo' : `${n} repos`;
}

import { relativeTime } from '../../utils/time.js';

import { SspartIcon } from '@sspart/ui/icon';

import { SspartTooltip } from '@sspart/ui/feedback';
import { SspartBadge } from '@sspart/ui/data';

import { SspartText } from '@sspart/ui/layout';

function Counter({ value, label }: { value: number | null; label: string }) {
    return (
        <Stack
            direction="row"
            spacing={0.5}
            sx={{
                alignItems: 'baseline',
            }}
        >
            <SspartText weight={600}>
                {value === null ? '—' : value}
            </SspartText>
            <SspartText variant='caption' tone='secondary' as='p'>{label}</SspartText>
        </Stack>
    );
}

export function ProjectCard({
    project,
    displayId,
    repos,
    taskCount,
    subTaskCount,
    onDelete,
}: IProjectCardProps) {
    return (
        <Paper
            elevation={0}
            sx={{
                bgcolor: 'background.paper',
                borderRadius: '12px',
                border: `1px solid ${COLOR.border.base}`,
                p: 3,
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
            }}
        >
            {/* Header row */}
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 1,
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
                    <Box
                        sx={{
                            width: 32,
                            height: 32,
                            borderRadius: '12px',
                            bgcolor: COLOR.neutral.bg,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                        }}
                    >
                        <SspartIcon
                            name='folder-open'
                            size={18}
                            style={{
                                color: COLOR.brand.fg
                            }} />
                    </Box>
                    <SspartText
                        variant='h6'
                        truncate
                        as='h2'
                    >
                        {project.name}
                    </SspartText>
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, flexShrink: 0 }}>
                    <SspartBadge>{displayId}</SspartBadge>
                    <ProjectRowMenu projectId={project.id} onDelete={onDelete} />
                </Box>
            </Box>

            {/* Every repo the project holds, none primary (ADR 0018) */}
            <SspartTooltip title={repos.map((r) => r.git_url || r.git_path).join('\n')}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 2, minWidth: 0 }}>
                    <SspartIcon
                        name='link'
                        size={14}
                        style={{
                            color: COLOR.text.secondary
                        }} />
                    <SspartText variant='body3' tone='secondary' mono truncate>
                        {repoNames(repos)}
                    </SspartText>
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        mono
                        as='p'
                        sx={{
                            flexShrink: 0,
                            ml: 'auto'
                        }}>
                        {repoCountLabel(repos.length)}
                    </SspartText>
                </Box>
            </SspartTooltip>

            {/* Counters */}
            <Stack
                direction="row"
                spacing={2}
                sx={{
                    alignItems: 'center',
                    mt: 2,
                }}
            >
                <Counter value={taskCount} label="tasks" />
                <Counter value={subTaskCount} label="sub-tasks" />
                {project.team_name && (
                    <Box component="span" role="img" aria-label={`Team ${project.team_name}`}>
                        <SspartBadge>{project.team_name}</SspartBadge>
                    </Box>
                )}
            </Stack>

            {/* Divider */}
            <Box sx={{ borderTop: `1px solid ${COLOR.border.base}`, mt: 2, mb: 2 }} />

            {/* Footer */}
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    mt: 'auto',
                }}
            >
                <SspartText variant='caption' tone='secondary' as='p'>
                    Last activity {relativeTime(project.last_activity_at)}
                </SspartText>
                <Box
                    component={RouterLink}
                    to={`/projects/${project.id}`}
                    sx={{
                        color: COLOR.brand.fg,
                        fontWeight: 600,
                        fontSize: 13,
                        textDecoration: 'none',
                        '&:hover': { textDecoration: 'underline' },
                    }}
                >
                    Open →
                </Box>
            </Box>
        </Paper>
    );
}
