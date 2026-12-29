// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import { useChangePassword } from '../hooks/useAuth.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

import { SspartTextField } from '@sspart/ui/inputs';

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
            <SspartTextField
                type="password"
                label="Current password"
                autoComplete="current-password"
                value={current}
                onChange={setCurrent} />
            <SspartTextField
                type="password"
                label="New password"
                autoComplete="new-password"
                value={next}
                hint="At least 12 characters."
                onChange={setNext} />
            <SspartTextField
                type="password"
                label="Confirm new password"
                autoComplete="new-password"
                value={confirm}
                error={mismatch ? 'The passwords do not match.' : null}
                onChange={setConfirm} />
            {change.error && <SspartAlert tone="error">{change.error.message}</SspartAlert>}
            <Box>
                <SspartButton type="submit" disabled={!ready}>
                    {change.isPending ? 'Saving…' : 'Change password'}
                </SspartButton>
            </Box>
        </Box>
    );
}
