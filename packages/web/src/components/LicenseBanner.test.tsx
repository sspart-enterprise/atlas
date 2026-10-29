import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ILicenseStatus } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { LicenseBanner } from './LicenseBanner.js';

const BASE = 'http://localhost:3000/api';

function renderBanner(status: Partial<ILicenseStatus>, org_role: 'admin' | 'member' = 'admin') {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role }))),
        http.get(`${BASE}/license`, () =>
            HttpResponse.json({
                banner: null,
                read_only: false,
                expires_at: '2027-01-31T00:00:00.000Z',
                grace_ends_at: '2027-02-14T00:00:00.000Z',
                detail: null,
                ...status,
            })
        )
    );
    return renderWithProviders(<LicenseBanner />);
}

describe('LicenseBanner', () => {
    it('renders nothing without a banner', async () => {
        const { container } = renderBanner({ banner: null });
        await new Promise((r) => setTimeout(r, 50));
        expect(container).toBeEmptyDOMElement();
    });

    it('warns an admin before expiry and links to Admin → License', async () => {
        renderBanner({ banner: 'expiring' });
        expect(await screen.findByText(/Your Atlas license expires on/)).toBeInTheDocument();
        expect(await screen.findByRole('link', { name: 'Upload license' })).toHaveAttribute('href', '/admin/license');
    });

    it('tells a member about the grace period without an upload action', async () => {
        renderBanner({ banner: 'grace' }, 'member');
        expect(await screen.findByText(/becomes read-only on/)).toBeInTheDocument();
        expect(screen.getByText(/Contact your Atlas admin/)).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Upload license' })).toBeNull();
    });

    it('says read-only once grace is over', async () => {
        renderBanner({ banner: 'read_only', read_only: true }, 'member');
        expect(await screen.findByText(/License expired: read-only/)).toBeInTheDocument();
    });
});
