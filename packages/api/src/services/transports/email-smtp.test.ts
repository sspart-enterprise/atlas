// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ISmtpConfig } from '../email-settings.js';

// Real nodemailer against an in-process fake SMTP server (preflight F-E4):
// the mocked tests in email.test.ts only check the options we pass, these
// check what nodemailer actually does with them on the wire.
vi.mock('./types.js', async (orig) => ({ ...(await orig<typeof Types>()), TRANSPORT_TIMEOUT_MS: 300 }));

import type * as Types from './types.js';
import { emailTransport, sendMail } from './email.js';

interface IFake {
    port: number;
    commands: string[];
    data: string[];
    close: () => Promise<void>;
}

/** Answers like a plain ESMTP server that never offers STARTTLS; `silent` never even greets. */
async function fakeSmtp(silent = false): Promise<IFake> {
    const commands: string[] = [];
    const data: string[] = [];
    const sockets = new Set<net.Socket>();
    const server = net.createServer((sock) => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
        if (silent) return;
        let buf = '';
        let inData = false;
        sock.write('220 fake ESMTP\r\n');
        sock.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            if (inData) {
                const end = buf.indexOf('\r\n.\r\n');
                if (end < 0) return;
                data.push(buf.slice(0, end));
                buf = buf.slice(end + 5);
                inData = false;
                sock.write('250 queued\r\n');
            }
            let nl: number;
            while (!inData && (nl = buf.indexOf('\r\n')) >= 0) {
                const line = buf.slice(0, nl);
                buf = buf.slice(nl + 2);
                commands.push(line);
                const verb = line.split(' ')[0]!.toUpperCase();
                if (verb === 'EHLO') sock.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n');
                else if (verb === 'DATA') {
                    inData = true;
                    sock.write('354 go\r\n');
                } else if (verb === 'QUIT') sock.end('221 bye\r\n');
                else if (verb === 'AUTH') sock.write('235 ok\r\n');
                else sock.write('250 ok\r\n');
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    return {
        port,
        commands,
        data,
        close: () =>
            new Promise((resolve) => {
                for (const s of sockets) s.destroy();
                server.close(() => resolve());
            }),
    };
}

let fake: IFake | null = null;
afterEach(async () => {
    await fake?.close();
    fake = null;
});

const smtpAt = (port: number, over: Partial<ISmtpConfig> = {}): ISmtpConfig => ({
    host: '127.0.0.1',
    port,
    security: 'none',
    username: null,
    password: null,
    from: 'atlas@acme.test',
    ...over,
});

describe('email transport on the wire (fake SMTP)', () => {
    it('starttls with a server that offers no STARTTLS fails before AUTH or MAIL: the password never goes out in clear', async () => {
        fake = await fakeSmtp();
        const smtp = smtpAt(fake.port, { security: 'starttls', username: 'bot', password: 's3cret' });
        await expect(sendMail(smtp, 'pat@acme.test', 's', 't')).rejects.toThrow();
        expect(fake.commands.some((c) => /^(AUTH|MAIL)/i.test(c))).toBe(false);
        expect(fake.commands.join('\n')).not.toContain(Buffer.from('s3cret').toString('base64').slice(0, 6));
    });

    it('a server that never answers fails within the timeout instead of hanging the send', async () => {
        fake = await fakeSmtp(true);
        const started = Date.now();
        await expect(sendMail(smtpAt(fake.port), 'pat@acme.test', 's', 't')).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(3000);
    });

    it('a line break in the message cannot add a header or a recipient', async () => {
        fake = await fakeSmtp();
        const channel = {
            provider: 'email' as const,
            token: null,
            chat_id: null,
            webhook_url: null,
            email: 'pat@acme.test',
            smtp: smtpAt(fake.port),
        };
        await emailTransport.send('Needs you\r\nBcc: x@evil.test\r\n\r\nbody', channel);
        expect(fake.commands.filter((c) => /^RCPT/i.test(c))).toEqual(['RCPT TO:<pat@acme.test>']);
        const [message] = fake.data;
        const headers = message!.slice(0, message!.indexOf('\r\n\r\n'));
        expect(headers).toMatch(/^Subject: Atlas: Needs you$/m);
        expect(headers).not.toMatch(/^Bcc:/im);
        expect(headers).toMatch(/^From: Atlas <atlas@acme\.test>$/m);
        expect(headers).not.toMatch(/text\/html/);
    });
});
