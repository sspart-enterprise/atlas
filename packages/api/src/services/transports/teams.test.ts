// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { teamsTransport } from './teams.js';
import type { INotifyChannel } from '../user-preferences.js';
import { guardedFetch } from '../guarded-fetch.js';
import type * as GuardedFetch from '../guarded-fetch.js';

// The real guard (its own tests cover it) unless a case answers for the receiver.
vi.mock('../guarded-fetch.js', async (orig) => {
    const real = await orig<typeof GuardedFetch>();
    return { guardedFetch: vi.fn(real.guardedFetch) };
});
const post = vi.mocked(guardedFetch);

const WEBHOOK = 'https://example.invalid/teams/webhook?sig=stub';

const channel = (webhook_url: string | null = WEBHOOK): INotifyChannel => ({
    provider: 'teams',
    token: null,
    chat_id: null,
    webhook_url,
    email: null,
    smtp: null,
});

beforeEach(() => {
    post.mockReset();
});

describe('teamsTransport.isConfigured', () => {
    it('false when the webhook URL is missing', () => {
        expect(teamsTransport.isConfigured(channel(null))).toBe(false);
    });

    it('true when the webhook URL is set', () => {
        expect(teamsTransport.isConfigured(channel())).toBe(true);
    });
});

describe('teamsTransport.send', () => {
    it('silently no-ops when unconfigured', async () => {
        const fetchSpy = post;
        await teamsTransport.send('hi', channel(null));
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('POSTs an Adaptive Card JSON body to the webhook', async () => {
        const fetchSpy = post.mockResolvedValue(new Response('OK', { status: 202 }));
        await teamsTransport.send('hello', channel());
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const [url, init] = fetchSpy.mock.calls[0]!;
        expect(String(url)).toBe(WEBHOOK);
        const init2 = init as RequestInit;
        expect(init2.method).toBe('POST');
        expect((init2.headers as Record<string, string>)['Content-Type']).toBe('application/json');
        // Power Automate's `PostCardToConversation` deserializes the body as an
        // Adaptive Card; type + version + a wrapped TextBlock keep it from
        // failing with AdaptiveSerializationException.
        const body = JSON.parse(init2.body as string) as {
            type: string;
            version: string;
            body: Array<{ type: string; text: string; wrap: boolean }>;
        };
        expect(body.type).toBe('AdaptiveCard');
        expect(body.version).toBe('1.4');
        expect(body.body).toEqual([{ type: 'TextBlock', text: 'hello', wrap: true }]);
    });

    it('preserves multi-line messages (wrap: true)', async () => {
        const fetchSpy = post.mockResolvedValue(new Response('OK', { status: 202 }));
        await teamsTransport.send('line one\nline two', channel());
        const body = JSON.parse((fetchSpy.mock.calls[0]![1] as RequestInit).body as string) as {
            body: Array<{ text: string; wrap: boolean }>;
        };
        expect(body.body[0]).toEqual({ type: 'TextBlock', text: 'line one\nline two', wrap: true });
    });

    it('throws with the status only when the webhook returns non-2xx', async () => {
        post.mockResolvedValue(new Response('internal secret page', { status: 400 }));
        await expect(teamsTransport.send('x', channel())).rejects.toThrow(/^Teams webhook error 400$/);
    });

    it('refuses a webhook on a link-local address or with credentials in its URL', async () => {
        await expect(teamsTransport.send('x', channel('https://[fe80::1]/hook'))).rejects.toThrow(/link-local/);
        await expect(teamsTransport.send('x', channel('https://192.168.1.20/hook'))).rejects.toThrow(/private/);
        await expect(teamsTransport.send('x', channel('https://user:pw@example.invalid/hook'))).rejects.toThrow(/not an https/);
    });
});

describe('teamsTransport.test', () => {
    it('fails with an explanation when no webhook is configured', async () => {
        const r = await teamsTransport.test(channel(null));
        expect(r.ok).toBe(false);
        expect(r.error).toContain('No webhook URL');
    });

    it("returns ok and the 'Microsoft Teams (Power Automate)' label on success", async () => {
        post.mockResolvedValue(new Response('OK', { status: 202 }));
        expect(await teamsTransport.test(channel())).toEqual({ ok: true, endpoint_label: 'Microsoft Teams (Power Automate)' });
    });

    it('returns the error when the webhook responds non-2xx', async () => {
        post.mockResolvedValue(new Response('schema mismatch', { status: 400 }));
        const r = await teamsTransport.test(channel());
        expect(r.ok).toBe(false);
        expect(r.error).toContain('400');
    });

    it('uses String(err) when fetch throws a non-Error', async () => {
        post.mockImplementationOnce(() => {
            throw 'non-error-fetch-teams';
        });
        expect(await teamsTransport.test(channel())).toEqual({ ok: false, error: 'non-error-fetch-teams' });
    });
});
