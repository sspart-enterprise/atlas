// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IAuditEntry } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminAudit } from './AdminAudit.js';

const BASE = 'http://localhost:3000/api';

const ME = makeUser({ id: 'u-admin', org_role: 'admin', display_name: 'Ada Admin' });

function entry(over: Partial<IAuditEntry> = {}): IAuditEntry {
    return {
        id: '1',
        user_id: 'u-admin',
        action: 'team.create',
        target_type: 'team',
        target_id: 't1',
        detail: {},
        runner_id: null,
        ip: null,
        created_at: '2026-03-01T10:00:00.000Z',
        ...over,
    };
}

/** Serves the audit log and records each request's query string. */
function renderAudit({
    role = 'admin',
    pages = [{ entries: [] as IAuditEntry[], next_before: null as string | null }],
}: { role?: 'admin' | 'member'; pages?: { entries: IAuditEntry[]; next_before: string | null }[] } = {}) {
    const requests: URLSearchParams[] = [];
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json({ ...ME, org_role: role })),
        http.get(`${BASE}/admin/users`, () => HttpResponse.json([ME])),
        http.get(`${BASE}/admin/log-sinks`, () => HttpResponse.json([])),
        http.get(`${BASE}/admin/audit`, ({ request }) => {
            const qs = new URL(request.url).searchParams;
            requests.push(qs);
            return HttpResponse.json(qs.get('before') ? pages[1] : pages[0]);
        }),
    );
    renderWithProviders(<AdminAudit />, { initialEntries: ['/admin/audit'] });
    return requests;
}

const iso = (local: string) => new Date(local).toISOString();

async function openDownloadMenu() {
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    return within(await screen.findByRole('menu'));
}

describe('AdminAudit', () => {
    it('is Not found for a member', async () => {
        renderAudit({ role: 'member' });
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
    });

    // W8 Task 3 (74f9b8ad): Export CSV became a Download menu with CSV and NDJSON.
    it('Download offers CSV and JSON (NDJSON) carrying the chosen action', async () => {
        renderAudit();
        expect(await screen.findByText('No audit entries.')).toBeInTheDocument();
        let menu = await openDownloadMenu();
        expect(menu.getByRole('menuitem', { name: 'CSV' }).getAttribute('href')).toMatch(/\/admin\/audit\?format=csv$/);
        expect(menu.getByRole('menuitem', { name: 'JSON (NDJSON)' }).getAttribute('href')).toMatch(
            /\/admin\/audit\?format=json$/,
        );
        await userEvent.click(menu.getByRole('menuitem', { name: 'CSV' }));
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

        await userEvent.click(screen.getByLabelText('Action'));
        await userEvent.click(await screen.findByRole('option', { name: 'workflow.start' }));
        menu = await openDownloadMenu();
        expect(menu.getByRole('menuitem', { name: 'CSV' }).getAttribute('href')).toMatch(/format=csv&action=workflow\.start$/);
        await userEvent.click(menu.getByRole('menuitem', { name: 'JSON (NDJSON)' }));
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    });

    it('the Action filter lists the W8 actions', async () => {
        renderAudit();
        await userEvent.click(await screen.findByLabelText('Action'));
        for (const a of ['audit.export', 'log_sink.create', 'log_sink.update', 'log_sink.delete', 'log_sink.test']) {
            expect(await screen.findByRole('option', { name: a })).toBeInTheDocument();
        }
    });

    it('From and To are local whole days: the request and both downloads carry the same instants', async () => {
        const requests = renderAudit();
        await screen.findByText('No audit entries.');
        fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-03-01' } });
        fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-02' } });
        const from = iso('2026-03-01T00:00:00');
        const to = iso('2026-03-03T00:00:00');
        await waitFor(() => expect(requests.at(-1)?.get('to')).toBe(to));
        expect(requests.at(-1)?.get('from')).toBe(from);
        const menu = await openDownloadMenu();
        for (const [name, format] of [
            ['CSV', 'csv'],
            ['JSON (NDJSON)', 'json'],
        ] as const) {
            const href = new URL(menu.getByRole('menuitem', { name }).getAttribute('href')!, 'http://x');
            expect(Object.fromEntries(href.searchParams)).toEqual({ format, from, to });
        }
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    });

    it('one day is 24 hours from local midnight', async () => {
        const requests = renderAudit();
        await screen.findByText('No audit entries.');
        fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-03-01' } });
        fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-01' } });
        await waitFor(() => expect(requests.at(-1)?.get('to')).toBeTruthy());
        const from = new Date(requests.at(-1)!.get('from')!);
        const to = new Date(requests.at(-1)!.get('to')!);
        expect(to.getTime() - from.getTime()).toBe(24 * 3600_000);
        expect(from.getHours()).toBe(0);
    });

    it('M6: To before From is refused in the field, sends nothing, and disables Download until fixed', async () => {
        const requests = renderAudit();
        await screen.findByText('No audit entries.');
        fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-03-05' } });
        await waitFor(() => expect(requests.at(-1)?.get('from')).toBe(iso('2026-03-05T00:00:00')));
        const before = requests.length;
        fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-01' } });
        expect(await screen.findByText('To is before From')).toBeInTheDocument();
        expect(screen.getByLabelText('To')).toHaveAttribute('aria-invalid', 'true');
        expect(screen.getByRole('alert')).toHaveTextContent('Pick a To date on or after the From date.');
        expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
        expect(requests.slice(before).some((q) => q.get('to') === iso('2026-03-02T00:00:00'))).toBe(false);

        fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-06' } });
        await waitFor(() => expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled());
        expect(screen.queryByText('To is before From')).toBeNull();
        expect(screen.queryByText('Pick a To date on or after the From date.')).toBeNull();
    });

    it('a query error renders its message instead of a spinner', async () => {
        renderAudit();
        server.use(
            http.get(`${BASE}/admin/audit`, () => HttpResponse.json({ error: 'Audit log unavailable' }, { status: 500 })),
        );
        fireEvent.change(await screen.findByLabelText('From'), { target: { value: '2026-03-01' } });
        expect(await screen.findByRole('alert')).toHaveTextContent('Audit log unavailable');
        expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
    });

    it('a filtered empty log offers Clear filters, which resets action, From and To', async () => {
        const requests = renderAudit();
        await screen.findByText('No audit entries.');
        await userEvent.click(screen.getByLabelText('Action'));
        await userEvent.click(await screen.findByRole('option', { name: 'auth.login' }));
        fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-03-01' } });
        fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-02' } });
        expect(await screen.findByText('No audit entries match')).toBeInTheDocument();
        expect(screen.getByText('Change the filters or the date range.')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
        expect(await screen.findByText('No audit entries.')).toBeInTheDocument();
        expect(screen.getByLabelText('From')).toHaveValue('');
        expect(screen.getByLabelText('To')).toHaveValue('');
        expect(Object.fromEntries(requests.at(-1)!)).toEqual({});
    });

    it('lists entries with who, target and detail, and loads the next page', async () => {
        const requests = renderAudit({
            pages: [
                {
                    entries: [
                        entry({ detail: { name: 'Eng' } }),
                        entry({ id: '2', user_id: null, action: 'auth.login_failed', target_type: null, target_id: null }),
                        entry({ id: '3', user_id: 'u-gone', target_id: null }),
                    ],
                    next_before: 'cursor-1',
                },
                { entries: [entry({ id: '4', action: 'log_sink.test' })], next_before: null },
            ],
        });
        const table = within(await screen.findByRole('table', { name: 'Audit log' }));
        const rows = table.getAllByRole('row').slice(1);
        expect(rows[0]).toHaveTextContent('Ada Admin');
        expect(rows[0]).toHaveTextContent('team t1');
        expect(rows[0]).toHaveTextContent('{"name":"Eng"}');
        expect(rows[1]).toHaveTextContent('System');
        expect(rows[2]).toHaveTextContent('u-gone');
        await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
        expect(await table.findByText('log_sink.test')).toBeInTheDocument();
        expect(requests.at(-1)?.get('before')).toBe('cursor-1');
        expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    });
});
