// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IGitIdentityChoices } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { GitIdentityCard } from './GitIdentityCard.js';

const BASE = 'http://localhost:3000/api';
const BOT = { name: 'acme-bot', type: 'app' };

function mount(choices: IGitIdentityChoices, projectId?: string, identities: unknown[] = [BOT, { name: 'ada', type: 'gh' }]) {
    const sent: unknown[] = [];
    server.use(
        http.get(`${BASE}/me/git-identities`, () => HttpResponse.json(choices)),
        http.get(`${BASE}/runners`, () => HttpResponse.json([{ id: 'r1', name: 'laptop', revoked_at: null, capabilities: { git_identities: identities } }])),
        http.put(`${BASE}/me/git-identities`, async ({ request }) => {
            sent.push(['default', await request.json()]);
            return new HttpResponse(null, { status: 204 });
        }),
        http.put(`${BASE}/me/git-identities/:id`, async ({ request, params }) => {
            sent.push([params['id'], await request.json()]);
            return new HttpResponse(null, { status: 204 });
        }),
        http.delete(`${BASE}/me/git-identities/:id`, ({ params }) => {
            sent.push([params['id'], 'cleared']);
            return new HttpResponse(null, { status: 204 });
        }),
    );
    renderWithProviders(<GitIdentityCard {...(projectId ? { projectId } : {})} />);
    return sent;
}

async function pick(option: string) {
    await userEvent.click(await screen.findByRole('combobox', { name: /Work as/ }));
    await userEvent.click(await screen.findByRole('option', { name: option }));
}

describe('GitIdentityCard', () => {
    it('sets my default from the identities my runners have', async () => {
        const sent = mount({ default: null, projects: {} });
        await pick('acme-bot (bot on laptop)');
        await waitFor(() => expect(sent).toEqual([['default', { identity: 'acme-bot' }]]));
        expect(screen.queryByRole('option', { name: /My default/ })).toBeNull();
    });

    it('in a project: the machine\'s own login, or back to my default', async () => {
        const sent = mount({ default: 'acme-bot', projects: { p1: 'ada' } }, 'p1');
        await pick("The machine's own login");
        await waitFor(() => expect(sent).toEqual([['p1', { identity: null }]]));
        await pick('My default (acme-bot)');
        await waitFor(() => expect(sent[1]).toEqual(['p1', 'cleared']));
    });

    it('warns when no runner of mine has the chosen one, and says how to add it', async () => {
        mount({ default: 'acme-bot', projects: {} }, 'p1', []);
        expect(await screen.findByText(/None of your runners has “acme-bot”/)).toBeInTheDocument();
        expect(screen.getByText(/atlas-runner identity add/)).toBeInTheDocument();
    });
});
