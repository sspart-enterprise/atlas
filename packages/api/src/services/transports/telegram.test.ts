// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { telegramTransport } from './telegram.js';
import type { INotifyChannel } from '../user-preferences.js';

// Transports are pure functions of the channel they are handed (decrypted by
// the orchestrator); recording a test result is the caller's job.
const channel = (over: Partial<INotifyChannel> = {}): INotifyChannel => ({
    provider: 'telegram',
    token: '123:abc',
    chat_id: '-100',
    webhook_url: null,
    email: null,
    smtp: null,
    ...over,
});

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('telegramTransport.isConfigured', () => {
    it('false when token or chat id is missing', () => {
        expect(telegramTransport.isConfigured(channel({ token: null }))).toBe(false);
        expect(telegramTransport.isConfigured(channel({ chat_id: null }))).toBe(false);
    });

    it('true when both are set', () => {
        expect(telegramTransport.isConfigured(channel())).toBe(true);
    });
});

describe('telegramTransport.send', () => {
    it('silently no-ops when unconfigured', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        await telegramTransport.send('hi', channel({ token: null }));
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('POSTs to api.telegram.org/sendMessage with the channel it was given', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
        await telegramTransport.send('hello', channel());
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const [url, init] = fetchSpy.mock.calls[0]!;
        expect(String(url)).toContain('api.telegram.org/bot123:abc/sendMessage');
        const body = JSON.parse((init as RequestInit).body as string) as { chat_id: string; text: string };
        expect(body).toEqual({ chat_id: '-100', text: 'hello' });
    });

    // Regression: with parse_mode Markdown, Telegram 400'd every message that
    // carried an unbalanced `_` / `*` / `[` ("can't parse entities").
    it('sends plain text (no parse_mode) so markdown-ish characters reach Telegram verbatim', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
        const msg = 'Build sub-task needs you on APL-8: checklist_failed: see src/my_file.ts [line *3';
        await telegramTransport.send(msg, channel());
        const init = fetchSpy.mock.calls[0]![1] as RequestInit;
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        expect(body['parse_mode']).toBeUndefined();
        expect(body['text']).toBe(msg);
        expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it("caps the text at Telegram's 4096-character limit", async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
        await telegramTransport.send('x'.repeat(5000), channel());
        const body = JSON.parse((fetchSpy.mock.calls[0]![1] as RequestInit).body as string) as { text: string };
        expect(body.text).toHaveLength(4096);
        expect(body.text.endsWith('…')).toBe(true);
    });

    it('throws on non-2xx response (transport-level failure)', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('bad', { status: 401 }));
        await expect(telegramTransport.send('x', channel())).rejects.toThrow(/401/);
    });
});

describe('telegramTransport.test', () => {
    it('fails with an explanation when unconfigured', async () => {
        const r = await telegramTransport.test(channel({ token: null }));
        expect(r.ok).toBe(false);
        expect(r.error).toContain('No Telegram token');
    });

    it('returns ok and the @bot label on success', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
            if (String(url).includes('/getMe')) {
                return new Response(JSON.stringify({ ok: true, result: { username: 'AtlasBot' } }), { status: 200 });
            }
            return new Response('{}', { status: 200 });
        });
        expect(await telegramTransport.test(channel())).toEqual({ ok: true, endpoint_label: '@AtlasBot' });
    });

    it('returns a null label when /getMe fails (silent)', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
            if (String(url).includes('/getMe')) return new Response('nope', { status: 500 });
            return new Response('{}', { status: 200 });
        });
        expect(await telegramTransport.test(channel())).toEqual({ ok: true, endpoint_label: null });
    });

    it('returns a null label when /getMe throws (network error)', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
            if (String(url).includes('/getMe')) throw new Error('ENOTFOUND api.telegram.org');
            return new Response('{}', { status: 200 });
        });
        expect(await telegramTransport.test(channel())).toEqual({ ok: true, endpoint_label: null });
    });

    it('returns ok=false when the send itself fails', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('bad', { status: 401 }));
        const r = await telegramTransport.test(channel());
        expect(r.ok).toBe(false);
        expect(r.error).toContain('401');
    });

    it('uses String(err) when fetch throws a non-Error', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => {
            throw 'non-error-fetch-telegram';
        });
        const r = await telegramTransport.test(channel());
        expect(r).toEqual({ ok: false, error: 'non-error-fetch-telegram' });
    });
});
