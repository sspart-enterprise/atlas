// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useAgents } from '../../hooks/useAgents.js';
import type { DashboardResponse } from '../../api/types.js';
import { GreetingBlock } from './GreetingBlock.js';
import { FleetStrip } from './FleetStrip.js';
import { LivePipelines } from './LivePipelines.js';
import { AwaitingYouPanel } from './AwaitingYouPanel.js';
import { InMotionPanel } from './InMotionPanel.js';
import { AgentRoom } from './AgentRoom.js';
import { costTotals } from './costTotals.js';

interface IDashboardPopulatedProps {
    data: DashboardResponse;
    /** The Get started card, placed after the greeting's h1. */
    getStarted?: ReactNode;
}

export function DashboardPopulated({ data, getStarted }: IDashboardPopulatedProps) {
    const currentUser = useCurrentUser();
    const { data: agents = [] } = useAgents();

    const ownerFullName = currentUser?.display_name ?? '';
    const ownerFirstName = ownerFullName.trim().split(/\s+/)[0] || 'there';
    const awaiting = data.awaiting ?? [];
    const queue = data.queue ?? [];
    // `awaiting` is capped at 20 rows by the API for rendering; the greeting
    // states a global figure, so it reads the true total. Falls back to the
    // array length for an older API that doesn't send one.
    const awaitingCount = data.kpis?.awaitingTotal ?? awaiting.length;
    const stats = data.kpis?.agentStatsByCategory;
    const liveCount = Object.values(stats ?? {}).reduce((n, s) => n + (s?.running ?? 0), 0);

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <GreetingBlock ownerFirstName={ownerFirstName} awaitingCount={awaitingCount} />
            {getStarted}
            <FleetStrip
                agents={agents.filter((a) => a.status === 'active')}
                liveCount={liveCount}
                spend={costTotals(data.kpis?.costSummary30d, data.kpis?.terminalCostSummary30d)}
            />
            <LivePipelines pipelines={data.pipelines} agents={agents} />
            {(awaiting.length > 0 || queue.length > 0) && (
                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' },
                        alignItems: 'start',
                        gap: 3,
                    }}
                >
                    <AwaitingYouPanel rows={awaiting} isLoading={false} total={awaitingCount} />
                    <InMotionPanel rows={queue} agents={agents} isLoading={false} />
                </Box>
            )}
            <AgentRoom agents={agents} />
        </Box>
    );
}
