import { useCallback } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { useQueryClient, useIsFetching } from '@tanstack/react-query';
import { useTabParam } from '../hooks/useTabParam.js';
import Box from '@mui/material/Box';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import {
    usePreferences,
    isExternalChannelConnected,
    PROVIDER_LABEL,
} from '../hooks/usePreferences.js';
import {
    useNotifications,
    useNotificationFeed,
    useMarkAllRead,
} from '../hooks/useNotifications.js';
import { useAgents } from '../hooks/useAgents.js';
import { useToast } from '../hooks/useToast.js';
import { useNow } from '../hooks/useNow.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
import { COLOR } from '../theme/colors.js';
import { NotificationLogTab } from './notifications/NotificationLogTab.js';
import { InAppFeedTab } from './notifications/InAppFeedTab.js';
import { relativeShort } from './notifications/timeFormat.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { RefreshButton } from '../components/index.js';
import { PageHeader } from '../components/PageHeader.js';

import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton, SspartIconButton } from '@sspart/ui/button';
import type { SspartIconSlot } from '@sspart/ui/icon';

import { SspartAlert, SspartTooltip } from '@sspart/ui/feedback';
import { SspartSkeleton } from '@sspart/ui/loading';

const MONO = '"JetBrains Mono", monospace';

/** Phone header action: icon only, named for screen readers (RefreshButton pattern). */
function HeaderIconButton({
    label,
    icon,
    onClick,
    disabled = false,
}: {
    label: string;
    icon: SspartIconSlot;
    onClick: () => void;
    disabled?: boolean;
}) {
    return (
        <SspartTooltip title={label}>
            {/* The span lets the tooltip work while the button is disabled. */}
            <span>
                <SspartIconButton icon={icon} label={label} onClick={onClick} disabled={disabled} />
            </span>
        </SspartTooltip>
    );
}
const TAB_KEYS = ['external', 'in-app'] as const;
type TabKey = (typeof TAB_KEYS)[number];

export function Notifications() {
    useSetPageTitle('Notifications');
    const navigate = useNavigate();
    const [tab, setTab] = useTabParam<TabKey>(TAB_KEYS, 'external');
    const isMobile = useIsMobile();

    const { data: prefs } = usePreferences();
    const markAllRead = useMarkAllRead();
    const toast = useToast();

    // For the "last delivery" stamp at the top — peek at the most-recent sent row.
    const { data: recentSent = [] } = useNotifications({ external_status: 'sent', limit: 1 });
    // Lifted from per-tab containers — both tabs read the same rows, 200 per page.
    const feed = useNotificationFeed(tab === 'external');
    const allRows = feed.rows;
    // InAppFeedTab needs the agent dictionary to resolve avatars; lift it too.
    const { data: agents = [] } = useAgents();
    const lastDeliveryAt = recentSent[0]?.created_at ?? null;

    const queryClient = useQueryClient();
    const notifFetching = useIsFetching({
        predicate: (q) => {
            const k = q.queryKey;
            if (!Array.isArray(k)) return false;
            return k[0] === 'notifications' || k[0] === 'agents' || k[0] === 'preferences';
        },
    });
    const handleRefresh = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ['notifications'] });
        void queryClient.invalidateQueries({ queryKey: ['agents'] });
        void queryClient.invalidateQueries({ queryKey: ['preferences'] });
    }, [queryClient]);
    // useNow ticks every 60s so the relative label ages forward even when no new
    // delivery arrives (otherwise "5h ago" would stay "5h ago" until the next send).
    useNow();
    const lastDeliveryLabel = lastDeliveryAt ? `${relativeShort(lastDeliveryAt)} ago` : 'never';

    function handleMarkAllRead() {
        markAllRead.mutate(undefined, {
            onSuccess: (r) =>
                toast.show({
                    message:
                        r.changed === 0
                            ? 'No unread notifications'
                            : `Marked ${r.changed} notification${r.changed === 1 ? '' : 's'} read`,
                }),
            onError: (err) =>
                toast.show({ message: 'Could not mark notifications read', detail: err.message }),
        });
    }

    const openSettings = () => navigate('/settings?tab=notifications');
    const externalConnected = isExternalChannelConnected(prefs);
    const endpointLabel = prefs?.notify_endpoint_label ?? null;

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            {/* Header */}
            <PageHeader
                icon="notifications"
                title="Notifications"
                subtitle={
                    <>
                        External notifications are the outbound channel
                        {externalConnected ? (
                            <>
                                {endpointLabel ? (
                                    <>
                                        {' · connected to '}
                                        <Box
                                            component="span"
                                            sx={{ fontFamily: MONO, color: COLOR.text.primary }}
                                        >
                                            {endpointLabel}
                                        </Box>
                                    </>
                                ) : (
                                    // Credentials saved but never tested: not "not connected".
                                    ` · ${PROVIDER_LABEL[prefs?.notify_provider ?? 'telegram']} set up, not tested yet`
                                )}
                                {' · last delivery '}
                                <Box
                                    component="span"
                                    sx={{ color: COLOR.text.primary, fontWeight: 600 }}
                                >
                                    {lastDeliveryLabel}
                                </Box>
                            </>
                        ) : (
                            <>
                                {' · '}
                                <Box
                                    component="span"
                                    sx={{ color: COLOR.error.fg, fontWeight: 700 }}
                                >
                                    not connected
                                </Box>
                                {' — visit '}
                                <Box
                                    component={RouterLink}
                                    to="/settings?tab=notifications"
                                    sx={{
                                        color: COLOR.brand.fg,
                                        cursor: 'pointer',
                                        fontWeight: 600,
                                        textDecoration: 'none',
                                        '&:hover': { textDecoration: 'underline' },
                                    }}
                                >
                                    Preferences → Notifications
                                </Box>
                                {' to wire your channel.'}
                            </>
                        )}
                    </>
                }
                actions={
                    <Box
                        sx={{
                            display: 'flex',
                            alignItems: 'center',
                            flexWrap: 'nowrap',
                            gap: isMobile ? 0.5 : 1,
                        }}
                    >
                        <RefreshButton
                            onRefresh={handleRefresh}
                            isFetching={notifFetching > 0}
                            tooltipLabel="Refresh notifications"
                            size={isMobile ? 'medium' : 'small'}
                        />
                        {isMobile ? (
                            <>
                                <HeaderIconButton
                                    label="Notification settings"
                                    icon={<SspartIcon name='sliders' size={20} />}
                                    onClick={openSettings}
                                />
                                <HeaderIconButton
                                    label="Mark all read"
                                    icon={<SspartIcon name='check' size={20} />}
                                    onClick={handleMarkAllRead}
                                    disabled={markAllRead.isPending}
                                />
                            </>
                        ) : (
                            <>
                                <SspartButton
                                    tone='neutral'
                                    variant='outline'
                                    icon='sliders'
                                    onClick={openSettings}
                                >
                                    Notification Settings
                                </SspartButton>
                                <SspartButton
                                    tone='neutral'
                                    variant='outline'
                                    icon='check'
                                    onClick={handleMarkAllRead}
                                    disabled={markAllRead.isPending}
                                >
                                    Mark All Read
                                </SspartButton>
                            </>
                        )}
                    </Box>
                }
            />

            {/* Tab bar */}
            <Box sx={{ borderBottom: `1px solid ${COLOR.border.base}`, mb: 2 }}>
                <Tabs
                    value={tab}
                    onChange={(_, v: TabKey) => setTab(v)}
                    variant="scrollable"
                    scrollButtons={false}
                    sx={{
                        minHeight: 44,
                        '& .MuiTabs-indicator': {
                            backgroundColor: COLOR.text.primary,
                            height: 2,
                        },
                        '& .MuiTab-root': {
                            minHeight: 44,
                            fontSize: 13,
                            textTransform: 'none',
                            fontWeight: 500,
                            color: COLOR.text.secondary,
                            gap: 0.75,
                            '&.Mui-selected': { color: COLOR.text.primary, fontWeight: 600 },
                        },
                        '& .MuiTab-icon': { mb: '0 !important', mr: 0.5 },
                    }}
                >
                    <Tab
                        value="external"
                        iconPosition="start"
                        icon={<SspartIcon name='send' size={16} />}
                        label="Notification Log"
                    />
                    <Tab
                        value="in-app"
                        iconPosition="start"
                        icon={<SspartIcon name='inbox' size={16} />}
                        label="In-App Feed"
                    />
                </Tabs>
            </Box>

            {feed.error ? (
                <SspartAlert tone="error">Could not load notifications:{' '}{feed.error.message}</SspartAlert>
            ) : feed.isLoading ? (
                <Box
                    aria-busy="true"
                    aria-label="Loading notifications"
                    sx={{ display: 'grid', gap: 1 }}
                >
                    {[0, 1, 2].map((i) => (
                        <SspartSkeleton key={i} variant='rect' height={72} />
                    ))}
                </Box>
            ) : (
                <>
                    {tab === 'external' && <NotificationLogTab prefs={prefs} allRows={allRows} />}
                    {tab === 'in-app' && <InAppFeedTab allRows={allRows} agents={agents} />}
                </>
            )}
            {feed.hasNextPage && (
                <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2 }}>
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        onClick={() => void feed.fetchNextPage()}
                        disabled={feed.isFetchingNextPage}
                    >
                        {feed.isFetchingNextPage ? 'Loading…' : 'Load more'}
                    </SspartButton>
                </Box>
            )}
        </Box>
    );
}
