import type { IssueType } from '@atlas/shared';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { Link as RouterLink } from 'react-router-dom';
import { COLOR } from '../../theme/colors.js';
import { formatCostUsd, formatTokenCount } from '../../utils/formatCost.js';
import { formatAbsolute } from '../../utils/time.js';
import { Card, ChartEmpty, ChartTitle, CHART_COLORS, ITEM_TYPE_LABEL, MONO } from './_chrome.js';
import { agentRunPath } from '../../utils/itemPath.js';

interface TopRun {
    run_id: string;
    agent_id: string;
    agent_name: string;
    issue_id: string | null;
    issue_type: string;
    total_cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    created_at: string;
}

export function TopRunsTable({
    topRuns,
    topRunsMaxCost,
}: {
    topRuns: TopRun[];
    topRunsMaxCost: number;
}) {
    const grid = '36px 1fr 120px 90px 90px 90px 110px';
    if (topRuns.length === 0) {
        return (
            <Card>
                <ChartTitle
                    title="Top runs by cost"
                    sub="Top 10 completed runs in this window, by spend."
                />
                <ChartEmpty
                    label="No completed runs in this window"
                    sub="Top runs are picked from agents whose runs completed within this window."
                />
            </Card>
        );
    }
    return (
        <Card>
            <ChartTitle
                title="Top runs by cost"
                sub={`Top ${topRuns.length} run${topRuns.length === 1 ? '' : 's'} by spend in this window · click an agent to open the run.`}
            />
            <Box sx={{ overflowX: 'auto' }}>
                <Box sx={{ minWidth: 700 }}>
                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: grid,
                            gap: 1,
                            pb: 0.75,
                            mb: 0.5,
                            borderBottom: `1px solid ${COLOR.border.base}`,
                        }}
                    >
                        {['#', 'Agent / Item', 'Cost', 'Input', 'Output', 'Cached', 'Time'].map(
                            (h) => (
                                <Typography
                                    key={h}
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 10.5,
                                        fontWeight: 600,
                                        color: COLOR.text.secondary
                                    }}
                                >
                                    {h}
                                </Typography>
                            )
                        )}
                    </Box>
                    {topRuns.map((run, idx) => {
                        const intensity =
                            topRunsMaxCost > 0 ? run.total_cost_usd / topRunsMaxCost : 0;
                        const rank = idx + 1;
                        const isPodium = rank <= 3;
                        return (
                            <Box
                                key={run.run_id}
                                sx={{
                                    position: 'relative',
                                    display: 'grid',
                                    gridTemplateColumns: grid,
                                    gap: 1,
                                    py: 0.75,
                                    borderBottom: `1px solid ${COLOR.border.base}`,
                                    '&:last-of-type': { borderBottom: 'none' },
                                    '&::before': {
                                        content: '""',
                                        position: 'absolute',
                                        left: 0,
                                        right: 0,
                                        bottom: 0,
                                        height: 2,
                                        background: `linear-gradient(90deg, ${CHART_COLORS.cost} 0%, ${CHART_COLORS.output} 100%)`,
                                        transform: `scaleX(${intensity})`,
                                        transformOrigin: 'left center',
                                        opacity: 0.18,
                                        transition: 'opacity 200ms ease',
                                    },
                                    '&:hover': {
                                        background: COLOR.neutral.bg,
                                        '&::before': { opacity: 0.5 },
                                    },
                                    transition: 'background 120ms ease',
                                }}
                            >
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 12.5,
                                        fontWeight: 700,
                                        color: isPodium ? CHART_COLORS.cost : COLOR.text.secondary,
                                        letterSpacing: '0.05em',
                                        fontVariantNumeric: 'tabular-nums',
                                    }}
                                >
                                    {String(rank).padStart(2, '0')}
                                </Typography>
                                <Box sx={{ minWidth: 0 }}>
                                    <Typography
                                        component={RouterLink}
                                        to={agentRunPath(run.agent_id, run.run_id)}
                                        sx={{
                                            fontSize: 13,
                                            fontWeight: 600,
                                            color: CHART_COLORS.cost,
                                            textDecoration: 'none',
                                            '&:hover': { textDecoration: 'underline' },
                                            display: 'block',
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                            whiteSpace: 'nowrap',
                                        }}
                                    >
                                        {run.agent_name}
                                    </Typography>
                                    {run.issue_id && (
                                        <Typography
                                            sx={{
                                                fontSize: 11,
                                                color: COLOR.text.secondary,
                                                fontFamily: MONO,
                                                mt: 0.125,
                                            }}
                                        >
                                            {ITEM_TYPE_LABEL[run.issue_type as IssueType] ??
                                                run.issue_type}{' '}
                                            · {run.issue_id}
                                        </Typography>
                                    )}
                                </Box>
                                <Typography
                                    sx={{
                                        fontSize: 13,
                                        fontFamily: MONO,
                                        color: COLOR.text.primary,
                                        fontWeight: 700,
                                        fontVariantNumeric: 'tabular-nums',
                                    }}
                                >
                                    {formatCostUsd(run.total_cost_usd)}
                                </Typography>
                                <Typography
                                    sx={{
                                        fontSize: 12,
                                        fontFamily: MONO,
                                        color: COLOR.text.secondary,
                                        fontVariantNumeric: 'tabular-nums',
                                    }}
                                >
                                    {formatTokenCount(run.input_tokens)}
                                </Typography>
                                <Typography
                                    sx={{
                                        fontSize: 12,
                                        fontFamily: MONO,
                                        color: COLOR.text.secondary,
                                        fontVariantNumeric: 'tabular-nums',
                                    }}
                                >
                                    {formatTokenCount(run.output_tokens)}
                                </Typography>
                                <Typography
                                    sx={{
                                        fontSize: 12,
                                        fontFamily: MONO,
                                        color: COLOR.text.secondary,
                                        fontVariantNumeric: 'tabular-nums',
                                    }}
                                >
                                    {formatTokenCount(run.cache_read_tokens)}
                                </Typography>
                                <Typography
                                    sx={{
                                        fontSize: 11,
                                        color: COLOR.text.secondary,
                                        fontFamily: MONO,
                                    }}
                                >
                                    {formatAbsolute(run.created_at)}
                                </Typography>
                            </Box>
                        );
                    })}
                </Box>
            </Box>
        </Card>
    );
}

export default TopRunsTable;
