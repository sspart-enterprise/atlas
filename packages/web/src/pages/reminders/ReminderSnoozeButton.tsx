// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useSnoozeReminder } from '../../hooks/useReminders.js';
import { usePreferences } from '../../hooks/usePreferences.js';
import { useToast } from '../../hooks/useToast.js';
import { snoozeOptions } from './snooze.js';
import { SspartIconButton } from '@sspart/ui/button';
import { SspartMenu } from '@sspart/ui/overlays';

export function snoozedToast(nextFireAt: string, timeZone: string | null | undefined): string {
    const opts: Intl.DateTimeFormatOptions = { weekday: 'short', hour: 'numeric', minute: '2-digit' };
    try {
        return `Snoozed until ${new Date(nextFireAt).toLocaleString(undefined, { ...opts, ...(timeZone ? { timeZone } : {}) })}`;
    } catch {
        return `Snoozed until ${new Date(nextFireAt).toLocaleString(undefined, opts)}`;
    }
}

/**
 * The action on a reminder's in-app feed card: snooze it from where it fired.
 * The card itself stays non-clickable (a button inside a button is not
 * allowed), so the menu also carries the way to the Reminders page.
 */
export function ReminderSnoozeButton({
    reminderId,
    onSnoozed,
    onOpenReminders,
}: {
    reminderId: number;
    onSnoozed: () => void;
    onOpenReminders: () => void;
}) {
    const snooze = useSnoozeReminder();
    const toast = useToast();
    const tz = usePreferences().data?.timezone ?? null;

    function pick(minutes: number) {
        snooze.mutate(
            { id: reminderId, minutes },
            {
                onSuccess: (r) => {
                    toast.show({ message: snoozedToast(r.next_fire_at, tz) });
                    onSnoozed();
                },
                onError: (e: Error) => toast.show({ message: 'Could not snooze reminder', detail: e.message }),
            },
        );
    }

    return (
        <SspartMenu
            align="left"
            items={[
                ...snoozeOptions(tz).map((o) => ({ label: o.label, onClick: () => pick(o.minutes) })),
                { label: 'Open Reminders', onClick: onOpenReminders, divider: true },
            ]}
            trigger={(open, expanded) => (
                <SspartIconButton
                    icon="clock"
                    label="Snooze reminder"
                    size="small"
                    aria-haspopup="menu"
                    aria-expanded={expanded}
                    onClick={open}
                    disabled={snooze.isPending}
                />
            )}
        />
    );
}
