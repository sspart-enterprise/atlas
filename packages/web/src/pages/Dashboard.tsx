// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense } from 'react';
import Box from '@mui/material/Box';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useDashboard } from '../hooks/useDashboard.js';
import { DashboardPopulated } from './dashboard/DashboardPopulated.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { BrandedFallback } from '../components/BrandedFallback.js';
import { useAgents } from '../hooks/useAgents.js';
import { lazyNamed } from '../utils/lazyNamed.js';

// Only a workspace with no projects sees the empty state; everyone else
// shouldn't download it (or the five small modules behind it).
const DashboardEmptyState = lazyNamed(
    () => import('./dashboard/DashboardEmptyState.js'),
    'DashboardEmptyState'
);
// The Get started checklist: lazy, so a finished or hidden one costs the first visit only its loader.
const GetStartedCard = lazyNamed(() => import('./dashboard/GetStartedCard.js'), 'GetStartedCard');

export function Dashboard() {
    useSetPageTitle('Atlas', 'AI Agent Orchestration');
    const currentUser = useCurrentUser();
    const { data, isPending } = useDashboard();
    // Started here, alongside the dashboard query, rather than by the panels
    // that render once it lands: one round trip instead of two in a row.
    useAgents();

    if (isPending || data === undefined) {
        return (
            <Box sx={{ minHeight: '60vh', display: 'flex' }}>
                <BrandedFallback />
            </Box>
        );
    }

    // Rendered by each variant after its h1, so the card's h2 never comes first (review M9).
    const getStarted = (
        <Suspense fallback={null}>
            <GetStartedCard />
        </Suspense>
    );

    if ((data.kpis?.projectCount ?? 0) === 0) {
        const fullName = currentUser?.display_name?.trim() ?? '';
        const ownerFirstName = fullName.split(/\s+/)[0] || 'there';
        return (
            <Suspense fallback={<BrandedFallback />}>
                <DashboardEmptyState ownerFirstName={ownerFirstName} getStarted={getStarted} />
            </Suspense>
        );
    }

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: { xs: 3, md: 6 } }}>
            <DashboardPopulated data={data} getStarted={getStarted} />
        </Box>
    );
}
