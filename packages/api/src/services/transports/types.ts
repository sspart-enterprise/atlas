// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { INotifyChannel } from '../user-preferences.js';

// Contract every external-notification transport implements. Gating
// (quiet hours, per-event toggles) and recipient choice live in the
// orchestrator — transports stay pure: configured?, send, test. The channel
// arrives with its secrets already decrypted, so the configured check and the
// send see the same snapshot.
export interface ExternalNotificationTransport {
    /** True iff the channel carries enough config for `send()` to attempt delivery. */
    isConfigured(channel: INotifyChannel): boolean;
    /** Deliver the message on this channel. Throws on transport-level failure. */
    send(message: string, channel: INotifyChannel): Promise<void>;
    /**
     * Explicit connectivity check (the Send Test button). Bypasses quiet hours
     * and toggles: silence would be indistinguishable from misconfiguration.
     * The caller records the result on the user's row.
     */
    test(channel: INotifyChannel): Promise<{ ok: boolean; error?: string; endpoint_label?: string | null }>;
}

// A send that hangs would stall every reminder and held send queued behind it
// on the minute tick, and outlive the stuck-send reclaim (a double send).
export const TRANSPORT_TIMEOUT_MS = 15_000;

// First line the quiet-hours flush puts on a held message (then HH:MM). Email
// strips it from the subject so held mails don't all share one subject.
export const HELD_PREFIX = 'Held during quiet hours · ';
