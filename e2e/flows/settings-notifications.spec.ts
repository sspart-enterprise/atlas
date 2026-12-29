// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createServer, type Server } from 'node:http';
import { createServer as createTcp, type AddressInfo, type Server as TcpServer } from 'node:net';
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { FAKE_TELEGRAM_PORT, apiGet, getPrefs, setPrefs } from '../helpers/api.js';
import { EXTERNAL_NOTIFICATION_EVENT_KEYS, EXTERNAL_NOTIFICATION_EVENT_LABELS } from '../../packages/shared/src/types/index.js';

// Preferences → Notifications without sending anything: event toggles persist,
// quiet hours save and refuse a bad time visibly, idle threshold bounds. All of
// it is the signed-in user's own preferences (GET/PATCH /api/me/preferences).

const settings = getPrefs;

// A fake Telegram Bot API (ATLAS_TELEGRAM_API_BASE points here) plus two
// Teams webhooks, one that accepts and one that fails.
let fake: Server;
let sent: { token: string; body: string }[] = [];
test.beforeAll(async () => {
    fake = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            const send = (status: number, json: unknown) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(JSON.stringify(json));
            };
            const m = /^\/bot([^/]+)\/(sendMessage|getMe)/.exec(req.url ?? '');
            if (m) {
                if (m[1] === 'bad') return send(401, { ok: false, error_code: 401, description: 'Unauthorized' });
                if (m[2] === 'getMe') return send(200, { ok: true, result: { username: 'e2e_fake_bot' } });
                sent.push({ token: m[1]!, body });
                return send(200, { ok: true, result: {} });
            }
            if (req.url === '/teams-ok') return send(200, {});
            if (req.url === '/teams-fail') return send(500, { error: 'boom' });
            send(404, {});
        });
    });
    await new Promise<void>((r) => fake.listen(FAKE_TELEGRAM_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async ({ request }) => {
    fake.close();
    await setPrefs(request, {
        notify_provider: 'telegram',
        notify_chat_id: null,
        notify_token: null,
        notify_webhook: null,
        quiet_hours_enabled: false,
        quiet_hours_from: '22:00',
        quiet_hours_to: '08:00',
        timezone: 'UTC',
        terminal_idle_notify_seconds: 300,
        notify_event_toggles: {},
    });
});

test('event toggle, quiet hours and idle threshold persist; a bad time is refused visibly', async ({ page, request }) => {
    await goto(page, '/settings?tab=notifications');

    const first = page.locator('input[type="checkbox"]').first();
    const was = await first.isChecked();
    await first.click();
    await expect.poll(async () => (await settings(request)).notify_event_toggles).not.toEqual({});
    await page.reload();
    await expect(page.locator('input[type="checkbox"]').first()).toBeChecked({ checked: !was });

    const quiet = page.getByRole('switch', { name: 'Quiet hours' });
    if (!(await quiet.isChecked())) await quiet.click();
    const from = page.getByLabel('Quiet hours from');
    await expect(from).toBeEnabled();
    await from.fill('23:15');
    await from.blur();
    await expect.poll(async () => (await settings(request)).quiet_hours_from).toBe('23:15');
    await from.fill('25:99');
    await from.blur();
    await expect(page.getByText('Quiet hours not saved')).toBeVisible();
    await expect(from).toHaveValue('23:15');

    const idle = page.locator('input[type="number"]').last();
    await idle.fill('61');
    await idle.blur();
    await expect(idle).toHaveValue('5');
    await idle.fill('10');
    await idle.blur();
    await expect.poll(async () => (await settings(request)).terminal_idle_notify_seconds).toBe(600);
});

const tokenField = (page: import('@playwright/test').Page) => page.getByPlaceholder(/123456789|Stored/).first();
const pill = (page: import('@playwright/test').Page) => page.getByText(/Connected ·|Not connected|Untested/).first();

test('Telegram: save, Send Test, a bad token, the eye, reveal and a Chat ID edit', async ({ page, request }) => {
    sent = [];
    await goto(page, '/settings?tab=notifications', { allow: [/400 \(Bad Request\)/] });

    // Save a token + chat ID and send a real (fake-server) test message.
    await tokenField(page).fill('good-token');
    await page.getByPlaceholder(/-100/).fill('42');
    await page.getByPlaceholder(/-100/).blur();
    await expect.poll(async () => (await settings(request)).notify_token_set).toBe(true);
    await page.getByRole('button', { name: 'Send Test Message' }).click();
    await expect(page.getByText('Test message sent')).toBeVisible();
    await expect(pill(page)).toHaveText('Connected · @e2e_fake_bot');
    expect(sent.at(-1)).toMatchObject({ token: 'good-token' });
    expect(sent.at(-1)!.body).toContain('42');

    // Clicking the eye after typing shows the value and saves nothing.
    const patches: string[] = [];
    page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/api/me/preferences')) patches.push(r.url()); });
    await tokenField(page).fill('bad');
    await page.getByRole('button', { name: 'Reveal token' }).first().click();
    await expect(tokenField(page)).toHaveAttribute('type', 'text');
    await expect(tokenField(page)).toHaveValue('bad');
    expect(patches).toHaveLength(0);
    await page.getByPlaceholder(/-100/).click(); // blur saves it
    await expect.poll(() => patches.length).toBe(1);
    await expect(pill(page)).toHaveText('Untested');

    // A rejected test says so and flips the pill.
    await page.getByRole('button', { name: 'Send Test Message' }).click();
    await expect(page.getByText('Test failed')).toBeVisible();
    await expect(page.getByText(/Unauthorized/).first()).toBeVisible();
    await expect(pill(page)).toHaveText('Not connected');

    // Fix it, test again.
    await page.reload();
    // Settings must load first: the hydrate effect would wipe a value typed before it.
    await expect(page.getByPlaceholder(/Stored/).first()).toBeVisible();
    await tokenField(page).fill('good-token');
    await tokenField(page).blur();
    await page.getByRole('button', { name: 'Send Test Message' }).click();
    await expect(pill(page)).toHaveText('Connected · @e2e_fake_bot');

    // Reveal shows the stored token read-only.
    await page.reload();
    await page.getByRole('button', { name: 'Reveal token' }).first().click();
    await expect(tokenField(page)).toHaveValue('good-token');
    await tokenField(page).press('End');
    await page.keyboard.type('X');
    await expect(tokenField(page)).toHaveValue('good-token');

    // Editing the chat ID resets the pill until the next test.
    await page.reload();
    await page.getByPlaceholder(/-100/).fill('43');
    await page.getByPlaceholder(/-100/).blur();
    await expect(pill(page)).toHaveText('Untested');
});

test('Teams: a good webhook connects, a failing one says why; Telegram settings survive the switch', async ({ page, request }) => {
    await goto(page, '/settings?tab=notifications', { allow: [/400 \(Bad Request\)/] });
    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: /Teams/ }).click();
    await expect(page.getByRole('button', { name: 'Send Test Message' })).toBeDisabled();

    const webhook = page.getByPlaceholder(/https:\/\/|webhook/i).first();
    await webhook.fill(`http://127.0.0.1:${FAKE_TELEGRAM_PORT}/teams-ok`);
    await webhook.blur();
    await page.getByRole('button', { name: 'Send Test Message' }).click();
    await expect(page.getByText('Test message sent')).toBeVisible();
    await expect(pill(page)).toContainText('Connected');

    await page.reload();
    // Settings must load first: the hydrate effect would wipe a value typed before it.
    await expect(page.getByPlaceholder(/Stored/).first()).toBeVisible();
    await page.getByPlaceholder(/https:\/\/|webhook|Stored/i).first().fill(`http://127.0.0.1:${FAKE_TELEGRAM_PORT}/teams-fail`);
    await page.getByPlaceholder(/https:\/\/|webhook|Stored/i).first().blur();
    await page.getByRole('button', { name: 'Send Test Message' }).click();
    await expect(page.getByText('Test failed')).toBeVisible();
    await expect(pill(page)).toHaveText('Not connected');

    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: /Telegram/ }).click();
    await expect.poll(async () => await settings(request)).toMatchObject({
        notify_provider: 'telegram',
        notify_token_set: true,
    });
});


test('Slack: the provider and its webhook survive a reload', async ({ page, request }) => {
    await goto(page, '/settings?tab=notifications', { allow: [/400 \(Bad Request\)/] });
    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: 'Slack' }).click();
    const webhook = page.getByLabel('Slack webhook URL');
    await webhook.fill(`http://127.0.0.1:${FAKE_TELEGRAM_PORT}/slack-ok`);
    await webhook.blur();
    await expect.poll(async () => await settings(request)).toMatchObject({ notify_provider: 'slack', notify_webhook_set: true });
    await page.reload();
    await expect(page.getByLabel('Slack webhook URL')).toHaveAttribute('placeholder', /Stored/);
    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: /Telegram/ }).click();
    await expect.poll(async () => (await settings(request)).notify_provider).toBe('telegram');
});


test('every event toggle persists both ways; quiet hours To, the same-time copy and the time zone persist', async ({ page, request }) => {
    // One reload per event key: ~55s on a dev box, too close to the 60s default.
    test.slow();
    await setPrefs(request, { notify_event_toggles: {}, quiet_hours_enabled: true, quiet_hours_from: '22:00', quiet_hours_to: '08:00', timezone: 'Pacific/Chatham' });
    await goto(page, '/settings?tab=notifications');
    const toggles = async () => (await settings(request)).notify_event_toggles;
    for (const key of EXTERNAL_NOTIFICATION_EVENT_KEYS) {
        const sw = page.getByRole('switch', { name: EXTERNAL_NOTIFICATION_EVENT_LABELS[key].title, exact: true });
        const was = await sw.isChecked();
        await sw.click();
        await expect.poll(async () => (await toggles())[key]).toBe(!was);
        await page.reload();
        await expect(page.getByRole('switch', { name: EXTERNAL_NOTIFICATION_EVENT_LABELS[key].title, exact: true })).toBeChecked({ checked: !was });
        await page.getByRole('switch', { name: EXTERNAL_NOTIFICATION_EVENT_LABELS[key].title, exact: true }).click();
        await expect.poll(async () => (await toggles())[key]).toBe(was);
    }

    const to = page.getByLabel('Quiet hours to');
    await to.fill('06:45');
    await to.blur();
    await expect(page.getByText('Quiet hours saved')).toBeVisible();
    await expect.poll(async () => (await settings(request)).quiet_hours_to).toBe('06:45');
    await page.reload();
    await expect(page.getByLabel('Quiet hours to')).toHaveValue('06:45');

    await page.getByLabel('Quiet hours from').fill('06:45');
    await expect(page.getByText('From and To are the same, so there is no quiet window.')).toBeVisible();
    await page.getByLabel('Quiet hours from').blur();
    await expect.poll(async () => (await settings(request)).quiet_hours_from).toBe('06:45');

    // The saved zone is not this browser's: say so, and offer to switch.
    const device = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    await expect(page.getByTestId('owner-timezone')).toHaveText('Pacific/Chatham');
    await expect(page.getByText(`(this device is in ${device})`)).toBeVisible();
    await page.getByRole('button', { name: `Use ${device}` }).click();
    await expect(page.getByText(`Time zone set to ${device}`)).toBeVisible();
    await expect.poll(async () => (await settings(request)).timezone).toBe(device);
    await page.reload();
    await expect(page.getByText("(this device's zone)")).toBeVisible();

    // Turning quiet hours off says so and disables the times.
    await page.getByRole('switch', { name: 'Quiet hours' }).click();
    await expect(page.getByText('Off — external notifications deliver at any hour.')).toBeVisible();
    await expect(page.getByLabel('Quiet hours from')).toBeDisabled();
    await expect.poll(async () => (await settings(request)).quiet_hours_enabled).toBe(false);
});

// A fake SMTP server (node:net): 220 greeting, 250 to EHLO/MAIL/RCPT, 354 to
// DATA, 250 after the lone ".", 221 to QUIT. Records each DATA body.
function startFakeSmtp(): Promise<{ server: TcpServer; port: number; messages: string[] }> {
    const messages: string[] = [];
    const server = createTcp((sock) => {
        let buf = '';
        let data: string | null = null;
        sock.write('220 fake ESMTP\r\n');
        sock.on('data', (chunk) => {
            buf += chunk.toString();
            let i: number;
            while ((i = buf.indexOf('\r\n')) >= 0) {
                const line = buf.slice(0, i);
                buf = buf.slice(i + 2);
                if (data !== null) {
                    if (line === '.') {
                        messages.push(data);
                        data = null;
                        sock.write('250 queued\r\n');
                    } else data += line + '\n';
                } else if (/^EHLO/i.test(line)) sock.write('250 fake\r\n');
                else if (/^DATA/i.test(line)) {
                    data = '';
                    sock.write('354 go\r\n');
                } else if (/^QUIT/i.test(line)) sock.end('221 bye\r\n');
                else sock.write('250 ok\r\n');
            }
        });
        sock.on('error', () => undefined);
    });
    return new Promise((r) =>
        server.listen(0, '127.0.0.1', () => r({ server, port: (server.address() as AddressInfo).port, messages }))
    );
}

test('Email: the admin sets the mail server, a test email and the user Send Test both reach it', async ({ page, request }) => {
    const smtp = await startFakeSmtp();
    const me = await apiGet<{ email: string }>(request, '/api/auth/me');
    const before = (await getPrefs(request)).notify_provider;
    try {
        await goto(page, '/admin/email');
        await page.getByLabel('SMTP host').fill('127.0.0.1');
        await page.getByLabel('Security').click();
        await page.getByRole('option', { name: /^None/ }).click();
        await page.getByRole('spinbutton', { name: 'Port' }).fill(String(smtp.port));
        await page.getByLabel('From address').fill('atlas@e2e.test');
        await page.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText('Mail server saved')).toBeVisible();
        await page.getByRole('button', { name: 'Send test email' }).click();
        await expect.poll(() => smtp.messages.length).toBe(1);
        expect(smtp.messages[0]).toContain('Atlas test notification');

        await goto(page, '/settings?tab=notifications');
        await page.getByRole('combobox', { name: 'Notification provider' }).click();
        await page.getByRole('option', { name: 'Email' }).click();
        await expect(page.getByText(me.email)).toBeVisible();
        await page.getByRole('button', { name: 'Send Test Message' }).click();
        await expect.poll(() => smtp.messages.length).toBe(2);
        expect(smtp.messages[1]).toMatch(new RegExp(`^To:.*${me.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'mi'));
        await expect(page.getByText(/^Connected/)).toBeVisible();
    } finally {
        await setPrefs(request, { notify_provider: before });
        await new Promise<void>((r) => smtp.server.close(() => r()));
    }
});
