import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import type { IProject, IProjectRepo } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { ProjectRowMenu } from './ProjectRowMenu.js';

const MONO_FONT = '"JetBrains Mono", monospace';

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

function Counter({ value, label }: { value: number | null; label: string }) {
    return (
        <Stack
            direction="row"
            spacing={0.5}
            sx={{
                alignItems: 'baseline',
            }}
        >
            <Typography sx={{ fontSize: 14, fontWeight: 600, color: COLOR.text.primary }}>
                {value === null ? '—' : value}
            </Typography>
            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>{label}</Typography>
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
                    <Typography
                        variant='h6'
                        component="h2"
                        sx={{
                            fontSize: 16,
                            fontWeight: 600,
                            color: COLOR.text.primary,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {project.name}
                    </Typography>
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, flexShrink: 0 }}>
                    <Chip
                        size="small"
                        label={displayId}
                        sx={{
                            bgcolor: COLOR.neutral.bg,
                            color: COLOR.text.secondary,
                            fontFamily: MONO_FONT,
                            fontSize: '0.6875rem',
                            fontWeight: 600,
                            height: 22,
                            minWidth: 56,
                            '& .MuiChip-label': { px: 0.75 },
                        }}
                    />
                    <ProjectRowMenu projectId={project.id} onDelete={onDelete} />
                </Box>
            </Box>

            {/* Every repo the project holds, none primary (ADR 0018) */}
            <Tooltip title={repos.map((r) => r.git_url || r.git_path).join('\n')}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 2, minWidth: 0 }}>
                    <SspartIcon
                        name='link'
                        size={14}
                        style={{
                            color: COLOR.text.secondary
                        }} />
                    <Typography
                        sx={{
                            fontFamily: MONO_FONT,
                            fontSize: 13,
                            color: COLOR.text.secondary,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {repoNames(repos)}
                    </Typography>
                    <Typography
                        sx={{
                            fontFamily: MONO_FONT,
                            fontSize: 12,
                            color: COLOR.text.secondary,
                            flexShrink: 0,
                            ml: 'auto',
                        }}
                    >
                        {repoCountLabel(repos.length)}
                    </Typography>
                </Box>
            </Tooltip>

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
                    <Chip
                        size="small"
                        label={project.team_name}
                        aria-label={`Team ${project.team_name}`}
                        sx={{
                            ml: 'auto !important',
                            bgcolor: COLOR.neutral.bg,
                            color: COLOR.text.secondary,
                            height: 22,
                        }}
                    />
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
                <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                    Last activity {relativeTime(project.last_activity_at)}
                </Typography>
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
