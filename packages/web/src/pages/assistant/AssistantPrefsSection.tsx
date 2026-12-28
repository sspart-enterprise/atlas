import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import {
    useAssistantDigest,
    useAssistantMemory,
    useAssistantSettings,
    useSaveAssistantDigest,
    useSaveAssistantMemory,
} from '../../hooks/useChat.js';
import { useToast } from '../../hooks/useToast.js';
import { SettingsSection } from '../settings/SettingsSection.js';

// ADR 0052 — a person's assistant settings: the morning digest (a daily
// assistant reminder) and the notes it remembers about them.

function Digest() {
    const toast = useToast();
    const { data } = useAssistantDigest();
    const save = useSaveAssistantDigest();
    const [time, setTime] = useState('08:00');
    useEffect(() => {
        if (data) setTime(data.time_of_day);
    }, [data]);
    const apply = (enabled: boolean, at = time) =>
        save.mutate(
            { enabled, time_of_day: at },
            { onError: (e: Error) => toast.show({ message: 'Could not save the digest', detail: e.message }) }
        );
    return (
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <FormControlLabel
                control={<Switch checked={!!data?.enabled} disabled={!data || save.isPending} onChange={(e) => apply(e.target.checked)} />}
                label="Morning digest"
            />
            <TextField
                type="time"
                size="small"
                label="At"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                onBlur={() => data?.enabled && time !== data.time_of_day && apply(true)}
                slotProps={{ htmlInput: { 'aria-label': 'Digest time' } }}
            />
        </Stack>
    );
}

function Memory() {
    const toast = useToast();
    const { data } = useAssistantMemory();
    const save = useSaveAssistantMemory();
    const [body, setBody] = useState('');
    useEffect(() => {
        if (data) setBody(data.body_md);
    }, [data]);
    const dirty = !!data && body !== data.body_md;
    return (
        <Stack spacing={1}>
            <TextField
                label="What the assistant remembers about you"
                multiline
                minRows={3}
                maxRows={12}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                helperText={`${body.length}/4000. The assistant adds lines when you tell it something lasting ("my main project is Billing"); edit or clear them here.`}
                error={body.length > 4000}
            />
            <Stack direction="row" spacing={1}>
                <Button
                    variant="contained"
                    disabled={!dirty || body.length > 4000 || save.isPending}
                    onClick={() => save.mutate(body, { onSuccess: () => toast.show({ message: 'Memory saved' }) })}
                >
                    Save
                </Button>
                <Button
                    color="error"
                    disabled={!data?.body_md || save.isPending}
                    onClick={() => save.mutate('', { onSuccess: () => toast.show({ message: 'Memory cleared' }) })}
                >
                    Clear
                </Button>
            </Stack>
        </Stack>
    );
}

/** Hidden until an org admin has set up the assistant. */
export function AssistantPrefsSection() {
    const { data } = useAssistantSettings();
    if (!data?.configured) return null;
    return (
        <SettingsSection
            title="Atlas Assistant"
            subtitle="The digest is a short morning summary from the assistant (what needs you, failed runs, reminders due), sent to your Telegram or Slack, or to Chat. It runs in your timezone and uses your daily allowance."
        >
            <Stack spacing={2}>
                <Digest />
                <Memory />
            </Stack>
        </SettingsSection>
    );
}
