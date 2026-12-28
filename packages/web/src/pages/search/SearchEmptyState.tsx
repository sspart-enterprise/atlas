import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { EmptyState } from '../../components/EmptyState.js';
import { COLOR } from '../../theme/colors.js';
import type { FilterState } from './searchViewModel.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton } from '@sspart/ui/button';

const MONO = '"JetBrains Mono", monospace';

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
        <EmptyState
            icon={
                <SspartIcon
                    name='globe'
                    size={28}
                    style={{
                        color: COLOR.text.secondary
                    }} />
            }
            title="No Items Match"
            description="The query parses cleanly but no tasks, sub-tasks, prompts, or conversations match."
            supplemental={
                queryText ? (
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
                        <Typography
                            component="code"
                            sx={{ fontFamily: MONO, fontSize: 12, color: COLOR.text.primary }}
                        >
                            {queryText}
                        </Typography>
                    </Box>
                ) : undefined
            }
            actions={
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
            }
        />
    );
}
