import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import { EmptyState } from '../../components/EmptyState.js';
import { COLOR } from '../../theme/colors.js';
import type { FilterState } from './searchViewModel.js';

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
                <Box
                    component="span"
                    className="material-symbols-rounded"
                    aria-hidden="true"
                    sx={{ fontSize: 28, color: COLOR.text.secondary }}
                >
                    travel_explore
                </Box>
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
                        <Button
                            variant="outlined"
                            size="small"
                            onClick={onDropStatus}
                            startIcon={
                                <Box
                                    component="span"
                                    className="material-symbols-rounded"
                                    aria-hidden="true"
                                    sx={{ fontSize: 16 }}
                                >
                                    filter_alt_off
                                </Box>
                            }
                            sx={{ textTransform: 'none', fontSize: 12.5 }}
                        >
                            Drop the Status Filter
                        </Button>
                    ) : null}
                    {filters.projectIds.length > 0 ? (
                        <Button
                            variant="outlined"
                            size="small"
                            onClick={onDropProject}
                            startIcon={
                                <Box
                                    component="span"
                                    className="material-symbols-rounded"
                                    aria-hidden="true"
                                    sx={{ fontSize: 16 }}
                                >
                                    swap_horiz
                                </Box>
                            }
                            sx={{ textTransform: 'none', fontSize: 12.5 }}
                        >
                            Try a Different Project
                        </Button>
                    ) : null}
                    {canCreateTask ? (
                        <Button
                            variant="contained"
                            size="small"
                            onClick={onCreateTask}
                            startIcon={
                                <Box
                                    component="span"
                                    className="material-symbols-rounded"
                                    aria-hidden="true"
                                    sx={{ fontSize: 16 }}
                                >
                                    add
                                </Box>
                            }
                            sx={{
                                textTransform: 'none',
                                fontSize: 12.5,
                                background: COLOR.brand.fill,
                                boxShadow: 'none',
                                '&:hover': {
                                    background: COLOR.brand.fillHover,
                                    boxShadow: 'none',
                                },
                            }}
                        >
                            Create a Task
                        </Button>
                    ) : null}
                </>
            }
        />
    );
}
