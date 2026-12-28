import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import RadioGroup from '@mui/material/RadioGroup';
import Radio from '@mui/material/Radio';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import {
    SetReminderSchema,
    type SetReminderInput,
    type ReminderScheduleKind,
    type ReminderChannel,
    type IReminder,
} from '@atlas/shared';
import { useCreateReminder, useUpdateReminder } from '../../hooks/useReminders.js';
import { usePreferences } from '../../hooks/usePreferences.js';
import { fromZonedInput, resolveZone, toZonedInput } from './snooze.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { SspartButton } from '@sspart/ui/button';

import { SspartDialog } from '@sspart/ui/overlays';

import { SspartCheckbox, SspartSwitch, SspartTextField } from '@sspart/ui/inputs';

interface Props {
    open: boolean;
    onClose: () => void;
    /** When set, the modal renders in edit mode and dispatches a PATCH instead
     *  of a POST on submit. */
    editing?: IReminder | null;
}

const LABEL_MAX = 200;

const WEEKDAYS: { value: number; label: string }[] = [
    { value: 1, label: 'Mon' },
    { value: 2, label: 'Tue' },
    { value: 3, label: 'Wed' },
    { value: 4, label: 'Thu' },
    { value: 5, label: 'Fri' },
    { value: 6, label: 'Sat' },
    { value: 7, label: 'Sun' },
];

export function NewReminderModal({ open, onClose, editing }: Props) {
    const toast = useToast();
    const createReminder = useCreateReminder();
    const updateReminder = useUpdateReminder();
    const isEdit = !!editing;
    const mutation = isEdit ? updateReminder : createReminder;
    // Every schedule kind is in the Owner's zone: the server runs daily /
    // weekly / cron there, so "Once at 09:00" means 09:00 there too.
    const zone = resolveZone(usePreferences().data?.timezone);

    const labelRef = useRef<HTMLInputElement | null>(null);
    const [label, setLabel] = useState('');
    const [body, setBody] = useState('');
    const [kind, setKind] = useState<ReminderScheduleKind>('once');
    const [once, setOnce] = useState(() => defaultOnceValue(zone));
    const [daily, setDaily] = useState('09:00');
    const [weeklyTime, setWeeklyTime] = useState('09:00');
    const [weekdays, setWeekdays] = useState<number[]>([1, 2, 3, 4, 5]);
    const [cron, setCron] = useState('0 9 * * 1-5');
    const [channel, setChannel] = useState<ReminderChannel>('notification');
    // ADR 0052 — the fire sends the body to the Atlas Assistant instead of a plain reminder.
    const [askAssistant, setAskAssistant] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function reset() {
        setLabel('');
        setBody('');
        setKind('once');
        setOnce(defaultOnceValue(zone));
        setDaily('09:00');
        setWeeklyTime('09:00');
        setWeekdays([1, 2, 3, 4, 5]);
        setCron('0 9 * * 1-5');
        setChannel('notification');
        setAskAssistant(false);
        setError(null);
    }

    // When the modal opens in edit mode, hydrate the form from the row so the
    // user sees their existing values. Closing/re-opening with `editing=null`
    // re-runs the reset path via the create branch.
    useEffect(() => {
        if (!open) return;
        if (editing) {
            setLabel(editing.label);
            setBody(editing.body ?? '');
            setChannel(editing.channel);
            setAskAssistant(editing.action === 'assistant');
            hydrateScheduleFromRow(editing, zone, {
                setKind,
                setOnce,
                setDaily,
                setWeeklyTime,
                setWeekdays,
                setCron,
            });
            setError(null);
        } else {
            reset();
        }
    }, [open, editing]);

    function handleClose() {
        if (mutation.isPending) return;
        reset();
        onClose();
    }

    function toggleWeekday(d: number, checked: boolean) {
        setWeekdays((prev) => {
            const next = checked ? [...prev, d] : prev.filter((x) => x !== d);
            return next.sort((a, b) => a - b);
        });
    }

    function handleSubmit() {
        setError(null);
        const built = buildSchedule(kind, { once, daily, weeklyTime, weekdays, cron }, zone);
        if ('error' in built) {
            setError(built.error);
            return;
        }
        const schedule = built.schedule;
        const candidate: SetReminderInput = {
            label: label.trim(),
            body: body.trim(),
            schedule,
            channel,
            action: askAssistant ? 'assistant' : 'notify',
        };
        if (askAssistant && !candidate.body) {
            setError('Write what the assistant should do each time');
            return;
        }
        const parsed = SetReminderSchema.safeParse(candidate);
        if (!parsed.success) {
            setError(parsed.error.issues[0]?.message ?? 'Invalid reminder');
            return;
        }
        if (isEdit && editing) {
            updateReminder.mutate(
                { id: editing.id, patch: parsed.data },
                {
                    onSuccess: () => {
                        toast.show({ message: `Reminder "${candidate.label}" updated` });
                        reset();
                        onClose();
                    },
                    onError: (e: Error) => setError(e.message),
                }
            );
        } else {
            createReminder.mutate(parsed.data, {
                onSuccess: () => {
                    toast.show({ message: `Reminder "${candidate.label}" created` });
                    reset();
                    onClose();
                },
                onError: (e: Error) => setError(e.message),
            });
        }
    }

    return (
        <SspartDialog
            open={open}
            onClose={handleClose}
            title={isEdit ? 'Edit reminder' : 'New reminder'}
            dividers
            actions={<>
                <SspartButton
                    tone='neutral'
                    variant='ghost'
                    onClick={handleClose}
                    disabled={mutation.isPending}>
                    Cancel
                </SspartButton>
                <SspartButton
                    onClick={handleSubmit}
                    disabled={mutation.isPending || label.trim() === ''}>
                    {mutation.isPending
                        ? isEdit
                            ? 'Saving…'
                            : 'Creating…'
                        : isEdit
                          ? 'Save changes'
                          : 'Create reminder'}
                </SspartButton>
            </>}>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <SspartTextField
                    label="Label"
                    value={label}
                    required
                    autoFocus
                    hint={`${label.length}/${LABEL_MAX}`}
                    onChange={setLabel}
                    ref={labelRef}
                    maxLength={LABEL_MAX} />
                <SspartSwitch
                    size='small'
                    label="Ask the Atlas Assistant"
                    checked={askAssistant}
                    onChange={setAskAssistant} />
                <SspartTextField
                    label={askAssistant ? 'What should the assistant do?' : 'Body (optional)'}
                    value={body}
                    multiline
                    minRows={1}
                    maxRows={6}
                    hint={askAssistant
                        ? 'e.g. “Summarise what got done in Billing this week”. The reply arrives in your Telegram or Slack, or in Chat.'
                        : undefined}
                    onChange={setBody} />

                <Box>
                    <FormLabel sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                        Schedule
                    </FormLabel>
                    <RadioGroup
                        row
                        value={kind}
                        onChange={(_, v) => setKind(v as ReminderScheduleKind)}
                        // Two by two on a phone: four in a row left "Cron" alone on a second line.
                        sx={{
                            mt: 0.5,
                            display: 'grid',
                            gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, auto)' },
                            justifyContent: 'start',
                        }}
                    >
                        <FormControlLabel
                            value="once"
                            control={<Radio size="small" />}
                            label="Once"
                        />
                        <FormControlLabel
                            value="daily"
                            control={<Radio size="small" />}
                            label="Daily"
                        />
                        <FormControlLabel
                            value="weekly"
                            control={<Radio size="small" />}
                            label="Weekly"
                        />
                        <FormControlLabel
                            value="cron"
                            control={<Radio size="small" />}
                            label="Cron"
                        />
                    </RadioGroup>

                    {kind === 'once' && (
                        <Box sx={{ mt: 1, width: 280, maxWidth: '100%' }}>
                            <SspartTextField
                                label="When"
                                type="datetime-local"
                                value={once}
                                hint={`In ${zone}`}
                                onChange={setOnce} />
                        </Box>
                    )}
                    {kind === 'daily' && (
                        <Box sx={{ mt: 1, width: 160 }}>
                            <SspartTextField label="Time" type="time" value={daily} onChange={setDaily} />
                        </Box>
                    )}
                    {kind === 'weekly' && (
                        <Box sx={{ mt: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
                            <Box sx={{ width: 160 }}>
                                <SspartTextField label="Time" type="time" value={weeklyTime} onChange={setWeeklyTime} />
                            </Box>
                            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                                {WEEKDAYS.map((w) => (
                                    <SspartCheckbox
                                        size='small'
                                        label={<Typography sx={{ fontSize: 13 }}>
                                            {w.label}
                                        </Typography>}
                                        checked={weekdays.includes(w.value)}
                                        onChange={(on) =>
                                            toggleWeekday(w.value, on)} />
                                ))}
                            </Box>
                        </Box>
                    )}
                    {kind === 'cron' && (
                        <Box sx={{ mt: 1 }}>
                            <SspartTextField
                                label="Cron expression"
                                value={cron}
                                hint="e.g. 0 9 * * 1-5 (Mon–Fri 9 AM)"
                                onChange={setCron} />
                        </Box>
                    )}
                </Box>

                <Box sx={{ display: askAssistant ? 'none' : undefined }}>
                    <FormLabel sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                        Channel
                    </FormLabel>
                    <RadioGroup
                        row
                        value={channel}
                        onChange={(_, v) => setChannel(v as ReminderChannel)}
                        // A column on a phone, so "Both" never sits alone on a second line.
                        sx={{
                            mt: 0.5,
                            display: 'grid',
                            gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, auto)' },
                            justifyContent: 'start',
                        }}
                    >
                        <FormControlLabel
                            value="notification"
                            control={<Radio size="small" />}
                            label="In-app"
                        />
                        <FormControlLabel
                            value="external"
                            control={<Radio size="small" />}
                            label="External Notification"
                        />
                        <FormControlLabel
                            value="both"
                            control={<Radio size="small" />}
                            label="Both"
                        />
                    </RadioGroup>
                </Box>

                {error && (
                    <Typography role="alert" sx={{ fontSize: 13, color: COLOR.error.fg }}>
                        {error}
                    </Typography>
                )}
            </Box>
        </SspartDialog>
    );
}

interface ScheduleFields {
    once: string;
    daily: string;
    weeklyTime: string;
    weekdays: number[];
    cron: string;
}

type Built = { schedule: SetReminderInput['schedule'] } | { error: string };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function buildSchedule(
    kind: ReminderScheduleKind,
    f: ScheduleFields,
    zone: string,
    now: Date = new Date()
): Built {
    switch (kind) {
        case 'once': {
            const at = fromZonedInput(f.once, zone);
            if (!at || Number.isNaN(at.getTime())) return { error: 'Pick a date and time.' };
            if (at.getTime() <= now.getTime()) return { error: 'Pick a time in the future.' };
            return { schedule: { kind: 'once', at: at.toISOString() } };
        }
        case 'daily':
            if (!HHMM.test(f.daily)) return { error: 'Pick a time.' };
            return { schedule: { kind: 'daily', time_of_day: f.daily } };
        case 'weekly':
            if (!HHMM.test(f.weeklyTime)) return { error: 'Pick a time.' };
            if (f.weekdays.length === 0) return { error: 'Pick at least one weekday.' };
            return {
                schedule: { kind: 'weekly', weekdays: f.weekdays, time_of_day: f.weeklyTime },
            };
        case 'cron':
            if (f.cron.trim() === '') return { error: 'Enter a cron expression.' };
            return { schedule: { kind: 'cron', expr: f.cron.trim() } };
        /* v8 ignore next 2 */
        default:
            return { error: 'Pick a schedule.' };
    }
}

interface ScheduleSetters {
    setKind: (k: ReminderScheduleKind) => void;
    setOnce: (v: string) => void;
    setDaily: (v: string) => void;
    setWeeklyTime: (v: string) => void;
    setWeekdays: (v: number[]) => void;
    setCron: (v: string) => void;
}

// Reverse of `buildSchedule` — given a reminder row, populate the form
// fields so the edit modal renders the user's existing schedule.
function hydrateScheduleFromRow(r: IReminder, zone: string, s: ScheduleSetters): void {
    s.setKind(r.schedule_kind);
    switch (r.schedule_kind) {
        case 'once': {
            // schedule_value is an ISO instant; the input shows its wall clock in the Owner zone.
            const d = new Date(r.schedule_value);
            if (!Number.isNaN(d.getTime())) s.setOnce(toZonedInput(d, zone));
            return;
        }
        case 'daily':
            s.setDaily(r.schedule_value);
            return;
        case 'weekly': {
            const [hhmm, csv] = r.schedule_value.split('|');
            s.setWeeklyTime(hhmm ?? '09:00');
            s.setWeekdays(
                (csv ?? '')
                    .split(',')
                    .map((n) => Number(n.trim()))
                    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 7)
            );
            return;
        }
        case 'cron':
            s.setCron(r.schedule_value);
            return;
    }
}

function defaultOnceValue(zone: string): string {
    return toZonedInput(new Date(Date.now() + 60 * 60 * 1000), zone);
}
