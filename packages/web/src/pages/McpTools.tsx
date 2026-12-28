import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/api.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import type { IToolCatalogGroup } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { Link as RouterLink } from 'react-router-dom';
import { EmptyState } from '../components/EmptyState.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartSkeleton } from '@sspart/ui/loading';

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
                breadcrumbs={[{ label: 'Agents', to: '/agents' }, { label: 'MCP Tools' }]}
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
                                <Typography
                                    sx={{
                                        fontSize: 11,
                                        fontWeight: 600,
                                        color: COLOR.text.secondary
                                    }}
                                >
                                    {prettyGroupLabel(group.group_name)}
                                </Typography>
                                <Typography
                                    sx={{
                                        fontFamily: font.mono,
                                        fontSize: 11,
                                        color: COLOR.text.secondary,
                                    }}
                                >
                                    {group.tools.length}
                                </Typography>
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
                                        <Typography
                                            sx={{
                                                fontFamily: font.mono,
                                                fontSize: 13,
                                                color: COLOR.text.primary,
                                                fontWeight: 500,
                                                wordBreak: 'break-word',
                                            }}
                                        >
                                            {tool.tool_name}
                                        </Typography>
                                        <Typography
                                            sx={{
                                                fontSize: 13,
                                                color: COLOR.text.secondary,
                                                lineHeight: 1.6,
                                            }}
                                        >
                                            {tool.description}
                                        </Typography>
                                    </Box>
                                ))}
                            </Box>
                        </Box>
                    ))}
                </Box>
            )}

            {!isLoading && !isError && groups.length === 0 && (
                <EmptyState
                    icon="api"
                    variant="dashed"
                    title="No MCP tools registered"
                    description="Agents call Atlas through these tools. They appear once the MCP server is running."
                    actions={
                        <SspartButton tone='neutral' variant='outline' component={RouterLink} to="/about">
                            About
                        </SspartButton>
                    }
                />
            )}
        </Box>
    );
}
