// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { guardedFetch } from '../guarded-fetch.js';
import { TRANSPORT_TIMEOUT_MS, type ExternalNotificationTransport } from './types.js';

// Transport adapter for Microsoft Teams via a Power Automate "When an HTTP
// request is received" workflow webhook. The recommended flow uses the
// `PostCardToConversation` (Teams flow bot → "Post card in a chat or channel")
// action, which deserializes its `messageBody` parameter as an Adaptive Card.
// We POST the whole Adaptive Card as the HTTP body so the flow can stringify
// it back into messageBody via `string(triggerBody())`.

const TEAMS_ENDPOINT_LABEL = 'Microsoft Teams (Power Automate)';

// Adaptive Cards v1.4 is the widest-supported version in Teams as of 2026.
// `wrap: true` is required — otherwise multi-line messages from callers like
// the clone runners get truncated to one line in the Teams chat.
function buildAdaptiveCard(message: string): object {
    return {
        type: 'AdaptiveCard',
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        version: '1.4',
        body: [{ type: 'TextBlock', text: message, wrap: true }],
    };
}

async function postTeamsMessage(url: string, message: string): Promise<void> {
    const res = await guardedFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildAdaptiveCard(message)),
        timeoutMs: TRANSPORT_TIMEOUT_MS,
        // A member's own URL: never a host inside the org's network, whose answer the status would reveal.
        allowPrivate: false,
    });
    await res.body?.cancel();
    // Status only: the body is whatever the member's URL answered, and would echo it back to them.
    if (!res.ok) throw new Error(`Teams webhook error ${res.status}`);
}

export const teamsTransport: ExternalNotificationTransport = {
    isConfigured: (c) => !!c.webhook_url,

    async send(message: string, c): Promise<void> {
        if (!c.webhook_url) return;
        await postTeamsMessage(c.webhook_url, message);
    },

    async test(c) {
        if (!c.webhook_url) {
            return { ok: false, error: 'No webhook URL configured' };
        }
        try {
            await postTeamsMessage(c.webhook_url, 'Atlas test notification — external channel is connected.');
            return { ok: true, endpoint_label: TEAMS_ENDPOINT_LABEL };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    },
};
