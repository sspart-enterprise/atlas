import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import Chip from '@mui/material/Chip';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { api } from '../api/api.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { COLOR } from '../theme/colors.js';
import { MarketplaceAgentCard } from './marketplace/MarketplaceAgentCard.js';
import { BulkInstallBar } from './marketplace/BulkInstallBar.js';
import { runBulkInstall } from './marketplace/bulkInstall.js';
import type { AgentCategory, IMarketplaceAgentSummary } from '@atlas/shared';
import { useToast } from '../hooks/useToast.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useTabParam } from '../hooks/useTabParam.js';
import { usePublishedWorkflows, useWorkflowTemplates } from '../hooks/useWorkflows.js';
import { MarketplaceWorkflows } from './marketplace/MarketplaceWorkflows.js';
import { PageHeader } from '../components/PageHeader.js';

const TABS = ['agents', 'workflows'] as const;

const CATEGORIES: Array<{ key: AgentCategory | 'all'; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'software-dev', label: 'Software-dev' },
    { key: 'marketing', label: 'Marketing' },
    { key: 'content', label: 'Content' },
    { key: 'design', label: 'Design' },
];

export function Marketplace() {
    useSetPageTitle('Marketplace');
    const navigate = useNavigate();
    const toast = useToast();
    // Install is org_admin: members get no checkboxes, no Add, no bulk bar.
    const isAdmin = useCurrentUser()?.org_role === 'admin';
    const queryClient = useQueryClient();
    const [tab, setTab] = useTabParam(TABS, 'agents');
    const templates = useWorkflowTemplates({ enabled: tab === 'workflows' });
    const published = usePublishedWorkflows({ enabled: tab === 'workflows' });

    const [query, setQuery] = useState('');
    const [category, setCategory] = useState<AgentCategory | 'all'>('all');
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const [busy, setBusy] = useState(false);

    const marketplace = useQuery({
        queryKey: ['marketplace', 'list', query, category],
        queryFn: () =>
            api.marketplace.list({
                ...(query ? { q: query } : {}),
                ...(category !== 'all' ? { category } : {}),
                limit: 100,
            }),
        // The Workflows tab reads the catalog through useMarketplaceCatalog;
        // fetching this list there too sent the same request twice.
        enabled: tab === 'agents',
    });

    const grouped = useMemo(() => {
        const byCategory = new Map<AgentCategory, IMarketplaceAgentSummary[]>();
        for (const a of marketplace.data ?? []) {
            const arr = byCategory.get(a.category) ?? [];
            arr.push(a);
            byCategory.set(a.category, arr);
        }
        return byCategory;
    }, [marketplace.data]);

    // Catalog ids the Owner can still add — the only ones that get a checkbox.
    const installableIds = useMemo(
        () => (marketplace.data ?? []).filter((a) => !a.is_installed).map((a) => a.id),
        [marketplace.data]
    );

    const toggleSelected = (id: string) =>
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    const clearSelected = () => setSelected(new Set());
    const selectAllInstallable = () => setSelected(new Set(installableIds));

    const addSelected = async () => {
        const ids = [...selected];
        if (ids.length === 0) return;
        setBusy(true);
        const outcome = await runBulkInstall(ids, (id, opts) =>
            api.marketplace.install(id, opts ?? {})
        );
        await queryClient.invalidateQueries({ queryKey: ['agents'] });
        await queryClient.invalidateQueries({ queryKey: ['marketplace'] });
        // Name the failures and why. A bare count ("2 couldn't be added") is
        // what kept a pruned-model-registry FK violation invisible.
        const failDetail = outcome.failed.map((f) => `${f.id}: ${f.reason}`).join('\n');
        if (outcome.succeeded.length > 0) {
            const n = outcome.succeeded.length;
            const failNote =
                outcome.failed.length > 0
                    ? ` · couldn't add ${outcome.failed.map((f) => f.id).join(', ')}`
                    : '';
            toast.show({
                message: `Added ${n} agent${n === 1 ? '' : 's'}${failNote}`,
                ...(failDetail ? { detail: failDetail } : {}),
            });
            if (outcome.failed.length > 0) {
                // Keep the failures selected so Retry is one click, and stay on
                // the page where the Owner can read why.
                setSelected(new Set(outcome.failed.map((f) => f.id)));
                setBusy(false);
                return;
            }
            // Land on the Agents page with everything freshly installed.
            navigate('/agents');
            return;
        }
        // Nothing installed — keep the failed ids selected so the Owner can retry.
        setSelected(new Set(outcome.failed.map((f) => f.id)));
        setBusy(false);
        toast.show({
            message: "Couldn't add the selected agents",
            ...(failDetail ? { detail: failDetail } : {}),
        });
    };

    const totalCount = marketplace.data?.length ?? 0;
    const upgradeCount = marketplace.data?.filter((a) => a.upgrade_available).length ?? 0;
    const templateCount = templates.data?.length ?? 0;
    const publishedCount = published.data?.length ?? 0;
    const subtitle =
        tab === 'workflows'
            ? `${templateCount} starter workflow${templateCount === 1 ? '' : 's'}${publishedCount > 0 ? ` · ${publishedCount} published` : ''}`
            : totalCount === 0
              ? 'No catalog agents'
              : upgradeCount > 0
                ? `${totalCount} available · ${upgradeCount} upgrade${upgradeCount === 1 ? '' : 's'} ready`
                : `${totalCount} available`;

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="storefront"
                title={tab === 'workflows' ? 'Workflow Marketplace' : 'Agent Marketplace'}
                subtitle={subtitle}
            />

            <Box sx={{ borderBottom: `1px solid ${COLOR.border.base}`, mb: 2 }}>
                <Tabs
                    value={tab}
                    onChange={(_, v: (typeof TABS)[number]) => setTab(v)}
                    sx={{
                        minHeight: 42,
                        '& .MuiTabs-indicator': {
                            backgroundColor: COLOR.brand.fill,
                            height: 2,
                        },
                        '& .MuiTab-root': {
                            minHeight: 42,
                            textTransform: 'none',
                            fontWeight: 500,
                            fontSize: 13.5,
                            color: COLOR.text.secondary,
                            '&.Mui-selected': { color: COLOR.brand.fg, fontWeight: 600 },
                        },
                    }}
                >
                    <Tab value="agents" label="Agents" />
                    <Tab value="workflows" label="Workflows" />
                </Tabs>
            </Box>

            {tab === 'workflows' ? (
                <MarketplaceWorkflows />
            ) : (
                <>
                    <Box
                        sx={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 1.5,
                            mb: 2.5,
                            flexWrap: 'wrap',
                        }}
                    >
                        <TextField
                            slotProps={{
                                htmlInput: { 'aria-label': 'Search marketplace' },

                                input: {
                                    startAdornment: (
                                        <SearchRounded
                                            sx={{
                                                fontSize: 18,
                                                mr: 0.5,
                                                color: COLOR.text.secondary,
                                            }}
                                        />
                                    ),
                                },
                            }}
                            size="small"
                            placeholder="Search marketplace"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            sx={{ minWidth: 280, flex: '0 0 auto' }}
                        />
                        <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
                            {CATEGORIES.map((c) => (
                                <Chip
                                    key={c.key}
                                    label={c.label}
                                    clickable
                                    color={category === c.key ? 'primary' : 'default'}
                                    variant={category === c.key ? 'filled' : 'outlined'}
                                    onClick={() => setCategory(c.key)}
                                    size="small"
                                    sx={{ fontWeight: 500 }}
                                />
                            ))}
                        </Box>
                    </Box>

                    {marketplace.isLoading ? (
                        <Box
                            sx={{
                                display: 'grid',
                                gridTemplateColumns: {
                                    xs: '1fr',
                                    sm: 'repeat(2, minmax(0, 1fr))',
                                    md: 'repeat(3, minmax(0, 1fr))',
                                    xl: 'repeat(4, minmax(0, 1fr))',
                                },
                                gap: 1.5,
                            }}
                        >
                            {Array.from({ length: 6 }).map((_, i) => (
                                <Skeleton
                                    key={i}
                                    variant="rectangular"
                                    height={180}
                                    sx={{ borderRadius: 2 }}
                                />
                            ))}
                        </Box>
                    ) : marketplace.isError ? (
                        <Typography sx={{ color: COLOR.error.fg }}>
                            Failed to load marketplace.
                        </Typography>
                    ) : (marketplace.data?.length ?? 0) === 0 ? (
                        <Typography sx={{ color: COLOR.text.secondary }}>
                            No marketplace agents match the current filters.
                        </Typography>
                    ) : (
                        Array.from(grouped.entries()).map(([cat, agents]) => (
                            <Box key={cat} sx={{ mb: 3 }}>
                                <Typography
                                    sx={{
                                        fontSize: 11,
                                        fontWeight: 600,
                                        color: COLOR.text.secondary,
                                        mb: 1.5
                                    }}
                                >
                                    {cat}
                                </Typography>
                                <Box
                                    sx={{
                                        display: 'grid',
                                        gridTemplateColumns: {
                                            xs: '1fr',
                                            sm: 'repeat(2, minmax(0, 1fr))',
                                            md: 'repeat(3, minmax(0, 1fr))',
                                            xl: 'repeat(4, minmax(0, 1fr))',
                                        },
                                        gap: 1.5,
                                    }}
                                >
                                    {agents.map((a) => (
                                        <MarketplaceAgentCard
                                            key={a.id}
                                            agent={a}
                                            selectable={isAdmin && !a.is_installed}
                                            selected={selected.has(a.id)}
                                            onToggleSelect={() => toggleSelected(a.id)}
                                            onOpen={() => navigate(`/agents/marketplace/${a.id}`)}
                                            onAfterInstall={(installedId) => {
                                                toast.show({ message: `Installed ${a.name}` });
                                                navigate(`/agents/${installedId}`);
                                            }}
                                        />
                                    ))}
                                </Box>
                            </Box>
                        ))
                    )}

                    <BulkInstallBar
                        count={selected.size}
                        busy={busy}
                        onClear={clearSelected}
                        onSelectAll={selectAllInstallable}
                        onAdd={addSelected}
                    />
                </>
            )}
        </Box>
    );
}
