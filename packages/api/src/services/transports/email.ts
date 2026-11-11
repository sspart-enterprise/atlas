import { createTransport } from 'nodemailer';
import type { ISmtpConfig } from '../email-settings.js';
import { appLog } from '../app-log.js';
import { HELD_PREFIX, TRANSPORT_TIMEOUT_MS, type ExternalNotificationTransport } from './types.js';

// Plain-text email through the org mail server (Admin → Email) to the user's
// sign-in address. Certificates are always verified; a private CA is trusted
// via NODE_EXTRA_CA_CERTS. nodemailer logs nothing unless asked, so the
// password stays out of the logs.

const FOOTER = '\n\n--\nSent by Atlas. Change what you receive under Preferences → Notifications.';
const TEST_SUBJECT = 'Atlas: test notification';
const TEST_TEXT = 'Atlas test notification — external channel is connected.';
// Members see this, not nodemailer's text (which names the org mail server's
// host and port); the detail goes to the server log and Admin → Email's test.
const USER_FAILURE = 'Email could not be sent. Ask an admin to check Admin → Email.';

async function sendForUser(smtp: ISmtpConfig, to: string, subject: string, text: string): Promise<void> {
    try {
        await sendMail(smtp, to, subject, text);
    } catch (err) {
        appLog().warn(`[email] send to ${to} failed: ${err instanceof Error ? err.message : String(err)}`);
        throw new Error(USER_FAILURE);
    }
}

/** 'Atlas: ' + the first line, whitespace collapsed, cut to 120 chars: one line, so it can never add a header. */
export function subjectOf(message: string): string {
    const first = message.split(/[\r\n]/, 1)[0] ?? '';
    return `Atlas: ${first.replace(/\s+/g, ' ').trim().slice(0, 120)}`;
}

export async function sendMail(smtp: ISmtpConfig, to: string, subject: string, text: string): Promise<void> {
    const transport = createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.security === 'tls',
        // STARTTLS is required, never opportunistic: a server (or a MITM)
        // that doesn't offer it fails the send instead of getting the
        // password in clear.
        requireTLS: smtp.security === 'starttls',
        ignoreTLS: smtp.security === 'none',
        auth: smtp.username ? { user: smtp.username, pass: smtp.password ?? '' } : undefined,
        // A dead server must not stall the notifications queued behind it.
        connectionTimeout: TRANSPORT_TIMEOUT_MS,
        greetingTimeout: TRANSPORT_TIMEOUT_MS,
        socketTimeout: TRANSPORT_TIMEOUT_MS,
    });
    await transport.sendMail({ from: { name: 'Atlas', address: smtp.from }, to, subject, text });
}

/** The Send Test mail, for a user's channel and for Admin → Email. */
export async function sendTestMail(smtp: ISmtpConfig, to: string): Promise<{ ok: boolean; error?: string }> {
    try {
        await sendMail(smtp, to, TEST_SUBJECT, TEST_TEXT);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export const emailTransport: ExternalNotificationTransport = {
    isConfigured: (c) => !!c.email && !!c.smtp,

    async send(message, c): Promise<void> {
        if (!c.email || !c.smtp) return;
        const real = message.startsWith(HELD_PREFIX) ? message.slice(message.indexOf('\n') + 1) : message;
        await sendForUser(c.smtp, c.email, subjectOf(real), message + FOOTER);
    },

    async test(c) {
        if (!c.smtp) {
            return { ok: false, error: 'Email is not set up yet. Ask an admin to add the mail server under Admin → Email.' };
        }
        if (!c.email) return { ok: false, error: 'Your account has no email address' };
        try {
            await sendForUser(c.smtp, c.email, TEST_SUBJECT, TEST_TEXT);
            return { ok: true, endpoint_label: `Email (${c.email})` };
        } catch (err) {
            return { ok: false, error: (err as Error).message };
        }
    },
};
