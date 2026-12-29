// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import {
    useAssistantDigest,
    useAssistantMemory,
    useAssistantSettings,
    useSaveAssistantDigest,
    useSaveAssistantMemory,
} from '../../hooks/useChat.js';
import { useToast } from '../../hooks/useToast.js';
import { SettingsSection } from '../settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartSwitch, SspartTextField } from '@sspart/ui/inputs';

import { SspartStack } from '@sspart/ui/layout';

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
        <SspartStack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <SspartSwitch
                size='small'
                label="Morning digest"
                checked={!!data?.enabled}
                disabled={!data || save.isPending}
                onChange={apply} />
            <SspartTextField
                type="time"
                label="At"
                value={time}
                onChange={setTime}
                onBlur={() => data?.enabled && time !== data.time_of_day && apply(true)}
                aria-label='Digest time' />
        </SspartStack>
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
        <SspartStack spacing={1}>
            <SspartTextField
                label="What the assistant remembers about you"
                multiline
                minRows={3}
                maxRows={12}
                value={body}
                error={body.length > 4000 ? `${body.length}/4000. The assistant adds lines when you tell it something lasting ("my main project is Billing"); edit or clear them here.` : null}
                hint={`${body.length}/4000. The assistant adds lines when you tell it something lasting ("my main project is Billing"); edit or clear them here.`}
                onChange={setBody} />
            <SspartStack direction="row" spacing={1}>
                <SspartButton
                    disabled={!dirty || body.length > 4000 || save.isPending}
                    onClick={() => save.mutate(body, { onSuccess: () => toast.show({ message: 'Memory saved' }) })}>
                    Save
                </SspartButton>
                <SspartButton
                    tone='error'
                    variant='ghost'
                    disabled={!data?.body_md || save.isPending}
                    onClick={() => save.mutate('', { onSuccess: () => toast.show({ message: 'Memory cleared' }) })}>
                    Clear
                </SspartButton>
            </SspartStack>
        </SspartStack>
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
            <SspartStack spacing={2}>
                <Digest />
                <Memory />
            </SspartStack>
        </SettingsSection>
    );
}
