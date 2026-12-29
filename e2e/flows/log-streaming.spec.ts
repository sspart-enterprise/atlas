// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { makeTlsPair, startFakeSyslog, startFakeWebhook, type FakeSyslog, type FakeWebhook, type TlsPair } from '../../packages/api/tests/_log-receivers.js';
import { API, FAKE_LOG_SYSLOG_PORT, FAKE_LOG_WEBHOOK_PORT, apiPost } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { rowMenu } from '../helpers/nav.js';

// Log streaming end to end (Wave 8, ADR 0045): a signed HTTPS webhook (6098)
// and an RFC 5425 syslog-over-TLS receiver (6099), both trusting a throwaway
// CA pasted into the sink. The e2e API runs with ATLAS_E2E=1, so the outbound
// guard lets these loopback receivers through. Sinks drain every 5 s.
// Covers: Send test event; a real audit event delivered and signed; Failing
// while the receiver is down, then caught up; an off period backfilled on Turn
// on with a date; dead letters retried. Teams made here are named LSE-*.

const SECRET = 'e2e-log-sink-secret-0001';
const WEBHOOK = 'E2E SIEM webhook';
const SYSLOG = 'E2E SIEM syslog';
let tls: TlsPair;
let hook: FakeWebhook;
let syslog: FakeSyslog;
/** What the webhook answers next: 200, or 400 (a rejection, which dead-letters). */
let answer = 200;

const startHook = () => startFakeWebhook({ secret: SECRET, tls, port: FAKE_LOG_WEBHOOK_PORT, respond: () => answer });
const sinkRow = (page: Page, name: string) => page.getByRole('table', { name: 'Log sinks' }).getByRole('row', { name: new RegExp(name) });
const delivered = () => hook.deliveries.flatMap((d) => d.events.map((e) => String(e['id'])));

async function team(request: APIRequestContext, name: string): Promise<string> {
    await apiPost(request, '/api/admin/teams', { name });
    return one(`SELECT id FROM audit_log WHERE action = 'team.create' ORDER BY id DESC LIMIT 1`);
}

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM log_sinks WHERE name IN ('${WEBHOOK}', '${SYSLOG}')`)) await request.delete(`${API}/api/admin/log-sinks/${id}`);
    for (const [id] of sql(`SELECT id FROM teams WHERE name LIKE 'LSE-%'`)) await request.delete(`${API}/api/admin/teams/${id}`);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    tls = makeTlsPair();
    hook = await startHook();
    syslog = await startFakeSyslog({ tls, port: FAKE_LOG_SYSLOG_PORT });
});

test.afterAll(async ({ request }) => {
    await hook?.close();
    await syslog?.close();
    await cleanup(request);
});

test('a webhook sink from Now: test event, then a real event, signed', async ({ page, request }) => {
    test.setTimeout(90_000);
    await page.goto('/admin/audit', { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Add sink' }).click();
    const d = page.getByRole('dialog', { name: 'Add sink' });
    await d.getByLabel('Name').fill(WEBHOOK);
    await d.getByLabel('URL').fill(hook.url);
    await d.getByLabel('Signing secret').fill(SECRET);
    await d.getByLabel('CA certificate (PEM, optional)').fill(tls.cert);
    await expect(d.getByLabel('Now')).toBeChecked();
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Sink saved')).toBeVisible();
    await expect(sinkRow(page, WEBHOOK)).toContainText('No events yet');
    // The secret is never echoed back.
    expect(JSON.stringify(await (await request.get(`${API}/api/admin/log-sinks`)).json())).not.toContain(SECRET);

    await sinkRow(page, WEBHOOK).getByRole('button', { name: /^Send a test event/ }).click();
    await expect(page.getByText('Test event delivered')).toBeVisible();
    expect(hook.deliveries).toHaveLength(1);
    expect(hook.deliveries[0]).toMatchObject({ signatureOk: true, events: [{ action: 'log_sink.test' }] });
    expect(String(hook.deliveries[0]?.events[0]?.['id'])).toMatch(/^test-/);

    const id = await team(request, 'LSE-1');
    await expect.poll(delivered, { timeout: 15_000 }).toContain(id);
    expect(hook.deliveries.every((x) => x.signatureOk)).toBe(true);
    await page.reload({ waitUntil: 'load' });
    await expect(sinkRow(page, WEBHOOK)).toContainText('Delivering');
});

test('a syslog sink gets an octet-counted RFC 5424 frame', async ({ page }) => {
    await page.goto('/admin/audit', { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Add sink' }).click();
    const d = page.getByRole('dialog', { name: 'Add sink' });
    await d.getByLabel('Name').fill(SYSLOG);
    await d.getByLabel('Kind').click();
    await page.getByRole('option', { name: 'Syslog' }).click();
    await d.getByLabel('Host').fill('127.0.0.1');
    await d.getByLabel('Port').fill(String(FAKE_LOG_SYSLOG_PORT));
    await d.getByLabel('CA certificate (PEM, optional)').fill(tls.cert);
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Sink saved')).toBeVisible();

    await sinkRow(page, SYSLOG).getByRole('button', { name: /^Send a test event/ }).click();
    await expect(page.getByText('Test event delivered')).toBeVisible();
    await expect.poll(() => syslog.frames.length).toBeGreaterThan(0);
    expect(syslog.frames[0]).toMatch(/^<110>1 /);
    expect(syslog.frames[0]).toContain('atlas@32473');
    expect(syslog.frames[0]).toContain('log_sink.test');
});

test('the receiver down: Failing; back up: the waiting event arrives', async ({ page, request }) => {
    test.setTimeout(120_000);
    await hook.close();
    const id = await team(request, 'LSE-2');
    await expect.poll(() => one(`SELECT last_error IS NOT NULL FROM log_sinks WHERE name = '${WEBHOOK}'`), { timeout: 20_000 }).toBe('t');
    await page.goto('/admin/audit', { waitUntil: 'load' });
    await expect(sinkRow(page, WEBHOOK)).toContainText('Failing');

    hook = await startHook();
    await expect.poll(delivered, { timeout: 30_000 }).toContain(id);
    await page.reload({ waitUntil: 'load' });
    await expect(sinkRow(page, WEBHOOK)).toContainText('Delivering', { timeout: 15_000 });
});

test('turned off, then on with a date: the off-period events arrive', async ({ page, request }) => {
    test.setTimeout(90_000);
    await page.goto('/admin/audit', { waitUntil: 'load' });
    // A minute back, in the browser's local time (datetime-local).
    const from = await page.evaluate(() => {
        const t = new Date(Date.now() - 60_000);
        return new Date(t.getTime() - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    });
    await rowMenu(sinkRow(page, WEBHOOK), 'Turn off');
    await expect(sinkRow(page, WEBHOOK)).toContainText('Off');
    const id = await team(request, 'LSE-3');

    await rowMenu(sinkRow(page, WEBHOOK), 'Turn on');
    const d = page.getByRole('dialog', { name: 'Turn on sink' });
    await d.getByLabel('A date and time').check();
    await d.getByLabel('Events from').fill(from);
    await d.getByRole('button', { name: 'Turn on' }).click();
    await expect.poll(delivered, { timeout: 30_000 }).toContain(id);
});

test('a rejected event is dead-lettered, then Retry all delivers it', async ({ page, request }) => {
    test.setTimeout(120_000);
    // Everything waiting is out first, so the rejected event is alone at the head.
    await expect.poll(() => one(`SELECT count(*) FROM log_sink_outbox o JOIN log_sinks s ON s.id = o.sink_id WHERE s.name = '${WEBHOOK}'`), { timeout: 30_000 }).toBe('0');
    answer = 400;
    const id = await team(request, 'LSE-4');
    // Five rejections dead-letter it; skip the backoff between them.
    await expect
        .poll(
            () => {
                sql(`UPDATE log_sink_outbox SET next_attempt_at = now() WHERE dead_at IS NULL AND sink_id = (SELECT id FROM log_sinks WHERE name = '${WEBHOOK}')`);
                return one(`SELECT count(*) FROM log_sink_outbox WHERE audit_id = ${id} AND dead_at IS NOT NULL`);
            },
            { timeout: 90_000, intervals: [2_000] },
        )
        .toBe('1');
    // The fake records every signed request, the refused ones too.
    const seen = () => delivered().filter((x) => x === id).length;
    const refused = seen();
    expect(refused).toBe(5);

    answer = 200;
    await page.goto('/admin/audit', { waitUntil: 'load' });
    await sinkRow(page, WEBHOOK).getByRole('button', { name: '1 dead' }).click();
    const d = page.getByRole('dialog', { name: `Dead letters: ${WEBHOOK}` });
    await expect(d.getByRole('table', { name: 'Dead letters' })).toContainText('team.create');
    await d.getByRole('button', { name: 'Retry all' }).click();
    await expect(page.getByText('1 queued again')).toBeVisible();
    // Accepted this time: sent once more and gone from the queue.
    await expect.poll(() => `${seen() > refused}:${one(`SELECT count(*) FROM log_sink_outbox WHERE audit_id = ${id}`)}`, { timeout: 30_000 }).toBe('true:0');
});
