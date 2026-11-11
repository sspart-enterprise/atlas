import { describe, expect, it, beforeEach, vi } from 'vitest';
import { slackTransport } from './slack.js';
import type { INotifyChannel } from '../user-preferences.js';

const WEBHOOK = 'https://hooks.slack.com/services/T/B/x';

const channel = (webhook_url: string | null = WEBHOOK): INotifyChannel => ({
    provider: 'slack',
    token: null,
    chat_id: null,
    webhook_url,
    email: null,
    smtp: null,
});

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('slackTransport', () => {
    it('posts { text } as JSON to the webhook', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
        await slackTransport.send('hello', channel());
        expect(fetchSpy).toHaveBeenCalledWith(
            WEBHOOK,
            expect.objectContaining({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: 'hello' }),
            }),
        );
    });

    it('escapes & < > so a Task title cannot mention the channel or spoof a link', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
        await slackTransport.send('<!channel> & x', channel());
        expect(fetchSpy.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ text: '&lt;!channel&gt; &amp; x' }));
    });

    it('throws with the status and body on a refusal', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('no_service', { status: 404 }));
        await expect(slackTransport.send('hi', channel())).rejects.toThrow('Slack webhook error 404: no_service');
    });

    it('is configured only with a webhook URL', () => {
        expect(slackTransport.isConfigured(channel())).toBe(true);
        expect(slackTransport.isConfigured(channel(null))).toBe(false);
    });

    it('test() reports the endpoint label, or the missing URL', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
        expect(await slackTransport.test(channel())).toEqual({ ok: true, endpoint_label: 'Slack (incoming webhook)' });
        expect(await slackTransport.test(channel(null))).toEqual({ ok: false, error: 'No webhook URL configured' });
    });

    it('send() without a webhook posts nothing; test() reports a refusal or a non-Error failure', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('invalid_token', { status: 403 }));
        await slackTransport.send('hi', channel(null));
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(await slackTransport.test(channel())).toEqual({ ok: false, error: 'Slack webhook error 403: invalid_token' });
        fetchSpy.mockRejectedValueOnce('offline');
        expect(await slackTransport.test(channel())).toEqual({ ok: false, error: 'offline' });
    });
});
