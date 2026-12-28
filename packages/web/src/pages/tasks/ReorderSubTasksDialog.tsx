import { useState } from 'react';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import type { ISubTask } from '@atlas/shared';
import { useReorderSubTasks } from '../../hooks/useTasks.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { SspartIcon } from '@sspart/ui/icon';

import { iconFor } from '../../theme/icons.js';
import { SspartButton, SspartIconButton } from '@sspart/ui/button';

import { SspartAlert } from '@sspart/ui/feedback';

interface Props {
    taskId: string;
    subTasks: ISubTask[];
    onClose: () => void;
}

function Arrow({ name }: { name: string }) {
    return <SspartIcon name={iconFor(name)} size={18} />;
}

/** Sets the order a Task's Sub-tasks steps run its sub-tasks in. */
export function ReorderSubTasksDialog({ taskId, subTasks, onClose }: Props) {
    const [order, setOrder] = useState(subTasks);
    const reorder = useReorderSubTasks();
    const unchanged = order.every((s, i) => s.id === subTasks[i]?.id);
    const move = (i: number, by: -1 | 1) =>
        setOrder((o) => {
            const next = [...o];
            const [row] = next.splice(i, 1);
            if (row) next.splice(i + by, 0, row);
            return next;
        });

    return (
        <Dialog open onClose={reorder.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontSize: 18, fontWeight: 600, pb: 0.5 }}>
                Reorder sub-tasks
            </DialogTitle>
            <DialogContent>
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, mb: 1 }}>
                    The Task&apos;s workflow runs its sub-tasks top to bottom, one at a time,
                    skipping any that are in review or done.
                </Typography>
                <Box
                    component="ol"
                    aria-label="Sub-task order"
                    sx={{ listStyle: 'none', m: 0, p: 0 }}
                >
                    {order.map((s, i) => (
                        <Box
                            component="li"
                            key={s.id}
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1,
                                py: 0.75,
                                borderTop: i === 0 ? 0 : `1px solid ${COLOR.border.base}`,
                            }}
                        >
                            <Typography
                                sx={{
                                    fontSize: 11.5,
                                    fontFamily: font.mono,
                                    color: COLOR.text.secondary,
                                    minWidth: 64,
                                }}
                            >
                                {s.id}
                            </Typography>
                            <Typography
                                sx={{
                                    fontSize: 13,
                                    color: COLOR.text.primary,
                                    flex: 1,
                                    minWidth: 0,
                                }}
                                noWrap
                            >
                                {s.title}
                            </Typography>
                            <SspartIconButton
                                icon={<Arrow name="arrow_upward" />}
                                label={`Move ${s.id} up`}
                                size="small"
                                disabled={i === 0}
                                onClick={() => move(i, -1)} />
                            <SspartIconButton
                                icon={<Arrow name="arrow_downward" />}
                                label={`Move ${s.id} down`}
                                size="small"
                                disabled={i === order.length - 1}
                                onClick={() => move(i, 1)} />
                        </Box>
                    ))}
                </Box>
                {reorder.error && (
                    <Box
                        sx={{
                            mt: 1
                        }}>
                        <SspartAlert tone="error">
                            {reorder.error.message}
                        </SspartAlert>
                    </Box>
                )}
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    onClick={onClose}
                    disabled={reorder.isPending}>
                    Cancel
                </SspartButton>
                <SspartButton
                    disabled={reorder.isPending || unchanged}
                    onClick={() =>
                        reorder.mutate(
                            { taskId, ids: order.map((s) => s.id) },
                            { onSuccess: onClose }
                        )
                    }>
                    {reorder.isPending ? 'Saving…' : 'Save order'}
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}
