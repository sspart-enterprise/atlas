// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IAssistantDigest, IAssistantUsageRow } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { AssistantPrefsSection } from './AssistantPrefsSection.js';
import { SlackAppSection } from './SlackAppSection.js';
import { TeamsAppSection } from './TeamsAppSection.js';
import { UsageSection } from './UsageSection.js';

// ADR 0052 — the admin's usage and Slack sections, and a person's digest and memory.

const BASE = 'http://localhost:3000/api';
const render = (ui: React.ReactNode) =>
    renderWithProviders(
        <>
            {ui}
            <SspartToaster />
        </>
    );

describe('UsageSection', () => {
    const row = (over: Partial<IAssistantUsageRow>): IAssistantUsageRow => ({
        user_id: 'u1',
        name: 'Ada',
        day: '2026-11-20',
        input_tokens: 1000,
        output_tokens: 500,
        cost_usd: 0.25,
        ...over,
    });

    it('adds up each person, shows the busiest day against the cap, and an unknown cost as a dash', async () => {
        server.use(
            http.get(`${BASE}/admin/assistant/usage`, ({ request }) =>
                HttpResponse.json(
                    new URL(request.url).searchParams.get('days') === '7'
                        ? []
                        : [
                              row({}),
                              row({ day: '2026-11-21', input_tokens: 3000, output_tokens: 1000, cost_usd: 0.5 }),
                              row({ user_id: 'u2', name: 'Bo', cost_usd: null }),
                          ]
                )
            )
        );
        render(<UsageSection dailyLimit={8000} />);
        const table = await screen.findByRole('table', { name: 'Usage by person' });
        expect(table).toHaveTextContent('Ada5,5004,000 (50% of the cap)$0.75');
        expect(table).toHaveTextContent('Bo1,5001,500 (19% of the cap)—');
        await userEvent.click(screen.getByRole('combobox', { name: 'Period' }));
        await userEvent.click(await screen.findByRole('option', { name: '7 days' }));
        expect(await screen.findByText('No assistant use in this period.')).toBeInTheDocument();
    });

    it('leaves out the cap share when there is no cap', async () => {
        server.use(http.get(`${BASE}/admin/assistant/usage`, () => HttpResponse.json([row({})])));
        render(<UsageSection dailyLimit={null} />);
        const table = await screen.findByRole('table', { name: 'Usage by person' });
        expect(table).not.toHaveTextContent('of the cap');
    });
});

describe('SlackAppSection', () => {
    it('saves both tokens, then disconnects', async () => {
        let configured = false;
        const sent: unknown[] = [];
        server.use(
            http.get(`${BASE}/admin/assistant/slack`, () => HttpResponse.json({ configured, team_name: configured ? 'Acme' : null })),
            http.put(`${BASE}/admin/assistant/slack`, async ({ request }) => {
                sent.push(await request.json());
                configured = true;
                return HttpResponse.json({ configured: true, team_name: 'Acme' });
            }),
            http.delete(`${BASE}/admin/assistant/slack`, () => {
                configured = false;
                return new HttpResponse(null, { status: 204 });
            })
        );
        render(<SlackAppSection />);
        expect(await screen.findByText(/Create a Slack app from the manifest/)).toBeInTheDocument();
        const save = screen.getByRole('button', { name: 'Save Slack app' });
        await userEvent.type(screen.getByLabelText('Bot token'), 'xoxb-1');
        expect(save).toBeDisabled();
        await userEvent.type(screen.getByLabelText('App-level token'), 'xapp-1');
        await userEvent.click(save);
        expect(await screen.findByText('Slack app saved')).toBeInTheDocument();
        expect(sent).toEqual([{ bot_token: 'xoxb-1', app_token: 'xapp-1' }]);
        expect(await screen.findByText(/Connected to Acme/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        expect(await screen.findByText('Slack disconnected')).toBeInTheDocument();
    });

    it('shows Slack’s refusal and copies the manifest', async () => {
        const writeText = vi.fn(async () => undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        server.use(
            http.get(`${BASE}/admin/assistant/slack`, () => HttpResponse.json({ configured: false, team_name: null })),
            http.put(`${BASE}/admin/assistant/slack`, () => HttpResponse.json({ error: 'Slack refused the bot token: invalid_auth', kind: 'validation_error' }, { status: 400 }))
        );
        render(<SlackAppSection />);
        await userEvent.type(await screen.findByLabelText('Bot token'), 'xoxb-1');
        await userEvent.type(screen.getByLabelText('App-level token'), 'xapp-1');
        await userEvent.click(screen.getByRole('button', { name: 'Save Slack app' }));
        expect(await screen.findByText(/Slack refused the bot token/)).toBeInTheDocument();
        expect((screen.getByLabelText('Slack app manifest') as HTMLTextAreaElement).value).toContain('"socket_mode_enabled": true');
        await userEvent.click(screen.getByRole('button', { name: 'Copy manifest' }));
        expect(writeText).toHaveBeenCalledWith(expect.stringContaining('users:read.email'));
        expect(await screen.findByText('Manifest copied')).toBeInTheDocument();
    });
});

describe('AssistantPrefsSection', () => {
    function setup(configured = true) {
        let digest: IAssistantDigest = { enabled: false, time_of_day: '08:00' };
        let memory = '- Works in Billing';
        const digests: IAssistantDigest[] = [];
        server.use(
            http.get(`${BASE}/admin/assistant`, () => HttpResponse.json({ configured, provider: 'anthropic', model: 'm', daily_token_limit: null })),
            http.get(`${BASE}/me/assistant-digest`, () => HttpResponse.json(digest)),
            http.put(`${BASE}/me/assistant-digest`, async ({ request }) => {
                digest = (await request.json()) as IAssistantDigest;
                digests.push(digest);
                return HttpResponse.json(digest);
            }),
            http.get(`${BASE}/me/assistant-memory`, () => HttpResponse.json({ body_md: memory, updated_at: null })),
            http.put(`${BASE}/me/assistant-memory`, async ({ request }) => {
                memory = ((await request.json()) as { body_md: string }).body_md;
                return HttpResponse.json({ body_md: memory, updated_at: '2026-11-21T00:00:00.000Z' });
            })
        );
        render(<AssistantPrefsSection />);
        return { digests, memory: () => memory };
    }

    it('is hidden until the assistant is set up', async () => {
        setup(false);
        await waitFor(() => expect(screen.queryByText('Atlas Assistant')).not.toBeInTheDocument());
    });

    it('turns the digest on and moves it', async () => {
        const { digests } = setup();
        const toggle = await screen.findByRole('switch', { name: 'Morning digest' });
        await waitFor(() => expect(toggle).toBeEnabled());
        await userEvent.click(toggle);
        await waitFor(() => expect(digests).toEqual([{ enabled: true, time_of_day: '08:00' }]));
        const time = screen.getByLabelText('Digest time');
        await userEvent.clear(time);
        await userEvent.type(time, '07:30');
        await userEvent.tab();
        await waitFor(() => expect(digests.at(-1)).toEqual({ enabled: true, time_of_day: '07:30' }));
    });

    it('edits and clears the memory', async () => {
        const { memory } = setup();
        const box = await screen.findByLabelText('What the assistant remembers about you');
        await waitFor(() => expect(box).toHaveValue('- Works in Billing'));
        const save = screen.getByRole('button', { name: 'Save' });
        expect(save).toBeDisabled();
        await userEvent.type(box, '\n- Likes tea');
        await userEvent.click(save);
        expect(await screen.findByText('Memory saved')).toBeInTheDocument();
        expect(memory()).toBe('- Works in Billing\n- Likes tea');
        await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
        expect(await screen.findByText('Memory cleared')).toBeInTheDocument();
        expect(memory()).toBe('');
    });
});

describe('TeamsAppSection', () => {
    const APP = '11111111-2222-4333-8444-555555555555';
    const TENANT = '99999999-8888-4777-9666-555555555555';

    it('shows the messaging endpoint, saves the bot, then disconnects', async () => {
        let configured = false;
        const sent: unknown[] = [];
        server.use(
            http.get(`${BASE}/admin/assistant/teams`, () =>
                HttpResponse.json({ configured, app_id: configured ? APP : null, tenant_id: configured ? TENANT : null, messaging_endpoint: 'https://atlas.acme.com/api/teams/messages' })
            ),
            http.put(`${BASE}/admin/assistant/teams`, async ({ request }) => {
                sent.push(await request.json());
                configured = true;
                return HttpResponse.json({ configured: true, app_id: APP, tenant_id: TENANT, messaging_endpoint: 'https://atlas.acme.com/api/teams/messages' });
            }),
            http.delete(`${BASE}/admin/assistant/teams`, () => {
                configured = false;
                return new HttpResponse(null, { status: 204 });
            })
        );
        render(<TeamsAppSection />);
        await waitFor(() => expect(screen.getByLabelText('Messaging endpoint')).toHaveValue('https://atlas.acme.com/api/teams/messages'));
        expect(screen.queryByText(/public HTTPS/)).not.toBeInTheDocument();
        const save = screen.getByRole('button', { name: 'Save Teams bot' });
        await userEvent.type(screen.getByLabelText('Microsoft App ID'), 'not-a-guid');
        await userEvent.type(screen.getByLabelText('Client secret'), 'shh');
        await userEvent.type(screen.getByLabelText('Tenant ID'), TENANT);
        expect(save).toBeDisabled();
        await userEvent.clear(screen.getByLabelText('Microsoft App ID'));
        await userEvent.type(screen.getByLabelText('Microsoft App ID'), APP);
        await userEvent.click(save);
        expect(await screen.findByText('Teams bot saved')).toBeInTheDocument();
        expect(sent).toEqual([{ app_id: APP, app_password: 'shh', tenant_id: TENANT }]);
        expect(await screen.findByText(/Connected \(app 11111111/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        expect(await screen.findByText('Teams disconnected')).toBeInTheDocument();
    });

    it('warns when Atlas is not on HTTPS and shows Microsoft’s refusal', async () => {
        server.use(
            http.get(`${BASE}/admin/assistant/teams`, () => HttpResponse.json({ configured: false, app_id: null, tenant_id: null, messaging_endpoint: 'http://localhost:4000/api/teams/messages' })),
            http.put(`${BASE}/admin/assistant/teams`, () => HttpResponse.json({ error: 'Microsoft sign-in failed (401): bad secret', kind: 'validation_error' }, { status: 400 }))
        );
        render(<TeamsAppSection />);
        expect(await screen.findByText(/Teams can only reach Atlas over public HTTPS/)).toBeInTheDocument();
        await userEvent.type(screen.getByLabelText('Microsoft App ID'), APP);
        await userEvent.type(screen.getByLabelText('Client secret'), 'bad');
        await userEvent.type(screen.getByLabelText('Tenant ID'), TENANT);
        await userEvent.click(screen.getByRole('button', { name: 'Save Teams bot' }));
        expect(await screen.findByText(/Microsoft sign-in failed/)).toBeInTheDocument();
    });
});
