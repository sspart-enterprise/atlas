import { useState } from 'react';
import Box from '@mui/material/Box';
import TextField from '@mui/material/TextField';
import { useChangePassword } from '../hooks/useAuth.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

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
            sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}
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
            {change.error && <SspartAlert tone="error">{change.error.message}</SspartAlert>}
            <Box>
                <SspartButton type="submit" disabled={!ready}>
                    {change.isPending ? 'Saving…' : 'Change password'}
                </SspartButton>
            </Box>
        </Box>
    );
}
