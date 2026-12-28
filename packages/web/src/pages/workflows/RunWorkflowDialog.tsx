import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import type { IWorkflow } from '@atlas/shared';
import { useIssues } from '../../hooks/useIssues.js';
import { useStartWorkflowRun } from '../../hooks/useWorkflows.js';
import { COLOR } from '../../theme/colors.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

interface ReadyItem {
    id: string;
    title: string;
    queued: boolean;
}

export function RunWorkflowDialog({
    workflow,
    onClose,
}: {
    workflow: IWorkflow;
    onClose: () => void;
}) {
    const navigate = useNavigate();
    const { data: tree, isLoading } = useIssues({ projectId: workflow.project_id ?? undefined });
    const start = useStartWorkflowRun();
    const [itemId, setItemId] = useState('');

    // Items already queued for this workflow first — they're the ones it
    // would pick up on its own.
    const items = useMemo<ReadyItem[]>(() => {
        if (!tree) return [];
        return tree.tasks
            .filter((r) => r.status === 'ready')
            .map((r) => ({ id: r.id, title: r.title, queued: r.workflow_id === workflow.id }))
            .sort((a, b) => Number(b.queued) - Number(a.queued));
    }, [tree, workflow.id]);

    async function handleStart() {
        const { run_id } = await start.mutateAsync({ workflowId: workflow.id, itemId });
        onClose();
        navigate(`/workflows/${workflow.id}/runs/${run_id}`);
    }

    return (
        <Dialog open onClose={start.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontSize: 18, fontWeight: 600, pb: 1 }}>
                Run {workflow.name}
            </DialogTitle>
            <DialogContent
                sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
            >
                <TextField
                    select
                    label="Ready task"
                    value={itemId}
                    onChange={(e) => setItemId(e.target.value)}
                    disabled={isLoading}
                    fullWidth
                >
                    {items.map((i) => (
                        <MenuItem key={i.id} value={i.id}>
                            {i.id} — {i.title}
                            {i.queued ? ' (queued here)' : ''}
                        </MenuItem>
                    ))}
                </TextField>
                {!isLoading && items.length === 0 && (
                    <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                        No ready tasks in this project. Move a task to Ready to run it here.
                    </Typography>
                )}
                {start.error && <SspartAlert tone="error">{start.error.message}</SspartAlert>}
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    onClick={onClose}
                    disabled={start.isPending}>
                    Cancel
                </SspartButton>
                <SspartButton
                    disabled={!itemId || start.isPending}
                    onClick={() => void handleStart().catch(() => undefined)}>
                    {start.isPending ? 'Starting…' : 'Start run'}
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}
