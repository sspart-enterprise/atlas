import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ISmtpConfig } from '../email-settings.js';
import type { INotifyChannel } from '../user-preferences.js';
import { TRANSPORT_TIMEOUT_MS } from './types.js';

const mocks = vi.hoisted(() => ({
    sendMail: vi.fn(async (_mail: unknown) => ({})),
    createTransport: vi.fn(),
}));
vi.mock('nodemailer', () => ({ createTransport: mocks.createTransport }));

import { emailTransport, sendMail, subjectOf } from './email.js';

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

    it('b) sends plain text from "Atlas" to the user address, with the footer and no html', async () => {
        await emailTransport.send('Delivery finished ATL-2. PR: https://github.com/acme/core/pull/7', channel);
        expect(mocks.sendMail).toHaveBeenCalledWith({
            from: { name: 'Atlas', address: 'atlas@acme.test' },
            to: 'pat@acme.test',
            subject: 'Atlas: Delivery finished ATL-2. PR: https://github.com/acme/core/pull/7',
            text: 'Delivery finished ATL-2. PR: https://github.com/acme/core/pull/7\n\n--\nSent by Atlas. Change what you receive under Preferences → Notifications.',
        });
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

    it('e) a rejected sendMail rejects send(), and resolves test() with ok: false and the error text', async () => {
        mocks.sendMail.mockRejectedValue(new Error('Connection timeout'));
        await expect(emailTransport.send('m', channel)).rejects.toThrow('Connection timeout');
        await expect(emailTransport.test(channel)).resolves.toEqual({ ok: false, error: 'Connection timeout' });
    });

    it('test() sends the test text and labels the endpoint with the address', async () => {
        await expect(emailTransport.test(channel)).resolves.toEqual({ ok: true, endpoint_label: 'Email (pat@acme.test)' });
        expect(mocks.sendMail).toHaveBeenCalledWith(
            expect.objectContaining({ to: 'pat@acme.test', subject: 'Atlas: test notification', text: 'Atlas test notification — external channel is connected.' }),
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
});
