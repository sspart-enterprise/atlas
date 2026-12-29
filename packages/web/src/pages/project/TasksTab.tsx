// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { RetryAlert } from '../../components/ApiErrorAlert.js';
import type { ITaskListItem, IProject } from '@atlas/shared';
import { useDeferredMount } from '../../hooks/useDeferredMount.js';
import { TasksTabContent } from './TasksTabContent.js';
import type { AgentSummary } from '../../api/types.js';
import { SspartSkeleton } from '@sspart/ui/loading';

interface Props {
    projectId: string;
    tasks: ITaskListItem[] | undefined;
    /** The issue tree failed to load — shown instead of an endless skeleton. */
    error?: unknown;
    onRetry?: () => void;
    projects: IProject[];
    agents: AgentSummary[];
    ownerName: string;
    ownerAccent: string;
}

function TasksTabSkeleton() {
    return (
        <Box>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1.5 }}>
                <SspartSkeleton width={160} height={20} />
                <SspartSkeleton width={100} height={20} />
            </Box>
            <SspartSkeleton variant='rect' height={240} />
        </Box>
    );
}

export function TasksTab({ tasks, error, onRetry, ...rest }: Props) {
    const ready = useDeferredMount();
    if (tasks === undefined && error) return <RetryAlert error={error} label="Could not load tasks" onRetry={onRetry} />;
    if (!ready || tasks === undefined) return <TasksTabSkeleton />;
    return <TasksTabContent tasks={tasks} {...rest} />;
}
