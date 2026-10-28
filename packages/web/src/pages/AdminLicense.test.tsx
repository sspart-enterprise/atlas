import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ILicenseDetail, ILicenseStatus } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminLicense } from './AdminLicense.js';

const BASE = 'http://localhost:3000/api';

const UNLICENSED: ILicenseDetail = {
    state: 'unlicensed',
    error: null,
    license_id: null,
    customer_name: null,
    org_name: null,
    tier: null,
    seats: 1,
    seats_used: 1,
    features: [],
    issued_at: null,
    mode: null,
    install_id: 'install-1',
    last_check_in_at: null,
    last_check_in_error: null,
};

function status(detail: Partial<ILicenseDetail> | null): ILicenseStatus {
    return {
        banner: null,
        read_only: false,
        expires_at: detail?.license_id ? '2027-01-31T00:00:00.000Z' : null,
        grace_ends_at: detail?.license_id ? '2027-02-14T00:00:00.000Z' : null,
        detail: detail ? { ...UNLICENSED, ...detail } : null,
    };
}

function renderPage(s: ILicenseStatus, org_role: 'admin' | 'member' = 'admin') {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role }))),
        http.get(`${BASE}/license`, () => HttpResponse.json(s))
    );
    return renderWithProviders(<AdminLicense />, { initialEntries: ['/admin/license'] });
}

describe('AdminLicense', () => {
    it('explains an unlicensed install and shows seats and the install id', async () => {
        renderPage(status({}));
        expect(await screen.findByText(/No license installed\. People who already have an account/)).toBeInTheDocument();
        expect(screen.getByText('1 of 1')).toBeInTheDocument();
        expect(screen.getByText('install-1')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Export usage report' }).getAttribute('href')).toMatch(
            /\/api\/admin\/license\/usage-report$/
        );
    });

    it('shows an installed licence', async () => {
        renderPage(
            status({
                state: 'valid',
                license_id: 'lic-42',
                customer_name: 'Acme',
                tier: 'enterprise',
                seats: 25,
                seats_used: 7,
                mode: 'online',
                issued_at: '2026-01-01T00:00:00.000Z',
                last_check_in_error: 'portal answered 503',
            })
        );
        expect(await screen.findByText('lic-42')).toBeInTheDocument();
        expect(screen.getByText('7 of 25')).toBeInTheDocument();
        expect(screen.getByText('Active')).toBeInTheDocument();
        expect(screen.getByText('Failed: portal answered 503')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Replace license' })).toBeInTheDocument();
    });

    it('explains a stored licence that is not valid', async () => {
        renderPage(status({ state: 'invalid', error: 'signature does not match' }));
        expect(await screen.findByText(/The stored license is not valid \(signature does not match\)/)).toBeInTheDocument();
        expect(screen.getByText('License not valid')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Upload license' })).toBeInTheDocument();
    });

    it('shows an offline licence with blank optional fields and no check-in row', async () => {
        renderPage(
            status({ state: 'grace', license_id: 'lic-off', customer_name: null, tier: null, mode: 'offline', install_id: null })
        );
        expect(await screen.findByText('lic-off')).toBeInTheDocument();
        expect(screen.getByText('Offline')).toBeInTheDocument();
        expect(screen.getByText('Expired, in grace period')).toBeInTheDocument();
        expect(screen.queryByText('Last check-in')).not.toBeInTheDocument();
    });

    it.each([
        [{ last_check_in_at: null }, 'Not yet'],
        [{ last_check_in_at: '2026-10-01T00:00:00.000Z' }, /2026/],
    ] as const)('shows the last online check-in (%o)', async (over, copy) => {
        renderPage(status({ state: 'expiring', license_id: 'lic-on', mode: 'online', ...over }));
        expect(await screen.findByText('Last check-in')).toBeInTheDocument();
        expect(screen.getByText('Expiring soon')).toBeInTheDocument();
        const row = screen.getByText('Last check-in').parentElement as HTMLElement;
        expect(row).toHaveTextContent(copy);
    });

    it('uploads a pasted key and shows the server error for a bad one', async () => {
        const sent: string[] = [];
        server.use(
            http.put(`${BASE}/admin/license`, async ({ request }) => {
                const { license } = (await request.json()) as { license: string };
                sent.push(license);
                if (license === 'bad') {
                    return HttpResponse.json(
                        { error: 'License is not valid: signature does not match', kind: 'validation_error' },
                        { status: 400 }
                    );
                }
                return HttpResponse.json(status({ state: 'valid', license_id: 'lic-new', seats: 5 }));
            })
        );
        renderPage(status({}));
        const user = userEvent.setup();
        const field = await screen.findByLabelText(/license key/i);
        expect(screen.getByRole('button', { name: 'Install license' })).toBeDisabled();
        await user.type(field, 'bad');
        await user.click(screen.getByRole('button', { name: 'Install license' }));
        expect(await screen.findByText(/License is not valid/)).toBeInTheDocument();
        await user.clear(field);
        await user.type(field, 'good.token');
        await user.click(screen.getByRole('button', { name: 'Install license' }));
        expect(await screen.findByText('License installed.')).toBeInTheDocument();
        expect(await screen.findByText('lic-new')).toBeInTheDocument();
        expect(sent).toEqual(['bad', 'good.token']);
    });

    it('is not there for members', async () => {
        renderPage(status(null), 'member');
        expect(await screen.findByText('Page not found')).toBeInTheDocument();
        expect(screen.queryByText('Install license')).toBeNull();
    });
});
