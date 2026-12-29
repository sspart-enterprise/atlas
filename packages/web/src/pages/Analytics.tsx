// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense, useCallback } from 'react';
import Box from '@mui/material/Box';
import { useSearchParams } from 'react-router-dom';
import { ANALYTICS_WINDOWS, type AnalyticsWindow } from '@atlas/shared';
import { useSetPageTitle } from '../components/shell/index.js';
import { PageHeader } from '../components/PageHeader.js';
import { useTabParam } from '../hooks/useTabParam.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { COLOR } from '../theme/colors.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { TabSkeleton, WINDOW_LABEL } from './analytics/_chrome.js';

import { iconFor } from '../theme/icons.js';

import { SspartTabs } from '@sspart/ui/layout';
import { SspartSegmented } from '@sspart/ui/inputs';

// /analytics — four URL-synced tabs (`?tab=`) over one window (`?window=`).
// Every tab is its own chunk, and each fetches only what it shows, so the
// route stays light and a tab you never open costs nothing.
const OverviewTab = lazyNamed(() => import('./analytics/OverviewTab.js'), 'OverviewTab');
const DeliveryTab = lazyNamed(() => import('./analytics/DeliveryTab.js'), 'DeliveryTab');
const WorkflowsTab = lazyNamed(() => import('./analytics/WorkflowsTab.js'), 'WorkflowsTab');
const SpendTab = lazyNamed(() => import('./analytics/SpendTab.js'), 'SpendTab');

const TABS = [
    { key: 'overview', label: 'Overview', icon: 'monitoring' },
    { key: 'delivery', label: 'Delivery', icon: 'rocket_launch' },
    { key: 'workflows', label: 'Workflows & agents', icon: 'account_tree' },
    { key: 'spend', label: 'Spend', icon: 'token' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

// `month` is the default so the Dashboard's month spend and this page agree
// on first load.
function useWindowParam(): [AnalyticsWindow, (w: AnalyticsWindow) => void] {
    const [params, setParams] = useSearchParams();
    const raw = params.get('window');
    const window = (ANALYTICS_WINDOWS as readonly string[]).includes(raw ?? '')
        ? (raw as AnalyticsWindow)
        : 'month';
    const set = useCallback(
        (w: AnalyticsWindow) =>
            setParams(
                (prev) => {
                    const next = new URLSearchParams(prev);
                    if (w === 'month') next.delete('window');
                    else next.set('window', w);
                    return next;
                },
                { replace: true }
            ),
        [setParams]
    );
    return [window, set];
}

function viewerTz(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
}

export function Analytics() {
    useSetPageTitle('Analytics');
    const me = useCurrentUser();
    // Delivery and Workflows are org-admin data, and Overview is built from
    // them; anyone else gets their scoped Spend. Hidden, not greyed.
    const isOrgAdmin = !me || me.org_role === 'admin';
    const tabs = isOrgAdmin ? TABS : TABS.filter((t) => t.key === 'spend');
    const [tab, setTab] = useTabParam<TabKey>(
        tabs.map((t) => t.key),
        isOrgAdmin ? 'overview' : 'spend'
    );
    const [window, setWindow] = useWindowParam();
    const tz = viewerTz();
    const span =
        window === 'month'
            ? new Date().toLocaleString(undefined, { month: 'long', year: 'numeric' })
            : `the last ${WINDOW_LABEL[window]}`;

    return (
        <Box sx={{ px: { xs: 1, sm: 1.5, md: 4 }, py: { xs: 1.5, md: 2 }, minWidth: 0 }}>
            <PageHeader
                icon="analytics"
                title="Analytics"
                subtitle={`What shipped, how fast, how the workflows ran and what it cost, for ${span}. Times are in ${tz}.`}
                actions={
                    <Box
                        sx={{
                            width: { xs: '100%', sm: 'auto' }
                        }}>
                        <SspartSegmented
                            label='Window'
                            value={window}
                            onChange={setWindow}
                            options={ANALYTICS_WINDOWS.map(w => ({
                                value: w,
                                label: WINDOW_LABEL[w]
                            }))} />
                    </Box>
                }
            />

            <Box
                sx={{
                    borderBottom: `1px solid ${COLOR.border.base}`,
                    mb: { xs: 1.5, md: 2 },
                    mt: -1.5,
                }}
            >
                <SspartTabs
                    label='Analytics sections'
                    value={tab}
                    onChange={setTab}
                    tabs={tabs.map(t => ({
                        value: t.key,
                        label: t.label,
                        icon: iconFor(t.icon)
                    }))} />
            </Box>

            <Suspense fallback={<TabSkeleton />}>
                {tab === 'overview' && <OverviewTab window={window} />}
                {tab === 'delivery' && <DeliveryTab window={window} />}
                {tab === 'workflows' && <WorkflowsTab window={window} />}
                {tab === 'spend' && <SpendTab window={window} />}
            </Suspense>
        </Box>
    );
}
