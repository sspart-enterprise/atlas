import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { Link as RouterLink } from 'react-router-dom';
import type { ITaskListItem, IProject } from '@atlas/shared';
import { TaskTable } from '../../components/index.js';
import { COLOR } from '../../theme/colors.js';
import type { AgentSummary } from '../../api/types.js';

interface Props {
    projectId: string;
    tasks: ITaskListItem[];
    projects: IProject[];
    agents: AgentSummary[];
    ownerName: string;
    ownerAccent: string;
}

const MONO = '"JetBrains Mono", monospace';

export function TasksTabContent({
    projectId,
    tasks,
    projects,
    agents,
    ownerName,
    ownerAccent,
}: Props) {
    return (
        <Box>
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    mb: 1.5,
                }}
            >
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                    Showing{' '}
                    <Box component="span" sx={{ fontFamily: MONO, color: COLOR.text.primary }}>
                        {tasks.length}
                    </Box>{' '}
                    {tasks.length === 1 ? 'task' : 'tasks'} in this project
                </Typography>
                <Box
                    component={RouterLink}
                    // The Tasks page filters by project name, not id.
                    to={`/tasks?project=${encodeURIComponent(projects.find((p) => p.id === projectId)?.name ?? projectId)}`}
                    sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.25,
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: COLOR.brand.fg,
                        textDecoration: 'none',
                        '&:hover .icon-link-text': { textDecoration: 'underline' },
                    }}
                >
                    <Box component="span" className="icon-link-text">
                        Open in Tasks
                    </Box>
                    <Box
                        component="span"
                        className="material-symbols-rounded"
                        aria-hidden="true"
                        sx={{ fontSize: 14 }}
                    >
                        open_in_new
                    </Box>
                </Box>
            </Box>
            <TaskTable
                rows={tasks}
                // Every row is this project: its chip would only squeeze the title.
                projects={[]}
                agents={agents}
                ownerName={ownerName}
                ownerAccent={ownerAccent}
            />
        </Box>
    );
}
