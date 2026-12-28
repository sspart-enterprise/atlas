import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Skeleton from '@mui/material/Skeleton';
import DownloadRounded from '@mui/icons-material/DownloadRounded';
import { api } from '../api/api.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useToast } from '../hooks/useToast.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { COLOR } from '../theme/colors.js';
import { Breadcrumb } from '../components/Breadcrumb.js';
import { PAGE_TITLE_SX } from '../components/PageHeader.js';
import { AddFromMarketplaceModal } from './marketplace/AddFromMarketplaceModal.js';
import { CliUnavailableAlert } from '../components/CliUnavailableAlert.js';
import { useMarketplaceAgentFull, useMarketplaceCatalog } from '../hooks/useMarketplace.js';
import { iconOr } from '../theme/icons.js';

const SECTION_LABEL_SX = {
    fontSize: 11,
    fontWeight: 600,
    color: COLOR.text.secondary,
    mb: 1
} as const;

const KV_ROW_SX = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    py: 0.5,
    fontSize: 13,
} as const;

function KvRow({ k, v }: { k: string; v: string | number }) {
    return (
        <Box sx={KV_ROW_SX}>
            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>{k}</Typography>
            <Typography sx={{ fontSize: 12, color: COLOR.text.primary }}>{String(v)}</Typography>
        </Box>
    );
}

export function MarketplaceAgentDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const toast = useToast();
    // Install and upgrade are org_admin; members browse, export and open the installed copy.
    const isAdmin = useCurrentUser()?.org_role === 'admin';
    useSetPageTitle('Marketplace agent');

    const full = useMarketplaceAgentFull(id);
    // Single cached list fetch — we look the row up by id client-side.
    const summary = useMarketplaceCatalog();
    const summaryRow = summary.data?.find((a) => a.id === id);

    const [addOpen, setAddOpen] = useState(false);
    const [installing, setInstalling] = useState(false);
    const [slugTaken, setSlugTaken] = useState<{
        conflictingId: string;
        suggestedId: string;
    } | null>(null);

    const handleInstall = async (slug: string) => {
        if (!id) return;
        setInstalling(true);
        try {
            const installed = await api.marketplace.install(id, { agent_id: slug });
            await queryClient.invalidateQueries({ queryKey: ['agents'] });
            await queryClient.invalidateQueries({ queryKey: ['marketplace'] });
            setAddOpen(false);
            setSlugTaken(null);
            toast.show({ message: `Installed ${full.data?.agent.name ?? installed.id}` });
            navigate(`/agents/${installed.id}`);
        } catch (err) {
            const details = (
                err as { details?: { conflicting_id?: string; suggested_id?: string } }
            )?.details;
            if (details?.conflicting_id && details?.suggested_id) {
                setSlugTaken({
                    conflictingId: details.conflicting_id,
                    suggestedId: details.suggested_id,
                });
            } else {
                // Anything else (e.g. the catalog names a model that is no
                // longer in the registry) used to re-throw inside an async
                // click handler — an unhandled rejection with no UI at all.
                toast.show({
                    message: "Couldn't install this agent",
                    detail: err instanceof Error ? err.message : String(err),
                });
            }
        } finally {
            setInstalling(false);
        }
    };

    const closeAdd = () => {
        if (installing) return;
        setAddOpen(false);
        setSlugTaken(null);
    };
    const openAdd = () => {
        setSlugTaken(null);
        setAddOpen(true);
    };

    if (full.isLoading || !id) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
                <Skeleton variant="rectangular" height={48} sx={{ mb: 2 }} />
                <Skeleton variant="rectangular" height={300} />
            </Box>
        );
    }
    if (full.isError || !full.data) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
                <Typography sx={{ color: COLOR.error.fg }}>
                    Marketplace agent not found.
                </Typography>
                <Button onClick={() => navigate('/agents/marketplace')} sx={{ mt: 1 }}>
                    Back to marketplace
                </Button>
            </Box>
        );
    }

    const { agent, checklists } = full.data;
    const isInstalled = summaryRow?.is_installed ?? false;
    const hasUpgrade = summaryRow?.upgrade_available ?? false;

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <Breadcrumb
                items={[{ label: 'Marketplace', to: '/agents/marketplace' }, { label: agent.name }]}
            />

            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: {
                        xs: 'auto minmax(0, 1fr)',
                        sm: 'auto minmax(0, 1fr) auto',
                    },
                    gridTemplateAreas: {
                        xs: `"icon name" "buttons buttons"`,
                        sm: 'unset',
                    },
                    columnGap: { xs: 1, sm: 2 },
                    rowGap: { xs: 1.25, sm: 0 },
                    alignItems: 'flex-start',
                    mb: 1.5,
                }}
            >
                <Box
                    sx={{
                        gridArea: { xs: 'icon', sm: 'auto' },
                        width: 56,
                        height: 56,
                        borderRadius: 2,
                        bgcolor: `${agent.accent_color}1A`,
                        color: agent.accent_color,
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
                        sx={{ fontSize: 32, fontVariationSettings: "'FILL' 1" }}
                    >
                        {iconOr(agent.glyph, 'smart_toy')}
                    </Box>
                </Box>
                <Box sx={{ gridArea: { xs: 'name', sm: 'auto' }, minWidth: 0 }}>
                    <Typography
                        variant='h3'
                        sx={{ ...PAGE_TITLE_SX, mb: 0.5, wordBreak: 'break-word' }}
                        component='h1'>
                        {agent.name}
                    </Typography>
                    <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center', flexWrap: 'wrap' }}>
                        <Chip
                            size="small"
                            label={`v${agent.version}`}
                            sx={{ fontFamily: '"JetBrains Mono", monospace' }}
                        />
                        <Chip size="small" label={agent.category} />
                        <Chip size="small" label={agent.kind_slug} variant="outlined" />
                        <Chip size="small" label={agent.cli} variant="outlined" />
                        <Chip size="small" label={agent.model} variant="outlined" />
                        <Chip size="small" label={`effort · ${agent.effort}`} variant="outlined" />
                    </Box>
                </Box>
                <Box
                    sx={{
                        gridArea: { xs: 'buttons', sm: 'auto' },
                        display: 'flex',
                        gap: 0.75,
                        flexWrap: 'wrap',
                        justifyContent: { xs: 'flex-end', sm: 'flex-start' },
                    }}
                >
                    <Button
                        startIcon={<DownloadRounded sx={{ fontSize: 18 }} />}
                        href={api.marketplace.exportZipUrl(agent.id)}
                        sx={{ textTransform: 'none' }}
                    >
                        Export
                    </Button>
                    {!isInstalled ? (
                        isAdmin && (
                            <Button
                                variant="contained"
                                onClick={openAdd}
                                sx={{
                                    textTransform: 'none',
                                    fontWeight: 600,
                                    bgcolor: COLOR.brand.fill,
                                    boxShadow: 'none',
                                    '&:hover': {
                                        bgcolor: COLOR.brand.fillHover,
                                        boxShadow: 'none',
                                    },
                                }}
                            >
                                Add to my agents
                            </Button>
                        )
                    ) : hasUpgrade && isAdmin ? (
                        <Button
                            variant="contained"
                            color="warning"
                            onClick={() =>
                                navigate(`/agents/${summaryRow?.installed_agent_id ?? agent.id}`)
                            }
                            sx={{ textTransform: 'none', fontWeight: 600 }}
                        >
                            Review upgrade
                        </Button>
                    ) : (
                        <Button
                            variant="outlined"
                            onClick={() =>
                                navigate(`/agents/${summaryRow?.installed_agent_id ?? agent.id}`)
                            }
                            sx={{ textTransform: 'none' }}
                        >
                            Open installed agent
                        </Button>
                    )}
                </Box>
            </Box>

            <CliUnavailableAlert cli={agent.cli} beforeInstall={!isInstalled} sx={{ mb: 1.5 }} />

            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', md: '2fr 1fr' },
                    gap: 2,
                    mt: 2.5,
                }}
            >
                <Box>
                    {agent.summary && (
                        <Box sx={{ mb: 2 }}>
                            <Typography
                                sx={{
                                    fontSize: 11,
                                    fontWeight: 600,
                                    color: COLOR.text.secondary,
                                    mb: 0.5
                                }}
                            >
                                Summary
                            </Typography>
                            <Typography sx={{ fontSize: 14, color: COLOR.text.secondary }}>
                                {agent.summary}
                            </Typography>
                        </Box>
                    )}
                    <Box>
                        <Typography
                            sx={{
                                fontSize: 11,
                                fontWeight: 600,
                                color: COLOR.text.secondary,
                                mb: 0.5
                            }}
                        >
                            Prompt
                        </Typography>
                        {/* A scrolling region keyboard users can reach and scroll (WCAG 2.1.1). */}
                        <Box
                            tabIndex={0}
                            role="region"
                            aria-label="Prompt"
                            sx={{
                                p: 1.5,
                                borderRadius: 1.5,
                                border: `1px solid ${COLOR.border.base}`,
                                bgcolor: COLOR.neutral.bg,
                                fontFamily: '"JetBrains Mono", monospace',
                                fontSize: 12,
                                lineHeight: 1.6,
                                whiteSpace: 'pre-wrap',
                                maxHeight: 480,
                                overflow: 'auto',
                            }}
                        >
                            {agent.prompt_md}
                        </Box>
                    </Box>

                    {/* All settings + flags below are part of the agent row
                        copied verbatim on install. Surface them here so the
                        user knows exactly what they're getting before clicking
                        Add. Layout is a two-column 50/50 grid on md+, single
                        column on mobile. */}
                    <Box
                        sx={{
                            mt: 2.5,
                            display: 'grid',
                            gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                            gap: 2,
                        }}
                    >
                        <Box>
                            <Typography sx={SECTION_LABEL_SX}>Runtime</Typography>
                            <KvRow k="status" v={agent.status} />
                            {agent.framework && <KvRow k="framework" v={agent.framework} />}
                            <KvRow k="role_id" v={agent.role_id ?? '—'} />
                            {agent.designation && <KvRow k="designation" v={agent.designation} />}
                            <KvRow k="memory_cadence" v={agent.memory_cadence} />
                        </Box>
                        {Object.keys(agent.settings_json ?? {}).length > 0 && (
                            <Box>
                                <Typography sx={SECTION_LABEL_SX}>Custom settings</Typography>
                                <Box
                                    tabIndex={0}
                                    role="region"
                                    aria-label="Custom settings"
                                    sx={{
                                        p: 1.25,
                                        borderRadius: 1.5,
                                        border: `1px solid ${COLOR.border.base}`,
                                        bgcolor: COLOR.neutral.bg,
                                        fontFamily: '"JetBrains Mono", monospace',
                                        fontSize: 12,
                                        lineHeight: 1.55,
                                        whiteSpace: 'pre-wrap',
                                        maxHeight: 280,
                                        overflow: 'auto',
                                    }}
                                >
                                    {JSON.stringify(agent.settings_json, null, 2)}
                                </Box>
                            </Box>
                        )}
                    </Box>
                </Box>
                <Box>
                    <Box>
                        <Typography
                            sx={{
                                fontSize: 11,
                                fontWeight: 600,
                                color: COLOR.text.secondary,
                                mb: 1
                            }}
                        >
                            Quality checklist
                        </Typography>
                        {checklists.length === 0 ? (
                            <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                                None.
                            </Typography>
                        ) : (
                            <Box component="ol" sx={{ pl: 2, m: 0 }}>
                                {checklists.map((c, i) => (
                                    <Box
                                        component="li"
                                        key={i}
                                        sx={{ fontSize: 13, color: COLOR.text.secondary, mb: 0.5 }}
                                    >
                                        {c.label}
                                    </Box>
                                ))}
                            </Box>
                        )}
                    </Box>
                </Box>
            </Box>

            {summaryRow && (
                <AddFromMarketplaceModal
                    open={addOpen}
                    onClose={closeAdd}
                    agent={summaryRow}
                    installing={installing}
                    onConfirm={handleInstall}
                    slugTaken={slugTaken}
                />
            )}
        </Box>
    );
}
