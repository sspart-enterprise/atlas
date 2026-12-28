import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Alert from '@mui/material/Alert';
import Typography from '@mui/material/Typography';
import type { ISubTask } from '@atlas/shared';
import { useReorderSubTasks } from '../../hooks/useTasks.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';

interface Props {
    taskId: string;
    subTasks: ISubTask[];
    onClose: () => void;
}

function Arrow({ name }: { name: string }) {
    return (
        <Box
            component="span"
            className="material-symbols-rounded"
            aria-hidden="true"
            sx={{ fontSize: 18 }}
        >
            {name}
        </Box>
    );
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
                            <IconButton
                                size="small"
                                aria-label={`Move ${s.id} up`}
                                disabled={i === 0}
                                onClick={() => move(i, -1)}
                            >
                                <Arrow name="arrow_upward" />
                            </IconButton>
                            <IconButton
                                size="small"
                                aria-label={`Move ${s.id} down`}
                                disabled={i === order.length - 1}
                                onClick={() => move(i, 1)}
                            >
                                <Arrow name="arrow_downward" />
                            </IconButton>
                        </Box>
                    ))}
                </Box>
                {reorder.error && (
                    <Alert severity="error" sx={{ mt: 1 }}>
                        {reorder.error.message}
                    </Alert>
                )}
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
                <Button variant="outlined" onClick={onClose} disabled={reorder.isPending}>
                    Cancel
                </Button>
                <Button
                    variant="contained"
                    disabled={reorder.isPending || unchanged}
                    onClick={() =>
                        reorder.mutate(
                            { taskId, ids: order.map((s) => s.id) },
                            { onSuccess: onClose }
                        )
                    }
                    sx={{
                        bgcolor: COLOR.brand.fill,
                        boxShadow: 'none',
                        '&:hover': { bgcolor: COLOR.brand.fillHover, boxShadow: 'none' },
                    }}
                >
                    {reorder.isPending ? 'Saving…' : 'Save order'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
