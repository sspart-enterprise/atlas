// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import type { FilterState } from './searchViewModel.js';
import { SspartButton } from '@sspart/ui/button';

import { SspartText, SspartCard } from '@sspart/ui/layout';

import { SspartEmptyState } from '@sspart/ui/feedback';

interface Props {
    filters: FilterState;
    queryText: string | null;
    onDropStatus: () => void;
    onDropProject: () => void;
    onCreateTask: () => void;
}

export function SearchEmptyState({
    filters,
    queryText,
    onDropStatus,
    onDropProject,
    onCreateTask,
}: Props) {
    const canCreateTask = (filters.types[0] ?? 'task') === 'task';

    return (
        <SspartCard sx={{ textAlign: 'center' }}>
            <SspartEmptyState
                titleAs='p'
                icon='globe'
                title="No Items Match"
                description="The query parses cleanly but no tasks, sub-tasks, prompts, or conversations match."
                action={
                    <>
                        {filters.status !== 'any' ? (
                            <SspartButton
                                tone='neutral'
                                variant='outline'
                                size="small"
                                onClick={onDropStatus}
                                icon='filter'
                            >
                                Drop the Status Filter
                            </SspartButton>
                        ) : null}
                        {filters.projectIds.length > 0 ? (
                            <SspartButton
                                tone='neutral'
                                variant='outline'
                                size="small"
                                onClick={onDropProject}
                                icon='swap'
                            >
                                Try a Different Project
                            </SspartButton>
                        ) : null}
                        {canCreateTask ? (
                            <SspartButton size="small" onClick={onCreateTask} icon='plus'>
                                Create a Task
                            </SspartButton>
                        ) : null}
                    </>
                } />
            {queryText ? (
                <Box
                    sx={{
                        display: 'inline-block',
                        background: COLOR.neutral.bg,
                        border: `1px solid ${COLOR.brand.muted}`,
                        borderRadius: '8px',
                        px: 1.25,
                        py: 0.75,
                    }}
                >
                    <SspartText variant='caption' mono as='code'>
                        {queryText}
                    </SspartText>
                </Box>
            ) : undefined}
        </SspartCard>
    );
}
