// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/api.js';
import { COLOR } from '../theme/colors.js';
import type { IToolCatalogGroup } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { Link as RouterLink } from 'react-router-dom';
import { SspartButton } from '@sspart/ui/button';
import { SspartSkeleton } from '@sspart/ui/loading';
import { SspartText, SspartCard } from '@sspart/ui/layout';

import { SspartEmptyState } from '@sspart/ui/feedback';

const GROUP_LABELS: Record<string, string> = {
    SEARCH: 'Search',
    AGENTS: 'Agents',
    ITEMS: 'Items',
    PROJECTS: 'Projects',
    REMINDERS: 'Reminders',
    NOTIFICATIONS: 'Notifications',
    WORKFLOWS: 'Workflows',
    REVIEW: 'Review',
};

function prettyGroupLabel(key: string): string {
    return GROUP_LABELS[key] ?? key.replace(/_/g, ' ').toLowerCase();
}

export function McpTools() {
    useSetPageTitle('MCP Tools');
    const { data, isLoading, isError } = useQuery({
        queryKey: ['tool-catalog'],
        queryFn: () => api.toolCatalog.get(),
    });

    const groups: IToolCatalogGroup[] = data?.groups ?? [];
    const totalTools = groups.reduce((sum, g) => sum + g.tools.length, 0);

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="build"
                title="MCP Tools"
                breadcrumbs={[{ label: 'Agents', href: '/agents' }, { label: 'MCP Tools' }]}
                subtitle={
                    <>
                        Read-only directory of every Atlas tool. Agents in runs load a few directly
                        and find the rest with search_tools; managing agents and workflows is for the
                        Atlas Assistant (Chat) only.
                        {!isLoading && !isError && totalTools > 0 && (
                            <Box component="span" sx={{ display: 'block', mt: 0.5 }}>
                                {totalTools} tools · {groups.length} categories
                            </Box>
                        )}
                    </>
                }
            />

            {isError && (
                <Box
                    sx={{
                        border: `1px solid ${COLOR.border.base}`,
                        borderRadius: '8px',
                        p: 2,
                        color: COLOR.error.fg,
                        fontSize: 13,
                    }}
                >
                    Failed to load tool catalog. Try refreshing the page.
                </Box>
            )}

            {isLoading && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
                    {[0, 1, 2].map((i) => (
                        <Box key={i}>
                            <Box
                                sx={{
                                    mb: 1
                                }}>
                                <SspartSkeleton width={140} height={24} />
                            </Box>
                            <Box
                                sx={{
                                    mb: 0.5
                                }}>
                                <SspartSkeleton variant='rect' height={56} />
                            </Box>
                            <Box
                                sx={{
                                    mb: 0.5
                                }}>
                                <SspartSkeleton variant='rect' height={56} />
                            </Box>
                            <SspartSkeleton variant='rect' height={56} />
                        </Box>
                    ))}
                </Box>
            )}

            {!isLoading && !isError && groups.length > 0 && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {groups.map((group) => (
                        <Box key={group.group_name}>
                            <Box
                                sx={{
                                    display: 'flex',
                                    alignItems: 'baseline',
                                    justifyContent: 'space-between',
                                    mb: 2,
                                    pb: 0.75,
                                    borderBottom: `1px solid ${COLOR.border.base}`,
                                }}
                            >
                                <SspartText variant='caption2' tone='secondary' weight={600} as='p'>
                                    {prettyGroupLabel(group.group_name)}
                                </SspartText>
                                <SspartText variant='caption2' tone='secondary' mono as='p'>
                                    {group.tools.length}
                                </SspartText>
                            </Box>

                            <Box
                                sx={{
                                    border: `1px solid ${COLOR.border.base}`,
                                    borderRadius: '8px',
                                    overflow: 'hidden',
                                    bgcolor: COLOR.bg.elevated,
                                }}
                            >
                                {group.tools.map((tool, idx) => (
                                    <Box
                                        key={tool.tool_name}
                                        sx={{
                                            display: 'grid',
                                            gridTemplateColumns: {
                                                xs: '1fr',
                                                md: 'minmax(220px, 1fr) 2.5fr',
                                            },
                                            gap: { xs: 0.25, md: 2 },
                                            alignItems: 'baseline',
                                            px: { xs: 1, md: 1.5 },
                                            py: 1,
                                            borderBottom:
                                                idx === group.tools.length - 1
                                                    ? 'none'
                                                    : `1px solid ${COLOR.border.base}`,
                                            transition: 'background-color 150ms ease',
                                            '&:hover': { bgcolor: COLOR.neutral.bg },
                                        }}
                                    >
                                        <SspartText
                                            variant='body3'
                                            weight={500}
                                            mono
                                            sx={{
                                                wordBreak: 'break-word'
                                            }}>
                                            {tool.tool_name}
                                        </SspartText>
                                        <SspartText variant='body3' tone='secondary'>
                                            {tool.description}
                                        </SspartText>
                                    </Box>
                                ))}
                            </Box>
                        </Box>
                    ))}
                </Box>
            )}

            {!isLoading && !isError && groups.length === 0 && (
                <SspartCard>
                    <SspartEmptyState
                        titleAs='p'
                        icon='code'
                        title="No MCP tools registered"
                        description="Agents call Atlas through these tools. They appear once the MCP server is running."
                        action={
                            <SspartButton tone='neutral' variant='outline' component={RouterLink} to="/about">
                                About
                            </SspartButton>
                        } />
                </SspartCard>
            )}
        </Box>
    );
}
