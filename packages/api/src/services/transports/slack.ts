import { TRANSPORT_TIMEOUT_MS, type ExternalNotificationTransport } from './types.js';

const SLACK_ENDPOINT_LABEL = 'Slack (incoming webhook)';

async function postSlackMessage(url: string, message: string): Promise<void> {
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: message }),
        signal: AbortSignal.timeout(TRANSPORT_TIMEOUT_MS),
    });
    if (!res.ok) {
        const body = await res.text();
        throw new Error(`Slack webhook error ${res.status}: ${body}`);
    }
}

export const slackTransport: ExternalNotificationTransport = {
    isConfigured: (c) => !!c.webhook_url,

    async send(message: string, c): Promise<void> {
        if (!c.webhook_url) return;
        await postSlackMessage(c.webhook_url, message);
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
