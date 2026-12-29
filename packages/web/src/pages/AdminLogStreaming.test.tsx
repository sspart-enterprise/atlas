// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ILogSink } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders, findRow, rowAction } from '../test-utils/renderWithProviders.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { AdminLogStreaming } from './AdminLogStreaming.js';

const BASE = 'http://localhost:3000/api';
const ISO = '2026-03-01T00:00:00.000Z';
const SECRET = 'a-very-long-secret-1';
const CA = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';

function sink(over: Partial<ILogSink> = {}): ILogSink {
    return {
        id: 's1',
        name: 'SIEM',
        kind: 'webhook',
        url: 'https://siem.corp/in',
        host: null,
        port: null,
        ca_pem: null,
        secret_set: true,
        enabled: true,
        pending: 0,
        dead: 0,
        health: 'ok',
        last_delivered_at: null,
        last_error: null,
        last_error_at: null,
        created_at: ISO,
        updated_at: ISO,
        ...over,
    };
}

const SYSLOG = sink({
    id: 's2',
    name: 'Syslog',
    kind: 'syslog',
    url: null,
    host: 'logs.corp',
    port: 6514,
    secret_set: false,
    health: 'failing',
    last_error: 'ECONNREFUSED',
    pending: 1234,
    dead: 2,
});

interface Calls {
    created: unknown[];
    patched: { id: string; body: unknown }[];
    deleted: string[];
    dead: unknown[];
}

function renderStreaming(sinks: ILogSink[]) {
    const calls: Calls = { created: [], patched: [], deleted: [], dead: [] };
    server.use(
        http.get(`${BASE}/admin/log-sinks`, () => HttpResponse.json(sinks)),
        http.post(`${BASE}/admin/log-sinks`, async ({ request }) => {
            calls.created.push(await request.json());
            return HttpResponse.json(sink(), { status: 201 });
        }),
        http.patch(`${BASE}/admin/log-sinks/:id`, async ({ request, params }) => {
            calls.patched.push({ id: String(params['id']), body: await request.json() });
            return HttpResponse.json(sink());
        }),
        http.delete(`${BASE}/admin/log-sinks/:id`, ({ params }) => {
            calls.deleted.push(String(params['id']));
            return new HttpResponse(null, { status: 204 });
        }),
    );
    renderWithProviders(
        <>
            <AdminLogStreaming />
            <SspartToaster />
        </>,
    );
    return calls;
}

const row = async (name: string) => within(await screen.findByRole('row', { name: new RegExp(`^${name} `) }));

async function openDialog(button: string) {
    const action = /^(Edit|Turn on) SIEM$/.exec(button)?.[1];
    if (action) await rowAction(await findRow('SIEM'), action);
    else await userEvent.click(await screen.findByRole('button', { name: button }));
    return within(await screen.findByRole('dialog'));
}

describe('AdminLogStreaming', () => {
    it('says so when there are no sinks', async () => {
        renderStreaming([]);
        expect(await screen.findByText('No sinks yet. Events are kept in the audit log either way.')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2, name: 'Log streaming' })).toBeInTheDocument();
    });

    it('lists sinks with health, target, the last error and waiting counts', async () => {
        renderStreaming([
            sink({ pending: 10_001, last_delivered_at: new Date().toISOString() }),
            SYSLOG,
            sink({ id: 's3', name: 'Off one', enabled: false, health: 'off' }),
            sink({ id: 's4', name: 'Fresh', health: 'new' }),
        ]);
        const siem = await row('SIEM');
        expect(siem.getByText('Delivering')).toBeInTheDocument();
        expect(siem.getByText('https://siem.corp/in')).toBeInTheDocument();
        expect(siem.getByText('10,000+')).toBeInTheDocument();
        expect(siem.getByText('just now')).toBeInTheDocument();
        const sys = await row('Syslog');
        expect(sys.getByText('Failing')).toBeInTheDocument();
        expect(sys.getByText('ECONNREFUSED')).toBeInTheDocument();
        expect(sys.getByText('logs.corp:6514')).toBeInTheDocument();
        expect(sys.getByText(/1,234/)).toHaveTextContent('1,234 · 2 dead');
        expect((await row('Off one')).getByText('Off')).toBeInTheDocument();
        await userEvent.click((await row('Off one')).getByRole('button', { name: 'More actions for Off one' }));
        expect(await screen.findByRole('menuitem', { name: 'Turn on' })).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect((await row('Fresh')).getByText('No events yet')).toBeInTheDocument();
        expect((await row('Fresh')).getByText('—')).toBeInTheDocument();
    });

    it('Add sink is disabled at ten sinks', async () => {
        renderStreaming(Array.from({ length: 10 }, (_, i) => sink({ id: `s${i}`, name: `Sink ${i}` })));
        await screen.findByText('Sink 9');
        expect(screen.getByRole('button', { name: 'Add sink' })).toBeDisabled();
    });

    it('adds a webhook sink from Now with a pasted CA; the secret is write-only and no backfill is sent', async () => {
        const calls = renderStreaming([]);
        const dialog = await openDialog('Add sink');
        expect(screen.getByRole('dialog', { name: 'Add sink' })).toBeInTheDocument();
        const save = dialog.getByRole('button', { name: 'Save' });
        await userEvent.type(dialog.getByLabelText(/^Name/), ' SIEM ');
        await userEvent.type(dialog.getByLabelText(/^URL/), 'https://siem.corp/in');
        const secret = dialog.getByLabelText(/^Signing secret/);
        expect(secret).toHaveAttribute('type', 'password');
        expect(dialog.getByText('At least 16 characters')).toBeInTheDocument();
        await userEvent.type(secret, 'too-short');
        expect(save).toBeDisabled();
        await userEvent.clear(secret);
        await userEvent.type(secret, SECRET);
        fireEvent.change(dialog.getByLabelText(/CA certificate/), { target: { value: `\n${CA}\n` } });
        expect(save).toBeEnabled();
        await userEvent.click(save);
        await waitFor(() =>
            expect(calls.created).toEqual([
                { kind: 'webhook', name: 'SIEM', ca_pem: CA, enabled: true, url: 'https://siem.corp/in', secret: SECRET },
            ]),
        );
        expect(await screen.findByText('Sink saved')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(document.body).not.toHaveTextContent(SECRET);
    });

    it('adds a syslog sink from a date and time', async () => {
        const calls = renderStreaming([]);
        const dialog = await openDialog('Add sink');
        await userEvent.type(dialog.getByLabelText(/^Name/), 'Syslog');
        await userEvent.click(dialog.getByLabelText(/^Kind/));
        await userEvent.click(await screen.findByRole('option', { name: 'Syslog' }));
        expect(dialog.queryByLabelText(/^Signing secret/)).toBeNull();
        await userEvent.type(dialog.getByLabelText(/^Host/), 'logs.corp');
        expect(dialog.getByLabelText(/^Port/)).toHaveValue(6514);
        await userEvent.click(dialog.getByLabelText('A date and time'));
        const save = dialog.getByRole('button', { name: 'Save' });
        expect(save).toBeDisabled();
        fireEvent.change(dialog.getByLabelText(/^Events from/), { target: { value: '2026-03-01T09:30' } });
        await userEvent.click(save);
        await waitFor(() =>
            expect(calls.created).toEqual([
                {
                    kind: 'syslog',
                    name: 'Syslog',
                    ca_pem: null,
                    backfill_from: new Date('2026-03-01T09:30').toISOString(),
                    enabled: true,
                    host: 'logs.corp',
                    port: 6514,
                },
            ]),
        );
    });

    it('a syslog sink needs a positive port', async () => {
        renderStreaming([]);
        const dialog = await openDialog('Add sink');
        await userEvent.type(dialog.getByLabelText(/^Name/), 'S');
        await userEvent.click(dialog.getByLabelText(/^Kind/));
        await userEvent.click(await screen.findByRole('option', { name: 'Syslog' }));
        await userEvent.type(dialog.getByLabelText(/^Host/), 'logs.corp');
        fireEvent.change(dialog.getByLabelText(/^Port/), { target: { value: '0' } });
        expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('editing without a secret leaves it out of the PATCH; a typed one is sent', async () => {
        const calls = renderStreaming([sink({ ca_pem: CA })]);
        let dialog = await openDialog('Edit SIEM');
        expect(screen.getByRole('dialog', { name: 'Edit sink' })).toBeInTheDocument();
        expect(dialog.getByLabelText(/^Kind/)).toHaveAttribute('aria-disabled', 'true');
        expect(dialog.getByLabelText(/^Signing secret/)).toHaveValue('');
        expect(dialog.getByText('Secret set')).toBeInTheDocument();
        expect(dialog.getByText('Leave empty to keep the saved secret')).toBeInTheDocument();
        expect(dialog.getByLabelText(/CA certificate/)).toHaveValue(CA);
        await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(calls.patched).toEqual([{ id: 's1', body: { name: 'SIEM', ca_pem: CA, url: 'https://siem.corp/in' } }]),
        );
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        dialog = await openDialog('Edit SIEM');
        await userEvent.type(dialog.getByLabelText(/^Signing secret/), SECRET);
        await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(calls.patched[1]?.body).toMatchObject({ secret: SECRET }));
    });

    it('editing a syslog sink sends host and port', async () => {
        const calls = renderStreaming([SYSLOG]);
        const dialog = await openDialog('Edit Syslog');
        await userEvent.clear(dialog.getByLabelText(/^Host/));
        await userEvent.type(dialog.getByLabelText(/^Host/), 'logs2.corp');
        await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(calls.patched).toEqual([{ id: 's2', body: { name: 'Syslog', ca_pem: null, host: 'logs2.corp', port: 6514 } }]),
        );
    });

    it('a refused save shows the API error inside the dialog', async () => {
        renderStreaming([]);
        server.use(
            http.post(`${BASE}/admin/log-sinks`, () =>
                HttpResponse.json({ error: 'The webhook URL must use https' }, { status: 400 }),
            ),
        );
        const dialog = await openDialog('Add sink');
        await userEvent.type(dialog.getByLabelText(/^Name/), 'x');
        await userEvent.type(dialog.getByLabelText(/^URL/), 'https://siem.corp/in');
        await userEvent.type(dialog.getByLabelText(/^Signing secret/), SECRET);
        await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
        expect(await dialog.findByText('The webhook URL must use https')).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it.each([
        [{ ok: false, error: 'HTTP 401: bad signature' }, 'Test failed: HTTP 401: bad signature'],
        [{ ok: false, error: null }, 'Test failed: unknown error'],
        [{ ok: true }, 'Test event delivered'],
    ])('Send test event toasts the result (%j)', async (result, message) => {
        renderStreaming([sink()]);
        server.use(http.post(`${BASE}/admin/log-sinks/s1/test`, () => HttpResponse.json(result)));
        await userEvent.click(await screen.findByRole('button', { name: 'Send a test event to SIEM' }));
        expect(await screen.findByText(message)).toBeInTheDocument();
    });

    it('a test that cannot be sent toasts the error', async () => {
        renderStreaming([sink()]);
        server.use(http.post(`${BASE}/admin/log-sinks/s1/test`, () => HttpResponse.json({ error: 'Sink not found' }, { status: 404 })));
        await userEvent.click(await screen.findByRole('button', { name: 'Send a test event to SIEM' }));
        expect(await screen.findByText('Test failed: Sink not found')).toBeInTheDocument();
    });

    it('dead letters are listed and can be retried', async () => {
        renderStreaming([SYSLOG]);
        const acted: unknown[] = [];
        server.use(
            http.get(`${BASE}/admin/log-sinks/s2/dead-letters`, () =>
                HttpResponse.json([
                    { audit_id: '41', action: 'team.create', created_at: ISO, attempts: 5, last_error: 'HTTP 500', dead_at: ISO },
                    { audit_id: '42', action: 'auth.login', created_at: ISO, attempts: 5, last_error: null, dead_at: ISO },
                ]),
            ),
            http.post(`${BASE}/admin/log-sinks/s2/dead-letters`, async ({ request }) => {
                acted.push(await request.json());
                return HttpResponse.json({ count: 2 });
            }),
        );
        await userEvent.click(await screen.findByRole('button', { name: '2 dead' }));
        const dialog = within(await screen.findByRole('dialog', { name: 'Dead letters: Syslog' }));
        const table = within(await dialog.findByRole('table', { name: 'Dead letters' }));
        expect(table.getByText('41')).toBeInTheDocument();
        expect(table.getByText('HTTP 500')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Retry all' }));
        await waitFor(() => expect(acted).toEqual([{ action: 'retry' }]));
        expect(await screen.findByText('2 queued again')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('dead letters can be discarded; a refusal shows its error', async () => {
        renderStreaming([SYSLOG]);
        server.use(
            http.get(`${BASE}/admin/log-sinks/s2/dead-letters`, () =>
                HttpResponse.json([{ audit_id: '41', action: 'team.create', created_at: ISO, attempts: 5, last_error: null, dead_at: ISO }]),
            ),
            http.post(`${BASE}/admin/log-sinks/s2/dead-letters`, () => HttpResponse.json({ error: 'Busy' }, { status: 409 }), {
                once: true,
            }),
            http.post(`${BASE}/admin/log-sinks/s2/dead-letters`, () => HttpResponse.json({ count: 1 })),
        );
        await userEvent.click(await screen.findByRole('button', { name: '2 dead' }));
        const dialog = within(await screen.findByRole('dialog'));
        await dialog.findByText('41');
        await userEvent.click(dialog.getByRole('button', { name: 'Discard all' }));
        expect(await dialog.findByText('Busy')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Discard all' }));
        expect(await screen.findByText('1 discarded')).toBeInTheDocument();
    });

    it('Load more fetches the next page after the last audit id; Retry all still acts on every one', async () => {
        renderStreaming([{ ...SYSLOG, dead: 1003 }]);
        const afters: (string | null)[] = [];
        const letter = (n: number) => ({ audit_id: String(n), action: 'team.create', created_at: ISO, attempts: 5, last_error: null, dead_at: ISO });
        const acted: unknown[] = [];
        server.use(
            http.get(`${BASE}/admin/log-sinks/s2/dead-letters`, ({ request }) => {
                const after = new URL(request.url).searchParams.get('after');
                afters.push(after);
                return HttpResponse.json(after === null ? Array.from({ length: 1000 }, (_, i) => letter(i + 1)) : [1001, 1002, 1003].map(letter));
            }),
            http.post(`${BASE}/admin/log-sinks/s2/dead-letters`, async ({ request }) => {
                acted.push(await request.json());
                return HttpResponse.json({ count: 1003 });
            }),
        );
        await userEvent.click(await screen.findByRole('button', { name: '1,003 dead' }));
        const dialog = within(await screen.findByRole('dialog'));
        expect(await dialog.findByText('1,000 of 1,003 shown')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Load more' }));
        expect(await dialog.findByText('1003')).toBeInTheDocument();
        expect(afters).toEqual([null, '1000']);
        expect(dialog.queryByRole('button', { name: 'Load more' })).toBeNull();
        expect(dialog.queryByText(/ shown$/)).toBeNull();
        await userEvent.click(dialog.getByRole('button', { name: 'Retry all' }));
        await waitFor(() => expect(acted).toEqual([{ action: 'retry' }]));
        expect(await screen.findByText('1003 queued again')).toBeInTheDocument();
    });

    it('no dead letters disables both actions; a load error is shown; Close closes', async () => {
        renderStreaming([SYSLOG]);
        server.use(http.get(`${BASE}/admin/log-sinks/s2/dead-letters`, () => HttpResponse.json([])));
        await userEvent.click(await screen.findByRole('button', { name: '2 dead' }));
        let dialog = within(await screen.findByRole('dialog'));
        expect(await dialog.findByText('No dead letters.')).toBeInTheDocument();
        expect(dialog.getByRole('button', { name: 'Retry all' })).toBeDisabled();
        expect(dialog.getByRole('button', { name: 'Discard all' })).toBeDisabled();
        await userEvent.click(dialog.getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        server.use(http.get(`${BASE}/admin/log-sinks/s2/dead-letters`, () => HttpResponse.json({ error: 'Nope' }, { status: 500 })));
        await userEvent.click(screen.getByRole('button', { name: '2 dead' }));
        dialog = within(await screen.findByRole('dialog'));
        expect(await dialog.findByText('Nope')).toBeInTheDocument();
    });

    it('Delete asks first and deletes only on confirm', async () => {
        const calls = renderStreaming([sink()]);
        await rowAction(await findRow('SIEM'), 'Delete');
        let dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText('Delete SIEM? Events still waiting for it are dropped. They stay in the audit log.')).toBeInTheDocument();
        await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(calls.deleted).toEqual([]);
        await rowAction(await findRow('SIEM'), 'Delete');
        dialog = within(await screen.findByRole('dialog'));
        await userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(calls.deleted).toEqual(['s1']));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    describe('turning a sink on and off (W8 final fix I1)', () => {
        const OFF = sink({ enabled: false, health: 'off' });

        it('Turn off sends {enabled:false} directly; a refusal shows under the table', async () => {
            const calls = renderStreaming([sink()]);
            server.use(
                http.patch(`${BASE}/admin/log-sinks/:id`, async ({ request, params }) => {
                    calls.patched.push({ id: String(params['id']), body: await request.json() });
                    return HttpResponse.json({ error: 'The audit log is busy; try again in a moment' }, { status: 409 });
                }),
            );
            await rowAction(await findRow('SIEM'), 'Turn off');
            await waitFor(() => expect(calls.patched).toEqual([{ id: 's1', body: { enabled: false } }]));
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(await screen.findByText('The audit log is busy; try again in a moment')).toBeInTheDocument();
        });

        it('Turn on opens "Turn on sink"; Now sends enabled:true and no backfill', async () => {
            const calls = renderStreaming([OFF]);
            const dialog = await openDialog('Turn on SIEM');
            expect(screen.getByRole('dialog', { name: 'Turn on sink' })).toBeInTheDocument();
            expect(dialog.getByText('Pick a date to also send the events from while it was off.')).toBeInTheDocument();
            await userEvent.click(dialog.getByRole('button', { name: 'Turn on' }));
            await waitFor(() =>
                expect(calls.patched).toEqual([
                    { id: 's1', body: { name: 'SIEM', ca_pem: null, url: 'https://siem.corp/in', enabled: true } },
                ]),
            );
        });

        it('Turn on with a date sends enabled:true and backfill_from', async () => {
            const calls = renderStreaming([OFF]);
            const dialog = await openDialog('Turn on SIEM');
            await userEvent.click(dialog.getByLabelText('A date and time'));
            fireEvent.change(dialog.getByLabelText(/^Events from/), { target: { value: '2026-03-01T09:30' } });
            await userEvent.click(dialog.getByRole('button', { name: 'Turn on' }));
            await waitFor(() =>
                expect(calls.patched[0]?.body).toMatchObject({
                    enabled: true,
                    backfill_from: new Date('2026-03-01T09:30').toISOString(),
                }),
            );
        });

        it('Edit on an off sink: Now saves without enabled; a date turns it on', async () => {
            const calls = renderStreaming([OFF]);
            let dialog = await openDialog('Edit SIEM');
            expect(
                dialog.getByText('This sink is off. Picking a date turns it on and sends the events from that date.'),
            ).toBeInTheDocument();
            await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(calls.patched).toHaveLength(1));
            expect(calls.patched[0]?.body).not.toHaveProperty('enabled');
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

            dialog = await openDialog('Edit SIEM');
            await userEvent.click(dialog.getByLabelText('A date and time'));
            fireEvent.change(dialog.getByLabelText(/^Events from/), { target: { value: '2026-03-01T09:30' } });
            await userEvent.click(dialog.getByRole('button', { name: 'Turn on' }));
            await waitFor(() =>
                expect(calls.patched[1]?.body).toMatchObject({
                    enabled: true,
                    backfill_from: new Date('2026-03-01T09:30').toISOString(),
                }),
            );
        });

        it('Edit on an enabled sink with a date sends backfill_from without enabled', async () => {
            const calls = renderStreaming([sink()]);
            const dialog = await openDialog('Edit SIEM');
            await userEvent.click(dialog.getByLabelText('A date and time'));
            fireEvent.change(dialog.getByLabelText(/^Events from/), { target: { value: '2026-03-01T09:30' } });
            await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
            await waitFor(() =>
                expect(calls.patched[0]?.body).toMatchObject({ backfill_from: new Date('2026-03-01T09:30').toISOString() }),
            );
            expect(calls.patched[0]?.body).not.toHaveProperty('enabled');
        });
    });
});
