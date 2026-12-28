import { useState, useMemo } from 'react';
import type { IssueType } from '@atlas/shared';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import { COLOR } from '../../theme/colors.js';
import type { AwaitingItem } from '../../api/types.js';
import { AwaitingYouRow } from './AwaitingYouRow.js';
import { FormHeading } from '../../components/FormHeading.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartSkeleton } from '@sspart/ui/loading';

import { SspartSelect } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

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
                <Box
                    sx={{
                        width: { xs: '100%', sm: 'auto' }
                    }}>
                    <SspartSelect
                        aria-label='Filter Awaiting You by type'
                        value={filter}
                        onChange={(v) => setFilter(v as FilterValue)}
                        options={[{
                            value: "all",
                            label: 'All types'
                        }, {
                            value: "task",
                            label: 'Tasks'
                        }, {
                            value: "sub_task",
                            label: 'Sub-tasks'
                        }]} />
                </Box>
            </Box>

            <Box sx={{ borderBottom: `1px solid ${COLOR.border.base}`, mt: 2 }} />

            {isLoading ? (
                <Box sx={{ pt: 1 }}>
                    {[1, 2, 3].map((i) => (
                        <Box
                            key={i}
                            sx={{
                                mb: 1
                            }}>
                            <SspartSkeleton variant='rect' height={64} />
                        </Box>
                    ))}
                </Box>
            ) : filtered.length === 0 ? (
                <Box sx={{ py: 4, textAlign: 'center' }}>
                    <Box
                        component="span"
                        aria-hidden="true"
                        sx={{
                            display: 'block',
                            color: COLOR.text.secondary,
                            mb: 1
                        }}>
                        <SspartIcon name='check-circle' size={48} />
                    </Box>
                    <SspartText
                        tone='secondary'
                        weight={600}
                        sx={{
                            mb: 0.5
                        }}>
                        Nothing awaiting your review
                    </SspartText>
                    <SspartText variant='caption' tone='secondary' as='p'>
                        Agents are handling everything in progress.
                    </SspartText>
                </Box>
            ) : (
                <Box>
                    {filtered.map((row) => (
                        <AwaitingYouRow key={row.id} row={row} />
                    ))}
                    {filter === 'all' && typeof total === 'number' && total > rows.length && (
                        <SspartText
                            variant='caption'
                            tone='secondary'
                            align='center'
                            as='p'
                            sx={{
                                pt: 1
                            }}>
                            Showing {rows.length} of {total} — open Tasks to see the rest.
                        </SspartText>
                    )}
                </Box>
            )}
        </Paper>
    );
}
