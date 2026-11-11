import { describe, expect, it, beforeEach, vi } from 'vitest';
import { teamsTransport } from './teams.js';
import type { INotifyChannel } from '../user-preferences.js';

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
    vi.restoreAllMocks();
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
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        await teamsTransport.send('hi', channel(null));
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('POSTs an Adaptive Card JSON body to the webhook', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('OK', { status: 202 }));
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
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('OK', { status: 202 }));
        await teamsTransport.send('line one\nline two', channel());
        const body = JSON.parse((fetchSpy.mock.calls[0]![1] as RequestInit).body as string) as {
            body: Array<{ text: string; wrap: boolean }>;
        };
        expect(body.body[0]).toEqual({ type: 'TextBlock', text: 'line one\nline two', wrap: true });
    });

    it('throws when the webhook returns non-2xx', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('bad request', { status: 400 }));
        await expect(teamsTransport.send('x', channel())).rejects.toThrow(/400/);
    });
});

describe('teamsTransport.test', () => {
    it('fails with an explanation when no webhook is configured', async () => {
        const r = await teamsTransport.test(channel(null));
        expect(r.ok).toBe(false);
        expect(r.error).toContain('No webhook URL');
    });

    it("returns ok and the 'Microsoft Teams (Power Automate)' label on success", async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('OK', { status: 202 }));
        expect(await teamsTransport.test(channel())).toEqual({ ok: true, endpoint_label: 'Microsoft Teams (Power Automate)' });
    });

    it('returns the error when the webhook responds non-2xx', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('schema mismatch', { status: 400 }));
        const r = await teamsTransport.test(channel());
        expect(r.ok).toBe(false);
        expect(r.error).toContain('400');
    });

    it('uses String(err) when fetch throws a non-Error', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => {
            throw 'non-error-fetch-teams';
        });
        expect(await teamsTransport.test(channel())).toEqual({ ok: false, error: 'non-error-fetch-teams' });
    });
});
