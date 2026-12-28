import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';
import { SspartButton } from '@sspart/ui/button';

interface Props {
    open: boolean;
    title: string;
    body: string;
    confirmLabel: string;
    /** Visual tone of the confirm button. 'destructive' uses the error color
     *  (Detach), 'warning' uses an amber (Dismiss / irreversible-but-not-
     *  destructive), 'primary' is the default green (Accept / install). */
    tone?: 'primary' | 'warning' | 'destructive';
    busy?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

const CONFIRM_TONE = { primary: 'brand', warning: 'warning', destructive: 'error' } as const;

export function ConfirmActionModal({
    open,
    title,
    body,
    confirmLabel,
    tone = 'primary',
    busy = false,
    onConfirm,
    onCancel,
}: Props) {
    return (
        <Dialog open={open} onClose={onCancel} maxWidth="xs" fullWidth>
            <DialogTitle sx={{ fontWeight: 600 }}>{title}</DialogTitle>
            <DialogContent>
                <Typography
                    sx={{ fontSize: 13.5, color: COLOR.text.secondary, whiteSpace: 'pre-line' }}
                >
                    {body}
                </Typography>
            </DialogContent>
            <DialogActions sx={{ px: 1.5, pb: 1.25 }}>
                <SspartButton tone='neutral' variant='ghost' onClick={onCancel} disabled={busy}>
                    Cancel
                </SspartButton>
                <SspartButton tone={CONFIRM_TONE[tone]} onClick={onConfirm} disabled={busy}>
                    {busy ? 'Working…' : confirmLabel}
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}
