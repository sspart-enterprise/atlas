// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import { useDeferredMount } from '../../hooks/useDeferredMount.js';
import { OverviewTabContent } from './OverviewTabContent.js';
import type { AgentView } from './agentViewModel.js';
import { SspartSkeleton } from '@sspart/ui/loading';

interface Props {
    agent: IAgent;
    view: AgentView;
}

function OverviewTabSkeleton() {
    return (
        <Box>
            <Box
                sx={{
                    mb: 2
                }}>
                <SspartSkeleton variant='rect' height={120} />
            </Box>
            <SspartSkeleton variant='rect' height={280} />
        </Box>
    );
}

export function OverviewTab(props: Props) {
    const ready = useDeferredMount();
    if (!ready) return <OverviewTabSkeleton />;
    return <OverviewTabContent {...props} />;
}
