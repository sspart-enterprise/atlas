// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IConfigRepo, ICredential } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminConfigRepo } from './AdminConfigRepo.js';

const BASE = 'http://localhost:3000/api';

const saved: IConfigRepo = {
    repo_url: 'https://github.com/acme/atlas-config.git',
    credential_id: 'cred-1',
    branch: 'main',
    interval_minutes: 60,
    last_sync_at: '2026-11-29T10:00:00.000Z',
    last_ok: true,
    last_message: 'Backed up as abc1234',
    last_commit: 'abc1234abc1234abc1234abc1234abc1234abc12',
};
const empty: IConfigRepo = { ...saved, repo_url: null, credential_id: null, last_sync_at: null, last_ok: null, last_message: null, last_commit: null };
const credentials = [{ id: 'cred-1', label: 'Config bot' } as ICredential, { id: 'cred-2', label: 'Other bot' } as ICredential];

function renderPage(settings: IConfigRepo = saved, role: 'admin' | 'member' = 'admin') {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role: role }))),
        http.get(`${BASE}/admin/config-repo`, () => HttpResponse.json(settings)),
        http.get(`${BASE}/credentials`, () => HttpResponse.json(credentials))
    );
    return renderWithProviders(
        <>
            <AdminConfigRepo />
            <SspartToaster />
        </>,
        { initialEntries: ['/admin/config-repo'] }
    );
}

describe('AdminConfigRepo', () => {
    it('loads the saved repo, its credential and the last backup', async () => {
        renderPage();
        expect(await screen.findByLabelText(/Repository URL/)).toHaveValue(saved.repo_url);
        expect(screen.getByLabelText(/^Branch/)).toHaveValue('main');
        expect(screen.getByLabelText(/Back up every/)).toHaveValue(60);
        await waitFor(() => expect(screen.getByRole('combobox', { name: /Service credential/ })).toHaveTextContent('Config bot'));
        expect(screen.getByRole('alert')).toHaveTextContent('Backed up as abc1234');
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('a member gets Not found', async () => {
        renderPage(saved, 'member');
        expect(await screen.findByText(/not found/i)).toBeInTheDocument();
        expect(screen.queryByLabelText(/Repository URL/)).not.toBeInTheDocument();
    });

    it('with no repo: no backup or restore buttons, and Save needs a credential once a URL is typed', async () => {
        const sent: unknown[] = [];
        server.use(
            http.put(`${BASE}/admin/config-repo`, async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json({ ...saved });
            })
        );
        renderPage(empty);
        const url = await screen.findByLabelText(/Repository URL/);
        expect(screen.queryByRole('button', { name: 'Back up now' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Restore from repo' })).not.toBeInTheDocument();
        await userEvent.type(url, 'https://github.com/acme/atlas-config.git');
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        await userEvent.click(screen.getByRole('combobox', { name: /Service credential/ }));
        await userEvent.click(await screen.findByRole('option', { name: 'Config bot' }));
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]).toEqual({ repo_url: 'https://github.com/acme/atlas-config.git', credential_id: 'cred-1', branch: 'main', interval_minutes: 60 });
        expect(await screen.findByText('Config repo saved')).toBeInTheDocument();
    });

    it('an interval under 5 minutes cannot be saved, and unsaved edits disable Back up now', async () => {
        renderPage();
        const every = await screen.findByLabelText(/Back up every/);
        await userEvent.clear(every);
        await userEvent.type(every, '2');
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Back up now' })).toBeDisabled();
        expect(screen.getByText('Save first to use these settings.')).toBeInTheDocument();
    });

    it('Back up now shows the outcome, and a failure as a toast', async () => {
        let fail = false;
        server.use(
            http.post(`${BASE}/admin/config-repo/backup`, () =>
                fail
                    ? HttpResponse.json({ error: 'remote: Repository not found.', kind: 'upstream_unavailable' }, { status: 502 })
                    : HttpResponse.json({ ...saved, last_message: 'Backed up as def5678' })
            )
        );
        renderPage();
        await userEvent.click(await screen.findByRole('button', { name: 'Back up now' }));
        expect(await screen.findAllByText('Backed up as def5678')).not.toHaveLength(0);
        fail = true;
        await userEvent.click(screen.getByRole('button', { name: 'Back up now' }));
        expect(await screen.findByText('Backup failed: remote: Repository not found.')).toBeInTheDocument();
    });

    it('Restore asks first, then sends the confirmation and shows the result', async () => {
        const sent: unknown[] = [];
        server.use(
            http.post(`${BASE}/admin/config-repo/restore`, async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json({ message: 'Restored 129 rows from abc1234' });
            })
        );
        renderPage();
        await userEvent.click(await screen.findByRole('button', { name: 'Restore from repo' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('ATLAS_MASTER_KEY');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(sent).toHaveLength(0);

        await userEvent.click(screen.getByRole('button', { name: 'Restore from repo' }));
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore' }));
        await waitFor(() => expect(sent).toEqual([{ confirm: 'RESTORE' }]));
        expect(await screen.findByText('Restored 129 rows from abc1234')).toBeInTheDocument();
    });

    it('a refused restore says why', async () => {
        server.use(
            http.post(`${BASE}/admin/config-repo/restore`, () =>
                HttpResponse.json({ error: 'This backup was sealed under a different ATLAS_MASTER_KEY.', kind: 'validation_error' }, { status: 400 })
            )
        );
        renderPage();
        await userEvent.click(await screen.findByRole('button', { name: 'Restore from repo' }));
        await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore' }));
        expect(await screen.findByText(/Restore failed: This backup was sealed under a different ATLAS_MASTER_KEY/)).toBeInTheDocument();
    });
});
