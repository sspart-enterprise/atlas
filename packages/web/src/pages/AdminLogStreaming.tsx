import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type {
    CreateLogSinkInput,
    ILogSink,
    LogSinkHealth,
    LogSinkKind,
    UpdateLogSinkInput,
} from '@atlas/shared';
import { ConfirmActionModal } from '../components/ConfirmActionModal.js';
import {
    useActOnDeadLetters,
    useCreateLogSink,
    useDeleteLogSink,
    useLogSinkDeadLetters,
    useLogSinks,
    useTestLogSink,
    useUpdateLogSink,
} from '../hooks/useLogSinks.js';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { relativeTime } from '../utils/time.js';
import { SspartIcon } from '@sspart/ui/icon';

import { iconFor } from '../theme/icons.js';
import { SspartButton } from '@sspart/ui/button';

const MAX_SINKS = 10;
const mono = { fontFamily: font.mono, fontSize: 12 };

// The label carries the state, so colour is only a second cue.
const HEALTH: Record<LogSinkHealth, { label: string; color: 'success' | 'error' | 'default' }> = {
    ok: { label: 'Delivering', color: 'success' },
    failing: { label: 'Failing', color: 'error' },
    off: { label: 'Off', color: 'default' },
    new: { label: 'No events yet', color: 'default' },
};

const Icon = ({ name }: { name: string }) => (
    <SspartIcon name={iconFor(name)} size={18} />
);

// The API stops counting at 10,000 and returns 10,001 for "more" (SHOWN_COUNT_CAP in log-sinks.ts).
const shownCount = (n: number) => (n > 10_000 ? '10,000+' : n.toLocaleString('en-US'));
const target = (s: ILogSink) => (s.kind === 'webhook' ? (s.url ?? '') : `${s.host}:${s.port}`);

/** `datetime-local` has no zone: read it as the admin's local time. */
const localToIso = (v: string) => new Date(v).toISOString();

/** `turnOn`: opened from a disabled sink's "Turn on", so saving turns it on (with an optional backfill). */
function SinkDialog({
    sink,
    turnOn = false,
    onClose,
}: {
    sink: ILogSink | null;
    turnOn?: boolean;
    onClose: () => void;
}) {
    const create = useCreateLogSink();
    const update = useUpdateLogSink();
    const toast = useToast();
    const [name, setName] = useState(sink?.name ?? '');
    const [kind, setKind] = useState<LogSinkKind>(sink?.kind ?? 'webhook');
    const [url, setUrl] = useState(sink?.url ?? '');
    const [secret, setSecret] = useState(''); // never prefilled: the API never returns it
    const [host, setHost] = useState(sink?.host ?? '');
    const [port, setPort] = useState(String(sink?.port ?? 6514));
    const [ca, setCa] = useState(sink?.ca_pem ?? '');
    const [from, setFrom] = useState<'now' | 'date'>('now');
    const [when, setWhen] = useState('');
    const mutation = sink ? update : create;
    // A backfill needs the sink on (the API refuses one on a sink that stays off), so a date turns an off sink on.
    const enabling = sink !== null && !sink.enabled && (turnOn || from === 'date');

    const valid =
        name.trim() !== '' &&
        (kind === 'webhook'
            ? url.trim() !== '' && (sink !== null || secret.length >= 16)
            : host.trim() !== '' && Number(port) > 0) &&
        (from === 'now' || when !== '');

    const save = () => {
        const common = {
            name: name.trim(),
            ca_pem: ca.trim() || null,
            ...(from === 'date' ? { backfill_from: localToIso(when) } : {}),
        };
        const done = {
            onSuccess: () => {
                toast.show({ message: 'Sink saved' });
                onClose();
            },
        };
        if (sink) {
            const data: UpdateLogSinkInput =
                kind === 'webhook'
                    ? { ...common, url: url.trim(), ...(secret ? { secret } : {}) }
                    : { ...common, host: host.trim(), port: Number(port) };
            update.mutate(
                { id: sink.id, data: enabling ? { ...data, enabled: true } : data },
                done
            );
        } else {
            const data: CreateLogSinkInput =
                kind === 'webhook'
                    ? { kind, ...common, enabled: true, url: url.trim(), secret }
                    : { kind, ...common, enabled: true, host: host.trim(), port: Number(port) };
            create.mutate(data, done);
        }
    };

    return (
        <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="sink-dialog-title">
            <DialogTitle id="sink-dialog-title">
                {turnOn ? 'Turn on sink' : sink ? 'Edit sink' : 'Add sink'}
            </DialogTitle>
            <DialogContent>
                <Stack spacing={1} sx={{ pt: 0.5 }}>
                    <TextField
                        label="Name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                    />
                    <TextField
                        select
                        label="Kind"
                        value={kind}
                        disabled={sink !== null}
                        onChange={(e) => setKind(e.target.value as LogSinkKind)}
                    >
                        <MenuItem value="webhook">Webhook</MenuItem>
                        <MenuItem value="syslog">Syslog</MenuItem>
                    </TextField>
                    {kind === 'webhook' ? (
                        <>
                            <TextField
                                label="URL"
                                type="url"
                                value={url}
                                onChange={(e) => setUrl(e.target.value)}
                                required
                                placeholder="https://siem.example.com/hook"
                                helperText="https only, with no username or password in it"
                            />
                            <TextField
                                label="Signing secret"
                                type="password"
                                value={secret}
                                onChange={(e) => setSecret(e.target.value)}
                                required={sink === null}
                                autoComplete="new-password"
                                helperText={
                                    sink
                                        ? 'Leave empty to keep the saved secret'
                                        : 'At least 16 characters'
                                }
                                slotProps={{ htmlInput: { minLength: 16 } }}
                            />
                            {sink?.secret_set && (
                                <Typography
                                    variant='caption2'
                                    sx={{
                                        color: 'text.secondary',
                                    }}
                                >
                                    Secret set
                                </Typography>
                            )}
                        </>
                    ) : (
                        <Stack direction="row" spacing={1}>
                            <TextField
                                label="Host"
                                value={host}
                                onChange={(e) => setHost(e.target.value)}
                                required
                                fullWidth
                                helperText="A DNS name or an IP address"
                            />
                            <TextField
                                label="Port"
                                type="number"
                                value={port}
                                onChange={(e) => setPort(e.target.value)}
                                required
                                sx={{ width: 140 }}
                                slotProps={{ htmlInput: { min: 1, max: 65535 } }}
                            />
                        </Stack>
                    )}
                    <TextField
                        label="CA certificate (PEM, optional)"
                        value={ca}
                        onChange={(e) => setCa(e.target.value)}
                        multiline
                        minRows={4}
                        maxRows={10}
                        helperText="Only certificates signed by this CA are trusted"
                        slotProps={{ htmlInput: { style: { ...mono } } }}
                    />
                    <FormControl>
                        <FormLabel id="sink-from-label">Start from</FormLabel>
                        <RadioGroup
                            aria-labelledby="sink-from-label"
                            value={from}
                            onChange={(e) => setFrom(e.target.value as 'now' | 'date')}
                        >
                            <FormControlLabel value="now" control={<Radio />} label="Now" />
                            <FormControlLabel
                                value="date"
                                control={<Radio />}
                                label="A date and time"
                            />
                        </RadioGroup>
                        {from === 'date' && (
                            <TextField
                                type="datetime-local"
                                label="Events from"
                                value={when}
                                onChange={(e) => setWhen(e.target.value)}
                                required
                                slotProps={{ inputLabel: { shrink: true } }}
                            />
                        )}
                        {sink && !sink.enabled && (
                            <Typography
                                variant='caption2'
                                sx={{
                                    color: 'text.secondary',
                                }}
                            >
                                {turnOn
                                    ? 'Pick a date to also send the events from while it was off.'
                                    : 'This sink is off. Picking a date turns it on and sends the events from that date.'}
                            </Typography>
                        )}
                    </FormControl>
                    {mutation.error && <Alert severity="error">{mutation.error.message}</Alert>}
                </Stack>
            </DialogContent>
            <DialogActions>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Cancel</SspartButton>
                <SspartButton onClick={save} disabled={!valid || mutation.isPending}>
                    {enabling ? 'Turn on' : 'Save'}
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}

function DeadLettersDialog({ sink, onClose }: { sink: ILogSink; onClose: () => void }) {
    const {
        data: pages,
        isLoading,
        error,
        hasNextPage,
        fetchNextPage,
        isFetchingNextPage,
    } = useLogSinkDeadLetters(sink.id);
    const data = pages?.pages.flat() ?? [];
    const act = useActOnDeadLetters();
    const toast = useToast();
    const run = (action: 'retry' | 'discard') =>
        act.mutate(
            { id: sink.id, action },
            {
                onSuccess: ({ count }) => {
                    toast.show({
                        message: `${count} ${action === 'retry' ? 'queued again' : 'discarded'}`,
                    });
                    onClose();
                },
            }
        );
    return (
        <Dialog open onClose={onClose} fullWidth maxWidth="md" aria-labelledby="dead-dialog-title">
            <DialogTitle id="dead-dialog-title">Dead letters: {sink.name}</DialogTitle>
            <DialogContent>
                <Typography
                    variant='caption'
                    sx={{
                        color: 'text.secondary',
                        mb: 1,
                    }}
                    component='p'>
                    Events the receiver rejected five times. Retry puts them back in the queue;
                    discard deletes them.
                </Typography>
                {error && <Alert severity="error">{error.message}</Alert>}
                {!isLoading && data.length === 0 && (
                    <Typography variant='caption' component='p'>No dead letters.</Typography>
                )}
                {data.length > 0 && (
                    <Table size="small" aria-label="Dead letters">
                        <TableHead>
                            <TableRow>
                                <TableCell>ID</TableCell>
                                <TableCell>Action</TableCell>
                                <TableCell>When</TableCell>
                                <TableCell>Attempts</TableCell>
                                <TableCell>Last error</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {data.map((d) => (
                                <TableRow key={d.audit_id}>
                                    <TableCell sx={mono}>{d.audit_id}</TableCell>
                                    <TableCell sx={mono}>{d.action}</TableCell>
                                    <TableCell sx={mono}>
                                        {new Date(d.created_at).toLocaleString()}
                                    </TableCell>
                                    <TableCell sx={mono}>{d.attempts}</TableCell>
                                    <TableCell sx={{ ...mono, wordBreak: 'break-word' }}>
                                        {d.last_error ?? ''}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
                {hasNextPage && (
                    <Stack
                        direction="row"
                        spacing={1}
                        sx={{ alignItems: 'center', justifyContent: 'center', mt: 1 }}
                    >
                        <Typography
                            variant='caption2'
                            sx={[
                                {
                                    color: 'text.secondary',
                                },
                                ...(Array.isArray(mono) ? mono : [mono]),
                            ]}
                        >
                            {data.length.toLocaleString('en-US')} of {shownCount(sink.dead)} shown
                        </Typography>
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            size="small"
                            onClick={() => void fetchNextPage()}
                            disabled={isFetchingNextPage}>
                            Load more
                        </SspartButton>
                    </Stack>
                )}
                {act.error && (
                    <Alert severity="error" sx={{ mt: 1 }}>
                        {act.error.message}
                    </Alert>
                )}
            </DialogContent>
            <DialogActions>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Close</SspartButton>
                <SspartButton
                    tone='error'
                    variant='ghost'
                    onClick={() => run('discard')}
                    disabled={data.length === 0 || act.isPending}>
                    Discard all
                </SspartButton>
                <SspartButton
                    onClick={() => run('retry')}
                    disabled={data.length === 0 || act.isPending}>
                    Retry all
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}

/** Admin → Audit → Log streaming: where every audit event is also sent (ADR 0045). */
export function AdminLogStreaming() {
    const { data: sinks = [] } = useLogSinks();
    const toast = useToast();
    const update = useUpdateLogSink();
    const remove = useDeleteLogSink();
    const test = useTestLogSink();
    const [editing, setEditing] = useState<ILogSink | 'new' | null>(null);
    const [turningOn, setTurningOn] = useState(false);
    const [deleting, setDeleting] = useState<ILogSink | null>(null);
    const [deadFor, setDeadFor] = useState<string | null>(null);
    const deadSink = sinks.find((s) => s.id === deadFor) ?? null;

    const sendTest = (s: ILogSink) =>
        test.mutate(s.id, {
            onSuccess: (r) =>
                toast.show({
                    message: r.ok
                        ? 'Test event delivered'
                        : `Test failed: ${r.error ?? 'unknown error'}`,
                }),
            onError: (e) => toast.show({ message: `Test failed: ${e.message}` }),
        });

    return (
        <Box component="section" aria-labelledby="log-streaming-title" sx={{ mb: 2.5 }}>
            <Box
                sx={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 1,
                    mb: 1,
                }}
            >
                <Box>
                    <Typography id="log-streaming-title" component="h2" variant='subtitle2'>
                        Log streaming
                    </Typography>
                    <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                        Send every audit event to your SIEM as it happens: an HTTPS webhook or
                        syslog over TLS.
                    </Typography>
                </Box>
                <Box
                    sx={{
                        flexShrink: 0
                    }}>
                    <SspartButton
                        onClick={() => {
                            setTurningOn(false);
                            setEditing('new');
                        }}
                        disabled={sinks.length >= MAX_SINKS}>
                        Add sink
                    </SspartButton>
                </Box>
            </Box>
            {sinks.length === 0 ? (
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                    No sinks yet. Events are kept in the audit log either way.
                </Typography>
            ) : (
                <Box sx={{ overflowX: 'auto' }}>
                    <Table
                        size="small"
                        aria-label="Log sinks"
                        sx={{ '& th': { whiteSpace: 'nowrap' } }}
                    >
                        <TableHead>
                            <TableRow>
                                <TableCell>Name</TableCell>
                                <TableCell>Target</TableCell>
                                <TableCell>Status</TableCell>
                                <TableCell>Last delivered</TableCell>
                                <TableCell>Waiting</TableCell>
                                <TableCell align="right">Actions</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {sinks.map((s) => {
                                const h = HEALTH[s.health];
                                return (
                                    <TableRow key={s.id}>
                                        <TableCell sx={{ fontSize: 13, minWidth: 160 }}>
                                            {s.name}
                                        </TableCell>
                                        <TableCell
                                            sx={{
                                                ...mono,
                                                minWidth: 240,
                                                overflowWrap: 'anywhere',
                                            }}
                                        >
                                            {target(s)}
                                        </TableCell>
                                        <TableCell>
                                            <Chip
                                                size="small"
                                                label={h.label}
                                                color={h.color}
                                                variant={
                                                    h.color === 'default' ? 'outlined' : 'filled'
                                                }
                                            />
                                            {s.health === 'failing' && s.last_error && (
                                                <Typography
                                                    variant='caption2'
                                                    sx={{
                                                        color: 'text.secondary',
                                                        display: 'block',
                                                        mt: 0.25,
                                                    }}
                                                >
                                                    {s.last_error}
                                                </Typography>
                                            )}
                                        </TableCell>
                                        <TableCell sx={mono}>
                                            {relativeTime(s.last_delivered_at)}
                                        </TableCell>
                                        <TableCell sx={mono}>
                                            {shownCount(s.pending)}
                                            {s.dead > 0 && (
                                                <>
                                                    {' · '}
                                                    <Link
                                                        component="button"
                                                        type="button"
                                                        sx={{ ...mono, verticalAlign: 'baseline' }}
                                                        onClick={() => setDeadFor(s.id)}
                                                    >
                                                        {shownCount(s.dead)} dead
                                                    </Link>
                                                </>
                                            )}
                                        </TableCell>
                                        <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                                            <SspartButton
                                                tone='neutral'
                                                variant='ghost'
                                                size="small"
                                                icon={<Icon name="send" />}
                                                onClick={() => sendTest(s)}
                                                disabled={test.isPending}>
                                                Send test event
                                            </SspartButton>
                                            <SspartButton
                                                tone='neutral'
                                                variant='ghost'
                                                size="small"
                                                onClick={() => {
                                                    setTurningOn(false);
                                                    setEditing(s);
                                                }}
                                                aria-label={`Edit ${s.name}`}>
                                                Edit
                                            </SspartButton>
                                            <SspartButton
                                                tone='neutral'
                                                variant='ghost'
                                                size="small"
                                                disabled={update.isPending}
                                                aria-label={`${s.enabled ? 'Turn off' : 'Turn on'} ${s.name}`}
                                                // Turning on offers a backfill for the off period (ADR 0045 decision 10).
                                                onClick={() => {
                                                    if (s.enabled)
                                                        return update.mutate({
                                                            id: s.id,
                                                            data: { enabled: false },
                                                        });
                                                    setTurningOn(true);
                                                    setEditing(s);
                                                }}>
                                                {s.enabled ? 'Turn off' : 'Turn on'}
                                            </SspartButton>
                                            <SspartButton
                                                tone='error'
                                                variant='ghost'
                                                size="small"
                                                onClick={() => setDeleting(s)}
                                                aria-label={`Delete ${s.name}`}>
                                                Delete
                                            </SspartButton>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </Box>
            )}
            {update.error && (
                <Alert severity="error" sx={{ mt: 1 }}>
                    {update.error.message}
                </Alert>
            )}
            {editing && (
                <SinkDialog
                    sink={editing === 'new' ? null : editing}
                    turnOn={turningOn}
                    onClose={() => setEditing(null)}
                />
            )}
            {deadSink && <DeadLettersDialog sink={deadSink} onClose={() => setDeadFor(null)} />}
            <ConfirmActionModal
                open={deleting !== null}
                title="Delete sink"
                body={`Delete ${deleting?.name ?? ''}? Events still waiting for it are dropped. They stay in the audit log.`}
                confirmLabel="Delete"
                tone="destructive"
                busy={remove.isPending}
                onCancel={() => setDeleting(null)}
                onConfirm={() => {
                    if (deleting)
                        remove.mutate(deleting.id, { onSettled: () => setDeleting(null) });
                }}
            />
        </Box>
    );
}
