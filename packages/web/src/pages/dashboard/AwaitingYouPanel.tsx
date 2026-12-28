import { useState, useMemo } from 'react';
import type { IssueType } from '@atlas/shared';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import Select from '@mui/material/Select';
import MenuItem from '@mui/material/MenuItem';
import Skeleton from '@mui/material/Skeleton';
import { COLOR } from '../../theme/colors.js';
import type { AwaitingItem } from '../../api/types.js';
import { AwaitingYouRow } from './AwaitingYouRow.js';
import { FormHeading } from '../../components/FormHeading.js';

interface IAwaitingYouPanelProps {
    rows: AwaitingItem[];
    isLoading: boolean;
    /** True count server-side. `rows` is capped at 20 by the API, so without
     *  this the panel silently drops the overflow with nothing to say so. */
    total?: number;
}

type FilterValue = 'all' | IssueType;

const MONO_FONT = '"JetBrains Mono", monospace';

export function AwaitingYouPanel({ rows, isLoading, total }: IAwaitingYouPanelProps) {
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
                    // xs: title row + filter Select stacked, filter goes
                    //     full-width so it isn't crammed next to the title.
                    // sm+: title on left, filter on right, single row.
                    flexDirection: { xs: 'column', sm: 'row' },
                    alignItems: { xs: 'stretch', sm: 'center' },
                    justifyContent: 'space-between',
                    gap: { xs: 0.75, sm: 1 },
                    minHeight: 32,
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormHeading>Awaiting You</FormHeading>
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
                    inputProps={{ 'aria-label': 'Filter Awaiting You by type' }}
                    sx={{
                        borderRadius: '6px',
                        fontSize: 13,
                        color: COLOR.text.primary,
                        width: { xs: '100%', sm: 'auto' },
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
                        check_circle
                    </Box>
                    <Typography
                        sx={{ fontSize: 14, fontWeight: 600, color: COLOR.text.secondary, mb: 0.5 }}
                    >
                        Nothing awaiting your review
                    </Typography>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        Agents are handling everything in progress.
                    </Typography>
                </Box>
            ) : (
                <Box>
                    {filtered.map((row) => (
                        <AwaitingYouRow key={row.id} row={row} />
                    ))}
                    {filter === 'all' && typeof total === 'number' && total > rows.length && (
                        <Typography
                            sx={{
                                fontSize: 12,
                                color: COLOR.text.secondary,
                                pt: 1,
                                textAlign: 'center',
                            }}
                        >
                            Showing {rows.length} of {total} — open Tasks to see the rest.
                        </Typography>
                    )}
                </Box>
            )}
        </Paper>
    );
}
