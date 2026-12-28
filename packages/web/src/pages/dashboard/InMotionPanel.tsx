import { useState, useMemo } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import Select from '@mui/material/Select';
import MenuItem from '@mui/material/MenuItem';
import Skeleton from '@mui/material/Skeleton';
import type { IssueType } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import type { QueueItem } from '../../api/types.js';
import { InMotionRow } from './InMotionRow.js';
import { FormHeading } from '../../components/FormHeading.js';
import type { AgentSummary } from '../../api/types.js';

interface IInMotionPanelProps {
    rows: QueueItem[];
    agents: AgentSummary[];
    isLoading: boolean;
}

type FilterValue = 'all' | IssueType;

const MONO_FONT = '"JetBrains Mono", monospace';

export function InMotionPanel({ rows, agents, isLoading }: IInMotionPanelProps) {
    const agentById = new Map(agents.map((w) => [w.id, w]));
    const [filter, setFilter] = useState<FilterValue>('all');

    const filtered = useMemo(() => {
        if (filter === 'all') return rows;
        return rows.filter((r) => r.issue_type === filter);
    }, [rows, filter]);

    return (
        <Paper
            elevation={0}
            sx={{
                bgcolor: 'background.paper',
                borderRadius: '8px',
                boxShadow: COLOR.shadow.xs,
                p: 2.5,
                display: 'flex',
                flexDirection: 'column',
                width: '100%',
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 1,
                    minHeight: 32,
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormHeading>In Motion</FormHeading>
                    <Box
                        sx={{
                            bgcolor: 'rgba(49,171,70,0.12)',
                            color: COLOR.brand.fg,
                            fontSize: '0.6875rem',
                            fontWeight: 600,
                            padding: '2px 6px',
                            borderRadius: '4px',
                            lineHeight: 1
                        }}
                    >
                        Live
                    </Box>
                    <Box
                        sx={{
                            bgcolor: COLOR.neutral.bg,
                            color: COLOR.text.primary,
                            fontFamily: MONO_FONT,
                            fontSize: '0.6875rem',
                            fontWeight: 600,
                            padding: '2px 8px',
                            borderRadius: '999px',
                            lineHeight: 1.4,
                            minWidth: 22,
                            textAlign: 'center',
                        }}
                    >
                        {filtered.length}
                    </Box>
                </Box>
                <Select
                    size="small"
                    variant="outlined"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value as FilterValue)}
                    inputProps={{ 'aria-label': 'Filter In Motion by type' }}
                    sx={{
                        borderRadius: '6px',
                        fontSize: 13,
                        color: COLOR.text.primary,
                        '& .MuiOutlinedInput-notchedOutline': {
                            borderColor: COLOR.border.base,
                        },
                        '&:hover .MuiOutlinedInput-notchedOutline': {
                            borderColor: COLOR.border.base,
                        },
                    }}
                >
                    <MenuItem value="all">All types</MenuItem>
                    <MenuItem value="task">Tasks</MenuItem>
                    <MenuItem value="sub_task">Sub-tasks</MenuItem>
                </Select>
            </Box>

            <Box sx={{ borderBottom: `1px solid ${COLOR.border.base}`, mt: 2 }} />

            {isLoading ? (
                <Box sx={{ pt: 1 }}>
                    {[1, 2, 3].map((i) => (
                        <Skeleton
                            key={i}
                            variant="rectangular"
                            height={64}
                            sx={{ mb: 1, borderRadius: '8px' }}
                        />
                    ))}
                </Box>
            ) : filtered.length === 0 ? (
                <Box sx={{ py: 4, textAlign: 'center' }}>
                    <Box
                        component="span"
                        className="material-symbols-rounded"
                        aria-hidden="true"
                        sx={{
                            fontSize: 48,
                            color: COLOR.text.secondary,
                            display: 'block',
                            mb: 1,
                        }}
                    >
                        hourglass_empty
                    </Box>
                    <Typography
                        sx={{ fontSize: 14, fontWeight: 600, color: COLOR.text.secondary, mb: 0.5 }}
                    >
                        No active work
                    </Typography>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        Assign a task to an agent to get things moving.
                    </Typography>
                </Box>
            ) : (
                <Box>
                    {filtered.map((row) => (
                        <InMotionRow
                            key={row.id}
                            row={row}
                            agent={
                                row.assignee_agent_id
                                    ? agentById.get(row.assignee_agent_id)
                                    : undefined
                            }
                        />
                    ))}
                </Box>
            )}
        </Paper>
    );
}
