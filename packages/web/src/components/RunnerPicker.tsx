import { useEffect } from 'react';
import Alert from '@mui/material/Alert';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import { Link as RouterLink } from 'react-router-dom';
import Link from '@mui/material/Link';
import { useRunners } from '../hooks/useRunners.js';

interface RunnerPickerProps {
    value: string;
    onChange: (runnerId: string) => void;
    disabled?: boolean;
}

/**
 * Spec §7.4 / §9: which of my runners hosts a terminal. Lists my online
 * runners and picks the first; with none online it says how to start one,
 * and the caller keeps its Start button disabled (`value` stays empty).
 */
export function RunnerPicker({ value, onChange, disabled = false }: RunnerPickerProps) {
    const { data: runners, isLoading } = useRunners('mine');
    const online = (runners ?? []).filter((r) => r.status === 'online' && !r.revoked_at);

    useEffect(() => {
        const first = online[0];
        if (!online.some((r) => r.id === value)) onChange(first?.id ?? '');
    }, [online, value, onChange]);

    if (isLoading) return null;
    if (online.length === 0) {
        return (
            <Alert severity="warning" sx={{ mb: 3 }}>
                No runner online. Start <code>atlas-runner run</code> on your machine, or{' '}
                <Link component={RouterLink} to="/runners">
                    add a runner
                </Link>
                .
            </Alert>
        );
    }
    return (
        <TextField
            select
            size="small"
            label="Runner"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled}
            fullWidth
            helperText="The terminal runs on this machine, with its git, gh and CLI logins."
            sx={{ mb: 3 }}
        >
            {online.map((r) => (
                <MenuItem key={r.id} value={r.id}>
                    {r.name}
                    {r.hostname ? ` (${r.hostname})` : ''}
                </MenuItem>
            ))}
        </TextField>
    );
}
