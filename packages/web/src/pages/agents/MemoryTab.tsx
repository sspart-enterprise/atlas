// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { IAgent, IAgentMemory } from '@atlas/shared';
import { useDeferredMount } from '../../hooks/useDeferredMount.js';
import { MemoryTabContent } from './MemoryTabContent.js';
import { SspartSkeleton } from '@sspart/ui/loading';

interface Props {
    agent: IAgent;
    memory: IAgentMemory | undefined;
}

function MemoryTabSkeleton() {
    return (
        <Box>
            <Box
                sx={{
                    mb: 1
                }}>
                <SspartSkeleton variant='rect' height={64} />
            </Box>
            <SspartSkeleton variant='rect' height={320} />
        </Box>
    );
}

export function MemoryTab({ agent, memory }: Props) {
    const ready = useDeferredMount();
    if (!ready || memory === undefined) return <MemoryTabSkeleton />;
    return <MemoryTabContent agent={agent} memory={memory} />;
}
