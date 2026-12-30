// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IRunner, IRunnerCapabilities } from '@atlas/shared';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeProject, makeUser } from '../../test-utils/factories.js';
import { RequiredToolsCard } from './RequiredToolsCard.js';

const BASE = 'http://localhost:3000/api';

const CAPS: IRunnerCapabilities = {
    claude: true, copilot: false, ollama: false, codex: false, gemini: false, opencode: false, gh: true, glab: false, git: true,
    versions: {}, logged_in: { gh: true, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null },
    simulated: false, arch: 'x64', tools: {}, env_keys: [], env_file: '', probed_at: '', git_identities: [],
};

function runner(id: string, name: string, tools: Record<string, string> | null, over: Partial<IRunner> = {}): IRunner {
    return {
        id, user_id: 'u-me', user_display_name: 'Me', labels: [], name, hostname: null, os: 'linux', version: '0.6.0',
        capabilities: tools ? { ...CAPS, tools } : null, workspace_path: '/w', max_parallel_jobs: 1, status: 'online',
        last_seen_at: null, revoked_at: null, created_at: '', live_jobs: [], ...over,
    };
}

function mount(role: 'admin' | 'member', required: string[], runners: IRunner[] = []) {
    const patched: unknown[] = [];
    let saved = required;
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ id: 'u-me', org_role: 'member' }))),
        http.get(`${BASE}/projects/p1/members`, () => HttpResponse.json([{ user_id: 'u-me', role }])),
        http.get(`${BASE}/projects/p1`, () => HttpResponse.json(makeProject({ id: 'p1', required_tools: saved }))),
        http.get(`${BASE}/runners`, () => HttpResponse.json(runners)),
        http.patch(`${BASE}/projects/p1`, async ({ request }) => {
            const body = (await request.json()) as { required_tools: string[] };
            patched.push(body);
            saved = body.required_tools;
            return HttpResponse.json(makeProject({ id: 'p1', required_tools: saved }));
        })
    );
    renderWithProviders(<RequiredToolsCard projectId="p1" />);
    return patched;
}

describe('RequiredToolsCard (W11 Task 11)', () => {
    it('saves required_tools through PATCH /api/projects/:id', async () => {
        const patched = mount('admin', []);
        const field = await screen.findByLabelText('Required tools');
        const save = screen.getByRole('button', { name: 'Save' });
        expect(save).toBeDisabled();
        await userEvent.type(field, ' Java {Enter}');
        await userEvent.type(field, 'make{Enter}');
        expect(save).toBeEnabled();
        await userEvent.click(save);
        await waitFor(() => expect(patched).toEqual([{ required_tools: ['java', 'make'] }]));
    });

    it('a bad name shows the rule and disables Save', async () => {
        mount('admin', []);
        await userEvent.type(await screen.findByLabelText('Required tools'), 'bad name!{Enter}');
        expect(screen.getByText('bad name!: Lowercase letters, digits and . _ + - (up to 40 characters).')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('a refused save shows the API error', async () => {
        mount('admin', []);
        server.use(http.patch(`${BASE}/projects/p1`, () => HttpResponse.json({ error: 'Too many tools' }, { status: 400 })));
        await userEvent.type(await screen.findByLabelText('Required tools'), 'java{Enter}');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(await screen.findByText('Too many tools')).toBeInTheDocument();
    });

    it('is hidden for a member who is not a project admin', async () => {
        mount('member', ['java']);
        await waitFor(() => expect(screen.queryByText('Required tools')).toBeNull());
        // Give the members query time to land, then check it stays hidden.
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByRole('region', { name: 'Required tools' })).toBeNull();
        expect(screen.queryByLabelText('Required tools')).toBeNull();
    });

    it('lists my runners as has all / missing, linking to each runner page (own keys only)', async () => {
        mount('admin', ['java', 'constructor'], [
            runner('r-1', 'laptop', { java: '', constructor: 'x' }),
            runner('r-2', 'desk', { java: 'openjdk 21' }),
            runner('r-3', 'bare', null),
            runner('r-4', 'gone', {}, { revoked_at: '2026-01-01T00:00:00.000Z' }),
        ]);
        const list = within(await screen.findByRole('list', { name: 'My runners' }));
        const items = list.getAllByRole('listitem').map((li) => li.textContent);
        expect(items).toEqual(['laptop: has all', 'desk: missing constructor', 'bare: missing java, constructor']);
        expect(list.getByRole('link', { name: 'laptop' })).toHaveAttribute('href', '/runners/r-1');
    });
});
