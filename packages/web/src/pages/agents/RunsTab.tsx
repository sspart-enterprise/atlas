// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { IAgent, IAgentRun } from '@atlas/shared';
import { useDeferredMount } from '../../hooks/useDeferredMount.js';
import { RunsTabContent } from './RunsTabContent.js';
import { SspartSkeleton } from '@sspart/ui/loading';

interface Props {
    agent: IAgent;
    runs: IAgentRun[];
}

function RunsTabSkeleton() {
    return (
        <Box>
            {[1, 2, 3, 4, 5].map((i) => (
                <Box
                    key={i}
                    sx={{
                        mb: 0.5
                    }}>
                    <SspartSkeleton variant='rect' height={56} />
                </Box>
            ))}
        </Box>
    );
}

export function RunsTab(props: Props) {
    const ready = useDeferredMount();
    if (!ready) return <RunsTabSkeleton />;
    return <RunsTabContent {...props} />;
}
