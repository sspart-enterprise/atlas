import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { useChangePassword } from '../hooks/useAuth.js';

/** Current + new + confirm. Used on Profile and as the forced first-sign-in screen. */
export function ChangePasswordForm({ onDone }: { onDone?: () => void }) {
    const change = useChangePassword();
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [confirm, setConfirm] = useState('');
    const mismatch = confirm.length > 0 && confirm !== next;
    const ready = current.length > 0 && next.length >= 12 && next === confirm && !change.isPending;

    return (
        <Box
            component="form"
            onSubmit={(e) => {
                e.preventDefault();
                if (!ready) return;
                change.mutate(
                    { current_password: current, new_password: next },
                    {
                        onSuccess: () => {
                            setCurrent('');
                            setNext('');
                            setConfirm('');
                            onDone?.();
                        },
                    }
                );
            }}
            sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}
        >
            <TextField
                type="password"
                label="Current password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                size="small"
            />
            <TextField
                type="password"
                label="New password"
                autoComplete="new-password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
                helperText="At least 12 characters."
                size="small"
            />
            <TextField
                type="password"
                label="Confirm new password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                error={mismatch}
                helperText={mismatch ? 'The passwords do not match.' : ' '}
                size="small"
            />
            {change.error && <Alert severity="error">{change.error.message}</Alert>}
            <Box>
                <Button type="submit" variant="contained" disabled={!ready}>
                    {change.isPending ? 'Saving…' : 'Change password'}
                </Button>
            </Box>
        </Box>
    );
}
