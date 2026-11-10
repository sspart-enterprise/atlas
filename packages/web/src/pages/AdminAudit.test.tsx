import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminAudit } from './AdminAudit.js';

const BASE = 'http://localhost:3000/api';

describe('AdminAudit export', () => {
    it('links Export CSV to the log, carrying the chosen action', async () => {
        const me = makeUser({ org_role: 'admin' });
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(me)),
            http.get(`${BASE}/admin/users`, () => HttpResponse.json([me])),
            http.get(`${BASE}/admin/audit`, () => HttpResponse.json({ entries: [], next_before: null })),
        );
        renderWithProviders(<AdminAudit />, { initialEntries: ['/admin/audit'] });
        const link = await screen.findByRole('link', { name: /Export CSV/ });
        expect(link.getAttribute('href')).toMatch(/\/admin\/audit\?format=csv$/);
        await userEvent.click(screen.getByLabelText('Action'));
        await userEvent.click(await screen.findByRole('option', { name: 'workflow.start' }));
        expect(screen.getByRole('link', { name: /Export CSV/ }).getAttribute('href')).toMatch(/format=csv&action=workflow\.start$/);
    });
});
