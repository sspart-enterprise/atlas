// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import { useDeferredMount } from '../../hooks/useDeferredMount.js';
import { PromptTabContent } from './PromptTabContent.js';
import { SspartSkeleton } from '@sspart/ui/loading';

interface Props {
    agent: IAgent;
}

function PromptTabSkeleton() {
    return (
        <Box>
            <Box
                sx={{
                    mb: 1.5
                }}>
                <SspartSkeleton variant='rect' height={56} />
            </Box>
            <SspartSkeleton variant='rect' height={480} />
        </Box>
    );
}

export function PromptTab(props: Props) {
    const ready = useDeferredMount();
    if (!ready) return <PromptTabSkeleton />;
    return <PromptTabContent {...props} />;
}
