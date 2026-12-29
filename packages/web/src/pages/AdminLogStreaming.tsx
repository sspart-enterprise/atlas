// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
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
import { font } from '@sspart/core/tokens';
import { relativeTime } from '../utils/time.js';
import { SspartButton, SspartLinkButton } from '@sspart/ui/button';

import { SspartAlert } from '@sspart/ui/feedback';
import { SspartBadge } from '@sspart/ui/data';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartSelect, SspartTextField, SspartRadioGroup } from '@sspart/ui/inputs';

import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText, SspartStack } from '@sspart/ui/layout';

const MAX_SINKS = 10;
const mono = { fontFamily: font.mono, fontSize: 12 };

// The label carries the state, so colour is only a second cue.
const HEALTH: Record<LogSinkHealth, { label: string; tone: 'success' | 'error' | 'neutral' }> = {
    ok: { label: 'Delivering', tone: 'success' },
    failing: { label: 'Failing', tone: 'error' },
    off: { label: 'Off', tone: 'neutral' },
    new: { label: 'No events yet', tone: 'neutral' },
};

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
        <SspartDialog
            open
            onClose={onClose}
            title={turnOn ? 'Turn on sink' : sink ? 'Edit sink' : 'Add sink'}
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Cancel</SspartButton>
                <SspartButton onClick={save} disabled={!valid || mutation.isPending}>
                    {enabling ? 'Turn on' : 'Save'}
                </SspartButton>
            </>}>
            <SspartStack spacing={1} sx={{ pt: 0.5 }}>
                <SspartTextField label="Name" value={name} required onChange={setName} />
                <SspartSelect
                    label="Kind"
                    value={kind}
                    disabled={sink !== null}
                    onChange={(v) => setKind(v as LogSinkKind)}
                    options={[{
                        value: "webhook",
                        label: 'Webhook'
                    }, {
                        value: "syslog",
                        label: 'Syslog'
                    }]} />
                {kind === 'webhook' ? (
                    <>
                        <SspartTextField
                            label="URL"
                            type="url"
                            value={url}
                            required
                            placeholder="https://siem.example.com/hook"
                            hint="https only, with no username or password in it"
                            onChange={setUrl} />
                        <SspartTextField
                            label="Signing secret"
                            type="password"
                            value={secret}
                            onChange={setSecret}
                            required={sink === null}
                            autoComplete="new-password"
                            hint={sink ? 'Leave empty to keep the saved secret' : 'At least 16 characters'}
                            minLength={16}
                        />
                        {sink?.secret_set && (
                            <SspartText
                                variant='caption2'
                                tone='secondary'
                            >
                                Secret set
                            </SspartText>
                        )}
                    </>
                ) : (
                    <SspartStack direction="row" spacing={1}>
                        <SspartTextField
                            label="Host"
                            value={host}
                            required
                            hint="A DNS name or an IP address"
                            onChange={setHost} />
                        <Box sx={{ width: 140 }}>
                            <SspartTextField
                                label="Port"
                                type="number"
                                value={port}
                                required
                                onChange={setPort}
                                min={1}
                                max={65535} />
                        </Box>
                    </SspartStack>
                )}
                <SspartTextField
                    label="CA certificate (PEM, optional)"
                    value={ca}
                    multiline
                    minRows={4}
                    maxRows={10}
                    hint="Only certificates signed by this CA are trusted"
                    onChange={setCa}
                    mono />
                <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                    <SspartRadioGroup
                        label="Start from"
                        value={from}
                        onChange={setFrom}
                        options={[
                            { value: 'now', label: 'Now' },
                            { value: 'date', label: 'A date and time' },
                        ]}
                    />
                    {from === 'date' && (
                        <SspartTextField
                            type="datetime-local"
                            label="Events from"
                            value={when}
                            required
                            onChange={setWhen} />
                    )}
                    {sink && !sink.enabled && (
                        <SspartText
                            variant='caption2'
                            tone='secondary'
                        >
                            {turnOn
                                ? 'Pick a date to also send the events from while it was off.'
                                : 'This sink is off. Picking a date turns it on and sends the events from that date.'}
                        </SspartText>
                    )}
                </Box>
                {mutation.error && <SspartAlert tone="error">{mutation.error.message}</SspartAlert>}
            </SspartStack>
        </SspartDialog>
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
        <SspartDialog
            showClose={false}
            open
            onClose={onClose}
            title={<>Dead letters:{' '}{sink.name}</>}
            size="md"
            actions={<>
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
            </>}>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mb: 1
                }}>
                Events the receiver rejected five times. Retry puts them back in the queue;
                discard deletes them.
            </SspartText>
            {error && <SspartAlert tone="error">{error.message}</SspartAlert>}
            {!isLoading && data.length === 0 && (
                <SspartText variant='caption' as='p'>No dead letters.</SspartText>
            )}
            {data.length > 0 && (
                <SspartSimpleTable
                    label="Dead letters"
                    rows={data}
                    getRowId={(d) => d.audit_id}
                    columns={[
                        { field: 'audit_id', header: 'ID', mono: true },
                        { field: 'action', header: 'Action', mono: true },
                        { field: 'created_at', header: 'When', render: (d) => new Date(d.created_at).toLocaleString() },
                        { field: 'attempts', header: 'Attempts' },
                        {
                            field: 'last_error',
                            header: 'Last error',
                            mono: true,
                            render: (d) => <Box sx={{ wordBreak: 'break-word' }}>{d.last_error ?? ''}</Box>,
                        },
                    ]}
                />
            )}
            {hasNextPage && (
                <SspartStack
                    direction="row"
                    spacing={1}
                    sx={{ alignItems: 'center', justifyContent: 'center', mt: 1 }}
                >
                    <SspartText
                        variant='caption2'
                        sx={[
                            {
                                color: 'text.secondary',
                            },
                            ...(Array.isArray(mono) ? mono : [mono]),
                        ]}
                    >
                        {data.length.toLocaleString('en-US')}{' '}of{' '}{shownCount(sink.dead)}{' '}shown</SspartText>
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        size="small"
                        onClick={() => void fetchNextPage()}
                        disabled={isFetchingNextPage}>
                        Load more
                    </SspartButton>
                </SspartStack>
            )}
            {act.error && (
                <Box
                    sx={{
                        mt: 1
                    }}>
                    <SspartAlert tone="error">
                        {act.error.message}
                    </SspartAlert>
                </Box>
            )}
        </SspartDialog>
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
                    <SspartText variant='subtitle2' as='h2' id="log-streaming-title">
                        Log streaming
                    </SspartText>
                    <SspartText variant='body3' tone='secondary'>
                        Send every audit event to your SIEM as it happens: an HTTPS webhook or
                        syslog over TLS.
                    </SspartText>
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
                <SspartText variant='body3' tone='secondary'>
                    No sinks yet. Events are kept in the audit log either way.
                </SspartText>
            ) : (
                <SspartSimpleTable
                    label="Log sinks"
                    rows={sinks}
                    columns={[
                        { field: 'name', header: 'Name', minWidth: 160 },
                        {
                            field: 'target',
                            header: 'Target',
                            minWidth: 240,
                            mono: true,
                            render: (s) => <Box sx={{ overflowWrap: 'anywhere' }}>{target(s)}</Box>,
                        },
                        {
                            field: 'health',
                            header: 'Status',
                            render: (s) => (
                                <>
                                    <SspartBadge tone={HEALTH[s.health].tone}>{HEALTH[s.health].label}</SspartBadge>
                                    {s.health === 'failing' && s.last_error && (
                                        <SspartText
                                            variant='caption2'
                                            tone='secondary'
                                            sx={{
                                                display: 'block',
                                                mt: 0.25
                                            }}>
                                            {s.last_error}
                                        </SspartText>
                                    )}
                                </>
                            ),
                        },
                        { field: 'last_delivered_at', header: 'Last delivered', render: (s) => relativeTime(s.last_delivered_at) },
                        {
                            field: 'pending',
                            header: 'Waiting',
                            render: (s) => (
                                <>
                                    {shownCount(s.pending)}
                                    {s.dead > 0 && (
                                        <>
                                            {' · '}
                                            <SspartLinkButton onClick={() => setDeadFor(s.id)}>
                                                {`${shownCount(s.dead)} dead`}
                                            </SspartLinkButton>
                                        </>
                                    )}
                                </>
                            ),
                        },
                    ]}
                    rowActions={(s) => [
                        { label: 'Send a test event to', icon: 'send', disabled: test.isPending, onClick: () => sendTest(s) },
                        {
                            label: 'Edit',
                            icon: 'edit',
                            onClick: () => {
                                setTurningOn(false);
                                setEditing(s);
                            },
                        },
                        {
                            label: s.enabled ? 'Turn off' : 'Turn on',
                            icon: s.enabled ? 'x' : 'check',
                            disabled: update.isPending,
                            // Turning on offers a backfill for the off period (ADR 0045 decision 10).
                            onClick: () => {
                                if (s.enabled) return update.mutate({ id: s.id, data: { enabled: false } });
                                setTurningOn(true);
                                setEditing(s);
                            },
                        },
                        { label: 'Delete', icon: 'trash', destructive: true, onClick: () => setDeleting(s) },
                    ]}
                />
            )}
            {update.error && (
                <Box
                    sx={{
                        mt: 1
                    }}>
                    <SspartAlert tone="error">
                        {update.error.message}
                    </SspartAlert>
                </Box>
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
