// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ISmtpConfig } from '../email-settings.js';
import type { INotifyChannel } from '../user-preferences.js';
import { HELD_PREFIX, TRANSPORT_TIMEOUT_MS } from './types.js';

const mocks = vi.hoisted(() => ({
    sendMail: vi.fn(async (_mail: unknown) => ({})),
    createTransport: vi.fn(),
}));
vi.mock('nodemailer', () => ({ createTransport: mocks.createTransport }));

import { emailTransport, sendMail, sendTestMail, subjectOf } from './email.js';

const smtp: ISmtpConfig = {
    host: 'smtp.acme.test',
    port: 587,
    security: 'starttls',
    username: 'bot',
    password: 's3cret',
    from: 'atlas@acme.test',
};
const channel: INotifyChannel = {
    provider: 'email',
    token: null,
    chat_id: null,
    webhook_url: null,
    email: 'pat@acme.test',
    smtp,
};
const options = () => mocks.createTransport.mock.calls.at(-1)?.[0] as Record<string, unknown>;

beforeEach(() => {
    mocks.sendMail.mockReset().mockResolvedValue({});
    mocks.createTransport.mockReset().mockReturnValue({ sendMail: mocks.sendMail });
});

describe('emailTransport', () => {
    it('a) maps starttls / tls / none to requireTLS / secure / ignoreTLS', async () => {
        await sendMail(smtp, 'pat@acme.test', 's', 't');
        expect(options()).toMatchObject({ host: 'smtp.acme.test', port: 587, secure: false, requireTLS: true, ignoreTLS: false, auth: { user: 'bot', pass: 's3cret' } });
        await sendMail({ ...smtp, security: 'tls', port: 465 }, 'pat@acme.test', 's', 't');
        expect(options()).toMatchObject({ port: 465, secure: true, requireTLS: false, ignoreTLS: false });
        await sendMail({ ...smtp, security: 'none', port: 25, username: null, password: null }, 'pat@acme.test', 's', 't');
        expect(options()).toMatchObject({ port: 25, secure: false, requireTLS: false, ignoreTLS: true, auth: undefined });
    });

    it('b) sends from "Atlas" to the user address, with the footer and the SSPART logo in the HTML copy', async () => {
        await emailTransport.send('Delivery finished ATL-2. PR: https://github.com/acme/core/pull/7', channel);
        expect(mocks.sendMail).toHaveBeenCalledWith({
            from: { name: 'Atlas', address: 'atlas@acme.test' },
            to: 'pat@acme.test',
            subject: 'Atlas: Delivery finished ATL-2. PR: https://github.com/acme/core/pull/7',
            text: 'Delivery finished ATL-2. PR: https://github.com/acme/core/pull/7\n\n--\nSent by Atlas. Change what you receive under Preferences → Notifications.\n\nAtlas, by SSPART: https://sspart-enterprise.com',
            html: expect.stringContaining('alt="SSPART"') as unknown,
            attachments: [expect.objectContaining({ cid: 'sspart-logo', encoding: 'base64' })],
        });
    });

    it('b2) the HTML copy escapes the message: a Task title cannot add markup', async () => {
        await sendMail(smtp, 'pat@acme.test', 's', '<img src=x onerror="a()"> & more');
        const { html } = mocks.sendMail.mock.calls[0]![0] as { html: string };
        expect(html).toContain('&lt;img src=x onerror=&quot;a()&quot;&gt; &amp; more');
        expect(html.match(/<img/g)).toHaveLength(1);
    });

    it('b3) the HTML copy links URLs, and nothing in a URL can leave the link', async () => {
        await sendMail(smtp, 'pat@acme.test', 's', 'Open https://atlas.test/tasks/A-1?a=1&b=2. Not <https://x.test/"onclick=1>');
        const { html } = mocks.sendMail.mock.calls[0]![0] as { html: string };
        expect(html).toContain('Open <a href="https://atlas.test/tasks/A-1?a=1&amp;b=2">https://atlas.test/tasks/A-1?a=1&amp;b=2</a>. Not');
        expect(html).toContain('<a href="https://x.test/">https://x.test/</a>&quot;onclick=1&gt;');
    });

    it('c) the subject is the first line only, whitespace collapsed, at most 127 characters', () => {
        expect(subjectOf('Needs you\r\nBcc: x@evil.test\nmore')).toBe('Atlas: Needs you');
        expect(subjectOf('Needs you\rBcc: x@evil.test')).toBe('Atlas: Needs you');
        expect(subjectOf('  a \t  b  ')).toBe('Atlas: a b');
        expect(subjectOf('a'.repeat(300))).toHaveLength(127);
    });

    it('d) every timeout is TRANSPORT_TIMEOUT_MS and starttls sets requireTLS (no plain fallback)', async () => {
        await sendMail(smtp, 'pat@acme.test', 's', 't');
        expect(options()).toMatchObject({
            requireTLS: true,
            connectionTimeout: TRANSPORT_TIMEOUT_MS,
            greetingTimeout: TRANSPORT_TIMEOUT_MS,
            socketTimeout: TRANSPORT_TIMEOUT_MS,
        });
    });

    it('e) a rejected sendMail rejects send() and fails test() with a generic sentence, never the server host/port', async () => {
        mocks.sendMail.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:587'));
        const generic = 'Email could not be sent. Ask an admin to check Admin → Email.';
        await expect(emailTransport.send('m', channel)).rejects.toThrow(new Error(generic));
        await expect(emailTransport.test(channel)).resolves.toEqual({ ok: false, error: generic });
    });

    it('the admin test send keeps the detailed error', async () => {
        mocks.sendMail.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:587'));
        await expect(sendTestMail(smtp, 'admin@acme.test')).resolves.toEqual({ ok: false, error: 'connect ECONNREFUSED 10.0.0.5:587' });
    });

    it('a message held through quiet hours takes its subject from the real first line; the body keeps the held line', async () => {
        await emailTransport.send(`${HELD_PREFIX}08:00\nBudget Acme at 90%\nmore`, channel);
        expect(mocks.sendMail).toHaveBeenCalledWith(
            expect.objectContaining({
                subject: 'Atlas: Budget Acme at 90%',
                text: expect.stringMatching(/^Held during quiet hours · 08:00\nBudget Acme at 90%\nmore\n\n--/) as unknown,
            }),
        );
    });

    it('test() sends the test text and labels the endpoint with the address', async () => {
        await expect(emailTransport.test(channel)).resolves.toEqual({ ok: true, endpoint_label: 'Email (pat@acme.test)' });
        expect(mocks.sendMail).toHaveBeenCalledWith(
            expect.objectContaining({ to: 'pat@acme.test', subject: 'Atlas: test notification', text: 'Atlas test notification — external channel is connected.\n\nAtlas, by SSPART: https://sspart-enterprise.com' }),
        );
    });

    it('f) isConfigured needs both an address and a mail server', () => {
        expect(emailTransport.isConfigured(channel)).toBe(true);
        expect(emailTransport.isConfigured({ ...channel, smtp: null })).toBe(false);
        expect(emailTransport.isConfigured({ ...channel, email: null })).toBe(false);
    });

    it('g) test() without a mail server returns the "Ask an admin" sentence and sends nothing', async () => {
        await expect(emailTransport.test({ ...channel, smtp: null })).resolves.toEqual({
            ok: false,
            error: 'Email is not set up yet. Ask an admin to add the mail server under Admin → Email.',
        });
        expect(mocks.createTransport).not.toHaveBeenCalled();
    });

    it('h) a server without a username sends no auth; tls sets secure; a blank message still has a subject', async () => {
        await sendMail({ ...smtp, security: 'tls', username: null, password: null }, 'pat@acme.test', 's', 't');
        expect(options()).toMatchObject({ secure: true, requireTLS: false, ignoreTLS: false, auth: undefined });
        await sendMail({ ...smtp, password: null }, 'pat@acme.test', 's', 't');
        expect(options()).toMatchObject({ auth: { user: 'bot', pass: '' } });
        expect(subjectOf('')).toBe('Atlas: ');
    });

    it('i) send() without an address or mail server sends nothing; test() without an address says so', async () => {
        await emailTransport.send('m', { ...channel, email: null });
        await emailTransport.send('m', { ...channel, smtp: null });
        expect(mocks.createTransport).not.toHaveBeenCalled();
        await expect(emailTransport.test({ ...channel, email: null })).resolves.toEqual({ ok: false, error: 'Your account has no email address' });
    });

    it('j) a non-Error failure is still reported', async () => {
        mocks.sendMail.mockRejectedValue('421 busy');
        await expect(sendTestMail(smtp, 'admin@acme.test')).resolves.toEqual({ ok: false, error: '421 busy' });
        await expect(emailTransport.send('m', channel)).rejects.toThrow('Email could not be sent');
    });
});
