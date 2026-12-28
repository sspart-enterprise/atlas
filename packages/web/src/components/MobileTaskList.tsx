import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import type { ITaskListItem, IProject } from '@atlas/shared';
import { StatusChip } from './StatusChip.js';
import { AgentChip } from './AgentChip.js';
import { ProjectTag } from './ProjectTag.js';
import { LiveDot } from './LiveDot.js';
import { TestItemTag } from './TestItemTag.js';
import { TOUCH } from '../theme/tokens.js';
import { COLOR } from '../theme/colors.js';
import { ShowMoreButton, usePaged } from './ShowMore.js';
import type { AgentSummary } from '../api/types.js';
import { useUserChips } from '../hooks/useTeam.js';

interface Props {
    rows: ITaskListItem[];
    projects: IProject[];
    agents: AgentSummary[];
    ownerName: string;
    ownerAccent: string;
}

const MONO = '"JetBrains Mono", monospace';

export function MobileTaskList({ rows, projects, agents, ownerName, ownerAccent }: Props) {
    const navigate = useNavigate();
    const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
    const agentsById = useMemo(() => new Map(agents.map((w) => [w.id, w])), [agents]);
    const paged = usePaged(rows);
    const ownerOf = useUserChips();

    if (rows.length === 0) {
        return (
            <Box
                sx={{
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '12px',
                    py: 6,
                    textAlign: 'center',
                }}
            >
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                    No tasks match this view.
                </Typography>
            </Box>
        );
    }

    return (
        <>
            <Box
                sx={{
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '12px',
                    overflow: 'hidden',
                }}
            >
                {paged.visible.map((row, i) => {
                    const project = projectsById.get(row.project_id);
                    const assignee = row.assignee_agent_id
                        ? (agentsById.get(row.assignee_agent_id) ?? null)
                        : null;
                    const isLive = row.status === 'in_progress';
                    return (
                        <ButtonBase
                            key={row.id}
                            component="div"
                            onClick={() => navigate(`/tasks/${row.id}`)}
                            sx={{
                                width: '100%',
                                textAlign: 'left',
                                justifyContent: 'flex-start',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1.5,
                                px: 2,
                                py: 1.5,
                                minHeight: TOUCH.rowMin,
                                borderBottom:
                                    i === paged.visible.length - 1
                                        ? 'none'
                                        : `1px solid ${COLOR.border.base}`,
                                cursor: 'pointer',
                                '&:active': { background: COLOR.neutral.bg },
                            }}
                        >
                            <Box
                                sx={{
                                    width: 40,
                                    height: 40,
                                    borderRadius: '10px',
                                    background: 'rgba(0,185,255,.12)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexShrink: 0,
                                }}
                            >
                                <Box
                                    component="span"
                                    className="material-symbols-rounded"
                                    aria-hidden="true"
                                    sx={{ fontSize: 20, color: COLOR.brand.fg }}
                                >
                                    flag
                                </Box>
                            </Box>
                            <Box
                                sx={{
                                    flex: 1,
                                    minWidth: 0,
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 0.75,
                                }}
                            >
                                {/* Row 1: title (≤2 lines) + live-dot anchored top-right */}
                                <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
                                    <Typography
                                        sx={{
                                            flex: 1,
                                            minWidth: 0,
                                            fontSize: 14,
                                            fontWeight: 600,
                                            color: COLOR.text.primary,
                                            lineHeight: 1.35,
                                            display: '-webkit-box',
                                            WebkitLineClamp: 2,
                                            WebkitBoxOrient: 'vertical',
                                            overflow: 'hidden',
                                        }}
                                    >
                                        {row.title}
                                    </Typography>
                                    {row.is_test && (
                                        <Box sx={{ pt: '3px' }}>
                                            <TestItemTag />
                                        </Box>
                                    )}
                                    {isLive && (
                                        <Box sx={{ pt: '6px', flexShrink: 0 }}>
                                            <LiveDot size={8} />
                                        </Box>
                                    )}
                                </Box>
                                {/* Row 2: shortId · assignee icon · status (single line) */}
                                <Box
                                    sx={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 0.625,
                                        flexWrap: 'nowrap',
                                        minWidth: 0,
                                        overflow: 'hidden',
                                    }}
                                >
                                    <Typography
                                        sx={{
                                            fontFamily: MONO,
                                            fontSize: 11,
                                            lineHeight: 1,
                                            color: COLOR.brand.fg,
                                            fontWeight: 500,
                                            flexShrink: 0,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            height: 16,
                                        }}
                                    >
                                        {row.id}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            fontSize: 11,
                                            lineHeight: 1,
                                            color: COLOR.text.secondary,
                                            flexShrink: 0,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            height: 16,
                                        }}
                                    >
                                        ·
                                    </Typography>
                                    {assignee ? (
                                        <AgentChip agent={assignee} size="xs" showName={false} />
                                    ) : (
                                        <AgentChip
                                            agent={{
                                                name: ownerOf(row.owner_user_id)?.name ?? ownerName,
                                                accent_color: ownerOf(row.owner_user_id)?.accent_color ?? ownerAccent,
                                            }}
                                            size="xs"
                                            showName={false}
                                        />
                                    )}
                                    <Typography
                                        sx={{
                                            fontSize: 11,
                                            lineHeight: 1,
                                            color: COLOR.text.secondary,
                                            flexShrink: 0,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            height: 16,
                                        }}
                                    >
                                        ·
                                    </Typography>
                                    <Box sx={{ minWidth: 0, overflow: 'hidden' }}>
                                        <StatusChip status={row.status} size="xs" />
                                    </Box>
                                </Box>
                                {/* Row 3: project pill (Task-only) */}
                                {project && (
                                    <Box sx={{ display: 'flex', minWidth: 0 }}>
                                        <ProjectTag
                                            projectId={project.id}
                                            name={project.name}
                                            clickable
                                        />
                                    </Box>
                                )}
                            </Box>
                        </ButtonBase>
                    );
                })}
            </Box>
            <ShowMoreButton remaining={paged.remaining} onMore={paged.more} />
        </>
    );
}
