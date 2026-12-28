import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { StatusChip } from './StatusChip.js';
import { AgentChip } from './AgentChip.js';
import { KindIcon } from './KindIcon.js';
import { LiveDot } from './LiveDot.js';
import { TOUCH } from '../theme/tokens.js';
import { COLOR } from '../theme/colors.js';
import type { WorkItemTableRow } from './WorkItemTable.js';
import type { AgentSummary } from '../api/types.js';

const MONO = '"JetBrains Mono", monospace';

interface Props {
    title?: string;
    rows: WorkItemTableRow[];
    agentsById: Map<string, AgentSummary>;
    ownerName: string;
    ownerAccent: string;
    onRowClick: (row: WorkItemTableRow) => void;
    emptyMessage?: string | undefined;
    headerRight?: ReactNode;
}

function kindBg(kind: string): string {
    switch (kind) {
        case 'task':
            return 'rgba(0,185,255,.12)';
        case 'sub_task':
            return 'rgba(49,171,70,.12)';
        default:
            return COLOR.neutral.bg;
    }
}

export function MobileWorkItemList({
    title,
    rows,
    agentsById,
    ownerName,
    ownerAccent,
    onRowClick,
    emptyMessage,
    headerRight,
}: Props) {
    return (
        <Box
            sx={{
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                overflow: 'hidden',
            }}
        >
            {title && (
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 0.75,
                        px: 2,
                        py: 1.5,
                        borderBottom: `1px solid ${COLOR.border.base}`,
                    }}
                >
                    <Typography
                        sx={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: COLOR.text.secondary
                        }}
                    >
                        {title}
                    </Typography>
                    <Typography
                        sx={{ fontSize: 12, fontFamily: MONO, color: COLOR.text.secondary }}
                    >
                        · {rows.length}
                    </Typography>
                    {headerRight ? <Box sx={{ ml: 'auto' }}>{headerRight}</Box> : null}
                </Box>
            )}

            {rows.length === 0 ? (
                <Box sx={{ py: 5, textAlign: 'center' }}>
                    <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                        {emptyMessage ?? `No items yet.`}
                    </Typography>
                </Box>
            ) : (
                rows.map((row, i) => {
                    const assignee = row.assignee_agent_id
                        ? (agentsById.get(row.assignee_agent_id) ?? null)
                        : null;
                    const isLive = row.status === 'in_progress';
                    return (
                        <Box
                            key={row.id}
                            role="button"
                            onClick={() => onRowClick(row)}
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1.5,
                                px: 2,
                                py: 1.5,
                                minHeight: TOUCH.rowMin,
                                borderBottom:
                                    i === rows.length - 1
                                        ? 'none'
                                        : `1px solid ${COLOR.border.base}`,
                                cursor: 'pointer',
                                transition: 'background 120ms ease',
                                '&:active': { background: COLOR.neutral.bg },
                            }}
                        >
                            <Box
                                sx={{
                                    width: 40,
                                    height: 40,
                                    borderRadius: '10px',
                                    background: kindBg(row.kind),
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexShrink: 0,
                                }}
                            >
                                <KindIcon kind={row.kind} size={18} />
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
                                <Box
                                    sx={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        gap: 0.5,
                                    }}
                                >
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
                                        {row.shortId}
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
                                            agent={{ name: ownerName, accent_color: ownerAccent }}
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
                            </Box>
                        </Box>
                    );
                })
            )}
        </Box>
    );
}
