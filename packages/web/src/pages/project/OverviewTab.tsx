// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { RetryAlert } from '../../components/ApiErrorAlert.js';
import type { ProjectCounts } from '../../api/types.js';
import { useDeferredMount } from '../../hooks/useDeferredMount.js';
import { OverviewTabContent } from './OverviewTabContent.js';
import { SspartSkeleton } from '@sspart/ui/loading';

interface Props {
    counts: ProjectCounts | undefined;
    /** The counts query failed — shown instead of an endless skeleton. */
    error?: unknown;
    onRetry?: () => void;
    projectId: string;
    onJumpToHistory: () => void;
}

function OverviewTabSkeleton() {
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: {
                        xs: 'minmax(0, 1fr) minmax(0, 1fr)',
                        sm: 'minmax(0, 1fr) minmax(0, 1fr)',
                        lg: 'repeat(3, minmax(0, 1fr))',
                    },
                    gap: 1.5,
                }}
            >
                {[1, 2, 3].map((i) => (
                    <SspartSkeleton key={i} variant='rect' height={104} />
                ))}
            </Box>
            <SspartSkeleton variant='rect' height={220} />
        </Box>
    );
}

export function OverviewTab({ counts, error, onRetry, projectId, onJumpToHistory }: Props) {
    const ready = useDeferredMount();
    if (counts === undefined && error) return <RetryAlert error={error} label="Could not load the overview" onRetry={onRetry} />;
    if (!ready || counts === undefined) return <OverviewTabSkeleton />;
    return (
        <OverviewTabContent
            counts={counts}
            projectId={projectId}
            onJumpToHistory={onJumpToHistory}
        />
    );
}
