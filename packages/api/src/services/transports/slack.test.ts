// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { slackTransport } from './slack.js';
import type { INotifyChannel } from '../user-preferences.js';
import { guardedFetch } from '../guarded-fetch.js';
import type * as GuardedFetch from '../guarded-fetch.js';

// The real guard (its own tests cover it) unless a case answers for the receiver.
vi.mock('../guarded-fetch.js', async (orig) => {
    const real = await orig<typeof GuardedFetch>();
    return { guardedFetch: vi.fn(real.guardedFetch) };
});
const post = vi.mocked(guardedFetch);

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
    post.mockReset();
});

describe('slackTransport', () => {
    it('posts { text } as JSON to the webhook', async () => {
        const fetchSpy = post.mockResolvedValue(new Response('ok', { status: 200 }));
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
        const fetchSpy = post.mockResolvedValue(new Response('ok', { status: 200 }));
        await slackTransport.send('<!channel> & x', channel());
        expect(fetchSpy.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ text: '&lt;!channel&gt; &amp; x' }));
    });

    it("throws with the status only: the receiver's body is never echoed back", async () => {
        post.mockResolvedValue(new Response('root:x:0:0 internal page', { status: 404 }));
        await expect(slackTransport.send('hi', channel())).rejects.toThrow(/^Slack webhook error 404$/);
    });

    it('refuses a webhook on an internal address or over plain http, before sending anything', async () => {
        expect(await slackTransport.test(channel('https://169.254.169.254/latest/meta-data/'))).toEqual({ ok: false, error: expect.stringMatching(/link-local/) });
        expect(await slackTransport.test(channel('http://hooks.slack.com/services/T/B/x'))).toEqual({ ok: false, error: expect.stringMatching(/not an https/) });
        // A member's webhook never reaches the org's private network (the status would be an oracle).
        expect(await slackTransport.test(channel('https://10.0.0.5/hook'))).toEqual({ ok: false, error: expect.stringMatching(/private/) });
    });

    it('is configured only with a webhook URL', () => {
        expect(slackTransport.isConfigured(channel())).toBe(true);
        expect(slackTransport.isConfigured(channel(null))).toBe(false);
    });

    it('test() reports the endpoint label, or the missing URL', async () => {
        post.mockResolvedValue(new Response('ok', { status: 200 }));
        expect(await slackTransport.test(channel())).toEqual({ ok: true, endpoint_label: 'Slack (incoming webhook)' });
        expect(await slackTransport.test(channel(null))).toEqual({ ok: false, error: 'No webhook URL configured' });
    });

    it('send() without a webhook posts nothing; test() reports a refusal or a non-Error failure', async () => {
        const fetchSpy = post.mockResolvedValueOnce(new Response('invalid_token', { status: 403 }));
        await slackTransport.send('hi', channel(null));
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(await slackTransport.test(channel())).toEqual({ ok: false, error: 'Slack webhook error 403' });
        fetchSpy.mockRejectedValueOnce('offline');
        expect(await slackTransport.test(channel())).toEqual({ ok: false, error: 'offline' });
    });
});
