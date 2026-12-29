// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { guardedFetch } from '../guarded-fetch.js';
import { TRANSPORT_TIMEOUT_MS, type ExternalNotificationTransport } from './types.js';

const SLACK_ENDPOINT_LABEL = 'Slack (incoming webhook)';

// Slack mrkdwn treats & < > as control characters (<!channel>, <url|label>).
function escapeMrkdwn(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function postSlackMessage(url: string, message: string): Promise<void> {
    const res = await guardedFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: message }),
        timeoutMs: TRANSPORT_TIMEOUT_MS,
        // A member's own URL: never a host inside the org's network, whose answer the status would reveal.
        allowPrivate: false,
    });
    await res.body?.cancel();
    // Status only: the body is whatever the member's URL answered, and would echo it back to them.
    if (!res.ok) throw new Error(`Slack webhook error ${res.status}`);
}

export const slackTransport: ExternalNotificationTransport = {
    isConfigured: (c) => !!c.webhook_url,

    async send(message: string, c): Promise<void> {
        if (!c.webhook_url) return;
        await postSlackMessage(c.webhook_url, escapeMrkdwn(message));
    },

    async test(c) {
        if (!c.webhook_url) {
            return { ok: false, error: 'No webhook URL configured' };
        }
        try {
            await postSlackMessage(c.webhook_url, 'Atlas test notification — external channel is connected.');
            return { ok: true, endpoint_label: SLACK_ENDPOINT_LABEL };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    },
};
