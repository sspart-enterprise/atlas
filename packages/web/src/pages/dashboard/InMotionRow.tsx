// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { useNavigate } from 'react-router-dom';
import type { IssueType } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import type { QueueItem } from '../../api/types.js';
import { StatusPill } from './StatusPill.js';
import { itemPath } from '../../utils/itemPath.js';
import type { AgentSummary } from '../../api/types.js';
import { keyActivate } from '../../utils/keyActivate.js';
import { SspartIcon } from '@sspart/ui/icon';

import { iconFor } from '../../theme/icons.js';
import { SspartText } from '@sspart/ui/layout';

interface IInMotionRowProps {
    row: QueueItem;
    agent: AgentSummary | undefined;
}

// Glyph by agent name. Agent glyphs aren't stored on IAgent
// (agents are a fixed, seeded set keyed by name), so the mapping lives here.
const GLYPH_BY_AGENT_NAME: Record<string, string> = {
    'PO Writer': 'description',
    'Spec Writer': 'article',
    Coder: 'code',
    'QA Writer': 'bug_report',
    'Digital Marketer': 'campaign',
    'SEO Expert': 'search',
    'Tech Writer': 'menu_book',
    'API Docs Writer': 'api',
    'UI/UX Designer': 'brush',
    Wireframer: 'dashboard_customize',
};

function shortId(_type: IssueType, id: string): string {
    return id;
}

function relativeDuration(updatedAt: string): string {
    const diffMs = Date.now() - new Date(updatedAt).getTime();
    if (Number.isNaN(diffMs)) return '';
    const diffMin = Math.floor(diffMs / 60_000);
    if (diffMin < 60) return `${diffMin} m running`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} h running`;
    const diffDay = Math.floor(diffHr / 24);
    return `${diffDay} d running`;
}

export function InMotionRow({ row, agent }: IInMotionRowProps) {
    const navigate = useNavigate();
    const accent = agent?.accent_color ?? row.accent_color ?? COLOR.text.primary;
    const glyph = agent ? (GLYPH_BY_AGENT_NAME[agent.name] ?? 'smart_toy') : 'smart_toy';
    const duration = relativeDuration(row.updated_at);

    return (
        <Box
            onClick={() => navigate(itemPath(row.issue_type, row.id))}
            {...keyActivate(() => navigate(itemPath(row.issue_type, row.id)), 'link')}
            sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1.5,
                py: 1.25,
                px: 1.5,
                mx: -1.5,
                minHeight: 72,
                cursor: 'pointer',
                transition: 'background 150ms ease',
                '&:hover': { bgcolor: COLOR.neutral.bg },
                '&:not(:last-of-type)': { borderBottom: `1px solid ${COLOR.border.base}` },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, minWidth: 0, flex: 1 }}>
                <Box
                    sx={{
                        width: 24,
                        height: 24,
                        borderRadius: '9999px',
                        bgcolor: accent,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: COLOR.brand.onFill,
                        flexShrink: 0,
                        mt: '2px',
                    }}
                >
                    <SspartIcon name={iconFor(glyph)} size={16} />
                </Box>
                <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Box
                        sx={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 0.5,
                            minWidth: 0,
                            overflow: 'hidden',
                        }}
                    >
                        <SspartText
                            weight={600}
                            sx={{
                                whiteSpace: 'nowrap',
                                flexShrink: 0
                            }}>
                            {agent?.name ?? row.agent_name ?? 'Unassigned'}
                        </SspartText>
                        <Box
                            component="span"
                            sx={{
                                color: COLOR.text.secondary,
                                fontSize: 12,
                                lineHeight: 1,
                                flexShrink: 0,
                            }}
                        >
                            •
                        </Box>
                        <SspartText variant='caption2' tone='secondary' mono truncate as='p'>
                            {shortId(row.issue_type, row.id)}
                        </SspartText>
                    </Box>
                    <SspartText
                        truncate
                        sx={{
                            mt: 0.5
                        }}>
                        {row.title}
                    </SspartText>
                </Box>
            </Box>
            <Box
                sx={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 0.5,
                    flexShrink: 0,
                }}
            >
                <StatusPill status={row.status} />
                {duration && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        <SspartIcon
                            name='clock'
                            size={14}
                            style={{
                                color: COLOR.brand.fg
                            }} />
                        <SspartText variant='caption2' tone='brand' mono as='p'>
                            {duration}
                        </SspartText>
                    </Box>
                )}
            </Box>
        </Box>
    );
}
