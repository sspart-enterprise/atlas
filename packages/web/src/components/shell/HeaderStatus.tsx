// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense, useState } from 'react';
import { SspartButton } from '@sspart/ui/button';
import { SspartBadge } from '@sspart/ui/data';
import { SspartTooltip } from '@sspart/ui/tooltip';
import { SspartIcon } from '@sspart/ui/icon';
import { useAiEnabled } from '../../hooks/useAiEnabled.js';
import { isExternalChannelConnected, usePreferences } from '../../hooks/usePreferences.js';
import { useSettings } from '../../hooks/useSettings.js';
import { useSSEStatus } from '../../hooks/useSSE.js';
import { COLOR } from '../../theme/colors.js';
import { lazyNamed } from '../../utils/lazyNamed.js';
import { HeaderMascot } from '../HeaderMascot.js';
import { SimulatedBadge } from '../SimulatedBadge.js';

// Opens on the bell: kept out of the startup bundle.
const NotificationStatusPopover = lazyNamed(
    () => import('../NotificationStatusPopover.js'),
    'NotificationStatusPopover'
);

const LIVE = {
    open: { label: 'Live', tone: 'success', tip: 'Live updates connected' },
    reconnecting: {
        label: 'Reconnecting',
        tone: 'warning',
        tip: 'Connection dropped — retrying. Data on this page may be stale.',
    },
    connecting: { label: 'Connecting', tone: 'neutral', tip: 'Establishing live updates…' },
} as const;

/** The desktop top bar's right side: what is running, whether the page is live, notifications, shortcuts. */
export function HeaderStatus({ onShortcutsOpen }: { onShortcutsOpen: () => void }) {
    const { data: prefs } = usePreferences();
    const { aiEnabled } = useAiEnabled();
    const { data: settings } = useSettings();
    const sse = useSSEStatus();
    const live = LIVE[sse === 'open' || sse === 'reconnecting' ? sse : 'connecting'];
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    // null until first opened (its chunk loads then); kept mounted afterwards so it can animate closed.
    const [open, setOpen] = useState<boolean | null>(null);

    return (
        <>
            <HeaderMascot size={36} />
            {/* Undefined while settings load, so the chip never flashes on an install with AI on. */}
            {aiEnabled === false && <SimulatedBadge size="sm" trial={settings?.trial === true} />}
            <SspartTooltip title={live.tip}>
                <SspartBadge role="img" tone={live.tone} icon="dot" aria-label={`Live updates: ${live.label.toLowerCase()}`}>
                    {live.label}
                </SspartBadge>
            </SspartTooltip>
            <SspartButton
                size="small"
                tone="neutral"
                variant="outline"
                aria-haspopup="dialog"
                aria-expanded={open === true}
                icon={
                    <SspartIcon
                        name="dot"
                        size={14}
                        style={{ color: isExternalChannelConnected(prefs) ? COLOR.success.mark : COLOR.error.mark }}
                    />
                }
                onClick={(e) => {
                    setAnchor(e.currentTarget);
                    setOpen(true);
                }}
            >
                Notifications
            </SspartButton>
            {open !== null && (
                <Suspense fallback={null}>
                    <NotificationStatusPopover anchorEl={anchor} open={open} onClose={() => setOpen(false)} />
                </Suspense>
            )}
            <SspartTooltip title="Ctrl + K" describe>
                <SspartButton size="small" tone="neutral" variant="outline" aria-haspopup="dialog" onClick={onShortcutsOpen}>
                    Shortcuts
                </SspartButton>
            </SspartTooltip>
        </>
    );
}
