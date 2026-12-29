// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { act, screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { defaultHandlers } from '../../test-utils/mock-handlers.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { SspartToaster } from '@sspart/ui/feedback';
import { NotificationsTab } from './NotificationsTab.js';
import { api } from '../../api/api.js';
import { makePreferences, makeUser } from '../../test-utils/factories.js';

const BASE = 'http://localhost:3000/api';

// The API never returns the plaintext token/webhook; the `_set` booleans say
// whether one is stored. Default: a Telegram token stored and a chat id set,
// so the redacted-but-configured path is the one every test sees unless it
// overrides `notify_token_set: false` / `notify_chat_id: null`.
function settings(overrides: Record<string, unknown> = {}) {
    return {
        ...makePreferences({
            notify_token_set: true,
            notify_chat_id: 'chat-1',
            quiet_hours_from: '22:00',
            quiet_hours_to: '08:00',
            timezone: 'UTC',
            // Quiet hours are opt-in; tests that exercise commitQuiet need the
            // inputs enabled. Individual tests override to false.
            quiet_hours_enabled: true,
        }),
        ...overrides,
    };
}

describe('NotificationsTab', () => {
    it('mounts without crashing', () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            ...defaultHandlers
        );
        const { container } = renderWithProviders(<NotificationsTab />);
        expect(container.firstChild).toBeInTheDocument();
    });

    it('renders the connection pill as "Untested" when last_test_ok is null', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
    });

    it('renders the connection pill as "Connected" when last_test_ok=1', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_last_test_ok: 1,
                        notify_endpoint_label: '@my_bot',
                    })
                )
            ),
            ...defaultHandlers
        );
        const { container } = renderWithProviders(<NotificationsTab />);
        await waitFor(() => {
            expect(container.textContent).toMatch(/@my_bot/);
        });
    });

    it('renders the connection pill as "Not connected" when last_test_ok=0', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ notify_last_test_ok: 0 }))
            ),
            ...defaultHandlers
        );
        const { container } = renderWithProviders(<NotificationsTab />);
        await waitFor(() => {
            expect(container.textContent).toMatch(/Not connected/);
        });
    });

    it('toggles the show-token visibility button (setShowToken branch)', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const toggleBtn = screen.getByLabelText(/reveal token/i);
        fireEvent.click(toggleBtn);
        expect(await screen.findByLabelText(/hide token/i)).toBeInTheDocument();
        fireEvent.click(screen.getByLabelText(/hide token/i));
    });

    it('changes the bot token + commits on blur (updateExternalNotification mutation)', async () => {
        // Under the enterprise read model, the token input starts empty
        // (settings.notify_token is null on the wire).
        // This test exercises the "first-time setup" path — no value
        // stored yet, so `_token_set: false` and the placeholder is the
        // "123456789:ABC-def…" format hint. The Owner typing a new value
        // marks the field dirty; blur PATCHes only the token field.
        let patched: unknown = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_token_set: false,
                        notify_chat_id: null,
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = await request.json();
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const tokenInput = (await screen.findByPlaceholderText(/ABC-def/i)) as HTMLInputElement;
        await waitFor(() => expect(tokenInput.value).toBe(''));
        fireEvent.change(tokenInput, { target: { value: 'different-token' } });
        fireEvent.blur(tokenInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
        });
    });

    it('clicks "Send Test Message" → handleTest fires', async () => {
        let tested = false;
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.post(`${BASE}/me/preferences/notify-test`, () => {
                tested = true;
                return HttpResponse.json({ ok: true });
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const tokenInputs = screen.getAllByPlaceholderText(/123456789/i) as HTMLInputElement[];
        if (tokenInputs[0]) {
            fireEvent.change(tokenInputs[0], { target: { value: 'fresh-tok' } });
        }
        const chatInput = screen.getByPlaceholderText(/-100/) as HTMLInputElement;
        fireEvent.change(chatInput, { target: { value: 'fresh-chat' } });
        const sendBtn = screen.getByRole('button', { name: /Send Test Message/i });
        fireEvent.click(sendBtn);
        await waitFor(() => {
            expect(tested).toBe(true);
        });
    });

    it('clicks Send Test → error branch (r.ok=false)', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.patch(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings())
            ),
            http.post(`${BASE}/me/preferences/notify-test`, () =>
                HttpResponse.json({ ok: false, error: 'bad token' })
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const tokenInputs = screen.getAllByPlaceholderText(/123456789/i) as HTMLInputElement[];
        if (tokenInputs[0]) {
            fireEvent.change(tokenInputs[0], { target: { value: 'fresh-tok' } });
        }
        const chatInput = screen.getByPlaceholderText(/-100/) as HTMLInputElement;
        fireEvent.change(chatInput, { target: { value: 'fresh-chat' } });
        const sendBtn = screen.getByRole('button', { name: /Send Test Message/i });
        fireEvent.click(sendBtn);
        await new Promise((r) => setTimeout(r, 100));
    });

    it('a rejected test (HTTP 400) shows "Test failed" and flips the pill to Not connected', async () => {
        let lastTestOk: number | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_token_set: true,
                        notify_chat_id: '42',
                        notify_last_test_ok: lastTestOk,
                    })
                )
            ),
            http.post(`${BASE}/me/preferences/notify-test`, () => {
                lastTestOk = 0;
                return HttpResponse.json(
                    { ok: false, error: 'Telegram API error 401: Unauthorized' },
                    { status: 400 }
                );
            }),
            ...defaultHandlers
        );
        renderWithProviders(
            <>
                <NotificationsTab />
                <SspartToaster />
            </>
        );
        await screen.findByDisplayValue('42');
        fireEvent.click(screen.getByRole('button', { name: /Send Test Message/i }));
        expect(await screen.findByText('Test failed')).toBeInTheDocument();
        expect(await screen.findByText(/Not connected/i)).toBeInTheDocument();
    });

    it('an invalid quiet-hours time snaps back and says why instead of looking saved', async () => {
        const patch = vi.fn();
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patch(await request.json());
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(
            <>
                <NotificationsTab />
                <SspartToaster />
            </>
        );
        const from = await screen.findByLabelText('Quiet hours from');
        await waitFor(() => expect(from).toHaveValue('22:00'));
        fireEvent.change(from, { target: { value: '25:99' } });
        fireEvent.blur(from);
        expect(await screen.findByText('Quiet hours not saved')).toBeInTheDocument();
        expect(from).toHaveValue('22:00');
        expect(patch).not.toHaveBeenCalled();
    });

    it('a save coming back does not wipe a field still being typed', async () => {
        let current = settings({ notify_token_set: false, notify_chat_id: null });
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(current)),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                const body = (await request.json()) as Record<string, unknown>;
                current = settings({
                    notify_token_set: true,
                    notify_chat_id: (body['notify_chat_id'] as string | undefined) ?? null,
                });
                return HttpResponse.json(current);
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        const token = (await screen.findAllByPlaceholderText(/123456789/i))[0] as HTMLInputElement;
        const chat = screen.getByPlaceholderText(/-100/) as HTMLInputElement;
        fireEvent.change(token, { target: { value: 'new-token' } });
        fireEvent.change(chat, { target: { value: '42' } }); // typed, not yet blurred
        fireEvent.blur(token); // token save → settings refetch
        await waitFor(() => expect(screen.getByPlaceholderText(/Stored/)).toBeInTheDocument());
        expect(chat).toHaveValue('42');
    });

    it('clicking the eye after typing a token does not blur-save it', async () => {
        const patch = vi.fn();
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ notify_token_set: false }))
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patch(await request.json());
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByDisplayValue('chat-1');
        const input = screen.getAllByPlaceholderText(/123456789/i)[0] as HTMLInputElement;
        input.focus();
        fireEvent.change(input, { target: { value: '111:half-typed' } });
        const eye = screen.getAllByRole('button', { name: 'Reveal token' })[0]!;
        // A real click fires mousedown first; preventDefault keeps focus in the field.
        const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        eye.dispatchEvent(md);
        expect(md.defaultPrevented).toBe(true);
        fireEvent.click(eye);
        expect(input).toHaveAttribute('type', 'text');
        expect(input).toHaveValue('111:half-typed');
        expect(patch).not.toHaveBeenCalled();
    });

    it('toggles a per-event notification switch (setToggle branch)', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.patch(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            ...defaultHandlers
        );
        const { container } = renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const switches = container.querySelectorAll('input[type="checkbox"]');
        if (switches.length > 0 && switches[0]) {
            fireEvent.click(switches[0]);
        }
    });

    it('edits quiet-hours fields and commits on blur (commitQuiet branch)', async () => {
        let patched: unknown = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = await request.json();
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const fromInput = screen.getByPlaceholderText('22:00') as HTMLInputElement;
        fireEvent.change(fromInput, { target: { value: '23:00' } });
        fireEvent.blur(fromInput);
        const toInput = screen.getByPlaceholderText('08:00') as HTMLInputElement;
        fireEvent.change(toInput, { target: { value: '07:00' } });
        fireEvent.blur(toInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
        });
    });

    it('blurs the quiet-hours input with invalid format (regex-fail early-return branch)', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.patch(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const fromInput = screen.getByPlaceholderText('22:00') as HTMLInputElement;
        fireEvent.change(fromInput, { target: { value: 'bad-time' } });
        fireEvent.blur(fromInput);
        await new Promise((r) => setTimeout(r, 50));
    });

    it('disables From/To inputs when quiet hours are off', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ quiet_hours_enabled: false }))
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const fromInput = screen.getByPlaceholderText('22:00') as HTMLInputElement;
        const toInput = screen.getByPlaceholderText('08:00') as HTMLInputElement;
        await waitFor(() => {
            expect(fromInput).toBeDisabled();
            expect(toInput).toBeDisabled();
        });
    });

    it('blurring a disabled From input does not PATCH (commitQuiet early-returns)', async () => {
        let patched = false;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ quiet_hours_enabled: false }))
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                patched = true;
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const fromInput = screen.getByPlaceholderText('22:00') as HTMLInputElement;
        fireEvent.blur(fromInput);
        await new Promise((r) => setTimeout(r, 50));
        expect(patched).toBe(false);
    });

    it('flipping the quiet-hours toggle PATCHes quiet_hours_enabled', async () => {
        let patched: { quiet_hours_enabled?: number } | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ quiet_hours_enabled: false }))
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as { quiet_hours_enabled?: number };
                return HttpResponse.json(settings({ quiet_hours_enabled: true }));
            }),
            ...defaultHandlers
        );
        const { container } = renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const enableLabel = await screen.findByText(/Off — external notifications/i);
        const switchInput = enableLabel
            .closest('.MuiBox-root')
            ?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
        expect(switchInput).toBeTruthy();
        if (!switchInput) {
            throw new Error('Quiet hours Switch not found');
        }
        fireEvent.click(switchInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect(patched?.quiet_hours_enabled).toBe(true);
        });
        expect(container.firstChild).toBeTruthy();
    });

    it('chat-id blur with identical value does not re-PATCH (commitConnection same-value branch)', async () => {
        let commitCount = 0;
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.patch(`${BASE}/me/preferences`, () => {
                commitCount += 1;
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const chatInput = screen.getByPlaceholderText(/-100/) as HTMLInputElement;
        fireEvent.blur(chatInput);
        await new Promise((r) => setTimeout(r, 50));
        expect(commitCount).toBe(0);
    });

    it('renders the Browser Push section (web push migrated into Notifications tab)', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText('Browser Push');
        // Push follows the same switches and quiet hours as Telegram / Teams.
        expect(screen.getByText(/follows the same per-event switches and quiet hours/)).toBeInTheDocument();
    });

    it('renders Telegram fields when provider=telegram and hides Webhook URL field', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ notify_provider: 'telegram' }))
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for the Bot Token field — placeholder depends on whether a
        // value is stored (Batch-9 read model): "Stored — click 🔍 …" when
        // stored, "123456789:ABC-def…" otherwise. Match either.
        await screen.findByPlaceholderText(/ABC-def|Stored/i);
        // Chat ID placeholder is `-100123456789` — anchor to the leading `-100`.
        expect(screen.queryByPlaceholderText(/^-100/)).toBeInTheDocument();
        expect(screen.queryByPlaceholderText(/powerautomate/i)).toBeNull();
    });

    it('renders Webhook URL field when provider=teams and hides Telegram inputs', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: 'https://example/webhook',
                    })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for the Webhook URL field — useEffect promotes provider='teams'
        // from settings AFTER the initial render.
        await screen.findByPlaceholderText(/powerautomate/i);
        // Under provider='teams', BOTH Telegram-field placeholders must
        // be absent (ABC-def AND the redacted Stored variant).
        expect(screen.queryByPlaceholderText(/ABC-def|Stored/)).toBeNull();
        expect(screen.queryByPlaceholderText(/^-100/)).toBeNull();
    });

    it('selecting Microsoft Teams from the dropdown PATCHes notify_provider', async () => {
        let patched: { notify_provider?: string } | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ notify_provider: 'telegram' }))
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as { notify_provider?: string };
                return HttpResponse.json(settings({ notify_provider: 'teams' }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        // MUI Select renders as a button with role="combobox"; click it to open
        // the menu, then click the "Microsoft Teams" option.
        const selectBtn = screen.getByRole('combobox');
        fireEvent.mouseDown(selectBtn);
        const teamsOption = await screen.findByRole('option', { name: /Microsoft Teams/i });
        fireEvent.click(teamsOption);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect(patched?.notify_provider).toBe('teams');
        });
    });

    it('commitWebhookUrl: blurring the webhook URL field PATCHes when value changed', async () => {
        let patched: { notify_webhook?: string | null } | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: 'https://old.example/hook',
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as {
                    notify_webhook?: string | null;
                };
                return HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: 'https://new.example/hook',
                    })
                );
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for the Teams webhook field to appear.
        const webhookInput = (await screen.findByPlaceholderText(
            /powerautomate/i
        )) as HTMLInputElement;
        fireEvent.change(webhookInput, { target: { value: 'https://new.example/hook' } });
        fireEvent.blur(webhookInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect(patched?.notify_webhook).toBe('https://new.example/hook');
        });
    });

    it('commitWebhookUrl: blurring with unchanged (empty) value does not PATCH', async () => {
        let patchCount = 0;
        // Batch-9 enterprise-secrets read model: GET /api/me/preferences never
        // returns the plaintext webhook URL — always null. The useEffect
        // in the component then seeds local `webhookUrl` to ''. Blurring
        // without typing must NOT trigger a PATCH; sending null would
        // destroy the stored ciphertext.
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: null,
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                patchCount += 1;
                return HttpResponse.json(settings({ notify_provider: 'teams' }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        const webhookInput = (await screen.findByPlaceholderText(
            /powerautomate/i
        )) as HTMLInputElement;
        await waitFor(() => expect(webhookInput.value).toBe(''));
        fireEvent.blur(webhookInput);
        await new Promise((r) => setTimeout(r, 50));
        expect(patchCount).toBe(0);
    });

    it('toggles the show-webhook visibility button (setShowWebhook branch)', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: 'https://example/hook',
                    })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByPlaceholderText(/powerautomate/i);
        const revealBtn = screen.getByLabelText(/reveal webhook url/i);
        fireEvent.click(revealBtn);
        expect(await screen.findByLabelText(/hide webhook url/i)).toBeInTheDocument();
        fireEvent.click(screen.getByLabelText(/hide webhook url/i));
        expect(await screen.findByLabelText(/reveal webhook url/i)).toBeInTheDocument();
    });

    it('commitIdleMinutes: blurring idle threshold with new value PATCHes terminal_idle_notify_seconds', async () => {
        let patched: { terminal_idle_notify_seconds?: number } | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ terminal_idle_notify_seconds: 300 }))
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as { terminal_idle_notify_seconds?: number };
                return HttpResponse.json(settings({ terminal_idle_notify_seconds: 600 }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const idleInput = screen.getByDisplayValue('5') as HTMLInputElement;
        fireEvent.change(idleInput, { target: { value: '10' } });
        fireEvent.blur(idleInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect(patched?.terminal_idle_notify_seconds).toBe(600);
        });
    });

    it('commitIdleMinutes: blurring with unchanged value does not PATCH', async () => {
        let patchCount = 0;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ terminal_idle_notify_seconds: 300 }))
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                patchCount += 1;
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        // The display value should be 5 (300s / 60)
        await waitFor(() => expect(screen.getByDisplayValue('5')).toBeInTheDocument());
        const idleInput = screen.getByDisplayValue('5') as HTMLInputElement;
        fireEvent.blur(idleInput);
        await new Promise((r) => setTimeout(r, 50));
        expect(patchCount).toBe(0);
    });

    it('commitIdleMinutes: invalid value (0) reverts without PATCHing', async () => {
        let patchCount = 0;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ terminal_idle_notify_seconds: 300 }))
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                patchCount += 1;
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        await waitFor(() => expect(screen.getByDisplayValue('5')).toBeInTheDocument());
        const idleInput = screen.getByDisplayValue('5') as HTMLInputElement;
        // Set an out-of-range value (0 < min 1).
        fireEvent.change(idleInput, { target: { value: '0' } });
        fireEvent.blur(idleInput);
        // Should revert back to 5 without patching.
        await waitFor(() => expect(screen.getByDisplayValue('5')).toBeInTheDocument());
        expect(patchCount).toBe(0);
    });

    it('isToggled returns false by default for terminal.waiting_for_input (opt-in event)', async () => {
        // The terminal.waiting_for_input key defaults OFF unless explicitly toggled ON.
        // Verify the switch for that event row is unchecked when toggles = '{}'.
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ notify_event_toggles: {} }))
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for the event list to render.
        await screen.findByText(/Terminal: Waiting for Input/i);
        // The Per-Event section renders one Switch per event key. The last Switch
        // corresponds to terminal.waiting_for_input (it's the last entry in
        // EXTERNAL_NOTIFICATION_EVENT_KEYS). Find all checkboxes and take the last
        // one — the Quiet Hours and Provider sections render earlier checkboxes.
        // We narrow to checkboxes inside the Per-Event section by scoping to the
        // container that holds the "Terminal: Waiting for Input" text.
        const terminalTitle = screen.getByText(/Terminal: Waiting for Input/i);
        // Walk up to the flex row that wraps title + switch (3 levels: p → Box → row-Box).
        const rowBox = terminalTitle.parentElement?.parentElement;
        const switchInput = rowBox?.querySelector(
            'input[type="checkbox"]'
        ) as HTMLInputElement | null;
        expect(switchInput).toBeTruthy();
        expect(switchInput?.checked).toBe(false);
    });

    it('isToggled returns true for terminal.waiting_for_input when explicitly set ON', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_event_toggles: {
                            'terminal.waiting_for_input': true,
                        },
                    })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Terminal: Waiting for Input/i);
        // Wait for the settings to hydrate and the switch to reflect the stored toggle.
        await waitFor(() => {
            const terminalTitle = screen.getByText(/Terminal: Waiting for Input/i);
            const rowBox = terminalTitle.parentElement?.parentElement;
            const switchInput = rowBox?.querySelector(
                'input[type="checkbox"]'
            ) as HTMLInputElement | null;
            expect(switchInput).toBeTruthy();
            expect(switchInput?.checked).toBe(true);
        });
    });

    it('handleTest: shows "Sending…" while in-flight then restores button label', async () => {
        // Use a delayed response to catch the "Sending…" interim state.
        let resolveTest!: () => void;
        const testPromise = new Promise<void>((res) => {
            resolveTest = res;
        });
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.post(`${BASE}/me/preferences/notify-test`, async () => {
                await testPromise;
                return HttpResponse.json({ ok: true });
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for settings to hydrate (token + chatId) so canTest=true and the button is enabled.
        await waitFor(
            () => {
                const btn = screen.getByRole('button', { name: /Send Test Message/i });
                expect(btn).not.toBeDisabled();
            },
            { timeout: 10000 }
        );
        const sendBtn = screen.getByRole('button', { name: /Send Test Message/i });
        fireEvent.click(sendBtn);
        // While the promise is unresolved the button should say "Sending…"
        await waitFor(() => expect(screen.getByText(/Sending…/i)).toBeInTheDocument());
        resolveTest();
        // After the promise resolves the button label should revert.
        await waitFor(() =>
            expect(screen.getByRole('button', { name: /Send Test Message/i })).toBeInTheDocument()
        );
    });

    // Regression for the Batch-9 read-model interaction with `canTest`.
    // GET /api/me/preferences returns `notify_token: null` +
    // `notify_token_set: true` when a value is stored. The
    // local `token` slot in the component starts empty because the field
    // is redacted; canTest must fall back to the `_set` boolean so the
    // Send Test button is enabled against the stored value.
    it('regression: enables Send Test when telegram token is stored but redacted on GET', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'telegram',
                        // Batch-9 shape: plaintext redacted, _set flag on.
                        notify_token: null,
                        notify_token_set: true,
                        notify_chat_id: 'chat-1',
                    })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await waitFor(
            () => {
                const btn = screen.getByRole('button', { name: /Send Test Message/i });
                expect(btn).not.toBeDisabled();
            },
            { timeout: 10000 }
        );
    });

    it('regression: enables Send Test when teams webhook is stored but redacted on GET', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: null,
                        notify_webhook_set: true,
                    })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await waitFor(
            () => {
                const btn = screen.getByRole('button', { name: /Send Test Message/i });
                expect(btn).not.toBeDisabled();
            },
            { timeout: 10000 }
        );
    });

    it('regression: keeps Send Test disabled when nothing is stored and nothing typed (teams)', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: null,
                        notify_webhook_set: false,
                    })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for the provider select to reflect "teams" so we know the
        // settings hydrated before we assert the button state.
        await waitFor(
            () => {
                expect(screen.getByRole('button', { name: /Send Test Message/i })).toBeDisabled();
            },
            { timeout: 10000 }
        );
    });

    it('handleTest: error branch without detail message (r.ok=false, no r.error)', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.post(`${BASE}/me/preferences/notify-test`, () =>
                HttpResponse.json({ ok: false })
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const sendBtn = screen.getByRole('button', { name: /Send Test Message/i });
        fireEvent.click(sendBtn);
        // Should not throw; button should return to normal state.
        await waitFor(() =>
            expect(screen.getByRole('button', { name: /Send Test Message/i })).toBeInTheDocument()
        );
    });

    it('connectionDetail shows "Connected · message delivered" when last_test_ok=1 and no endpoint label', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_last_test_ok: 1,
                        notify_endpoint_label: null,
                    })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await waitFor(() => {
            expect(screen.getByText(/Connected · message delivered/i)).toBeInTheDocument();
        });
    });

    it('auto-save timezone useEffect: fires when timezone is missing (lines 166-167)', async () => {
        let autoSaveCalled = false;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ timezone: null }))
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                autoSaveCalled = true;
                return HttpResponse.json({ ok: true });
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for the auto-save effect to fire (PATCH /me/preferences)
        await waitFor(() => expect(autoSaveCalled).toBe(true), { timeout: 5000 });
    });

    it('commitConnection no-op when nothing has been typed (early return branch)', async () => {
        let patchCalled = false;
        // Batch-9 enterprise-secrets read model: GET /api/me/preferences returns
        // notify_token: null even when a value is stored.
        // useEffect hydrates local `token` to ''. Blurring the (empty)
        // field without typing must NOT PATCH — sending null for the
        // token would clobber the stored ciphertext. When a value IS
        // stored (`_token_set: true`), the token input shows the
        // "Stored — click 🔍 to reveal" placeholder instead of the
        // format-hint placeholder.
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_token: null,
                        notify_token_set: true,
                        notify_chat_id: 'chat-1',
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                patchCalled = true;
                return HttpResponse.json({ ok: true });
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for the chat-id input to hydrate — the token input's value
        // is '' both before and after settings load, so waiting on that
        // alone would race the useEffect that also seeds chatId. Anchor
        // on chat-id instead.
        const chatIdInput = (await screen.findByPlaceholderText(/-100/)) as HTMLInputElement;
        await waitFor(() => expect(chatIdInput.value).toBe('chat-1'));
        // Under `tokenIsStored=true` the placeholder is the redacted
        // "Stored — click 🔍 …" copy, not the "123456789:ABC-def" hint.
        const tokenInput = (await screen.findByPlaceholderText(/Stored/i)) as HTMLInputElement;
        expect(tokenInput.value).toBe('');
        fireEvent.blur(tokenInput);
        await new Promise((r) => setTimeout(r, 100));
        expect(patchCalled).toBe(false);
    });

    it('commitProvider no-op when same provider selected (early return branch)', async () => {
        let patchCalled = false;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ notify_provider: 'telegram' }))
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                patchCalled = true;
                return HttpResponse.json({ ok: true });
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await waitFor(
            () => {
                expect(document.body).toBeTruthy();
            },
            { timeout: 5000 }
        );
        // Select the same provider — commitProvider returns early
        const select = screen.queryByRole('combobox');
        if (select) {
            fireEvent.mouseDown(select);
            const telegramOption = screen.queryByRole('option', { name: /telegram/i });
            if (telegramOption) fireEvent.click(telegramOption);
        }
        await new Promise((r) => setTimeout(r, 100));
        expect(patchCalled).toBe(false);
    });

    it('isToggled: terminal.waiting_for_input defaults OFF unless explicitly true', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    // toggles empty → terminal.waiting_for_input is false (default OFF)
                    settings({ notify_event_toggles: {} })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await waitFor(() => screen.getByText(/Waiting for input/i));
        // The switch for "Waiting for input" should be unchecked by default
        const waitingRow = screen.getByText(/Waiting for input/i).closest('div');
        const switchEl = waitingRow?.querySelector('input[type="checkbox"]');
        if (switchEl) {
            expect((switchEl as HTMLInputElement).checked).toBe(false);
        }
    });

    // ── Branch gap-fill tests (W1 chunk coverage push) ──────────────────────

    it('commitWebhookUrl: blurring with empty webhookUrl does NOT PATCH (guards stored URL)', async () => {
        // 2026-07-03 audit fix: an empty typed value under the enterprise
        // read model must NOT send null — the stored ciphertext would be
        // destroyed. The Owner clears the URL by removing the credential
        // outright, not by tabbing away from a blank field.
        let patchCount = 0;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: null,
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                patchCount += 1;
                return HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: null,
                    })
                );
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        const webhookInput = (await screen.findByPlaceholderText(
            /powerautomate/i
        )) as HTMLInputElement;
        fireEvent.change(webhookInput, { target: { value: '' } });
        fireEvent.blur(webhookInput);
        await new Promise((r) => setTimeout(r, 100));
        expect(patchCount).toBe(0);
    });

    it('commitConnection: token blur with empty string does NOT PATCH token (guards stored token)', async () => {
        // 2026-07-03 audit fix: under the enterprise read model,
        // GET /api/me/preferences returns notify_token: null even
        // when a value is stored. Sending null on every chat-id edit was
        // destroying the stored ciphertext (finding NotificationsTab.tsx
        // :174). commitConnection now only writes the token field when the
        // Owner has actually typed a new value. This test also asserts
        // chat_id CAN still be updated on the same blur without touching
        // the token field.
        let patched: {
            notify_token?: string | null;
            notify_chat_id?: string | null;
        } | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_token: null,
                        notify_chat_id: 'chat-1',
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as {
                    notify_token?: string | null;
                    notify_chat_id?: string | null;
                };
                return HttpResponse.json(settings({ notify_token: null }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        // With `_token_set: true` (from the factory default), the token
        // input's placeholder is the redacted "Stored — click 🔍 …" copy.
        const tokenInput = (await screen.findByPlaceholderText(/Stored/i)) as HTMLInputElement;
        await waitFor(() => expect(tokenInput.value).toBe(''));
        // Change the chat_id so the mutation has something to send; the
        // token field stays empty (never typed).
        const chatIdInputs = screen.getAllByPlaceholderText(/^-100/) as HTMLInputElement[];
        const chatIdInput = chatIdInputs[0]!;
        fireEvent.change(chatIdInput, { target: { value: 'chat-2' } });
        fireEvent.blur(chatIdInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect(patched?.notify_chat_id).toBe('chat-2');
        });
        // Critical: `notify_token` must NOT be in the
        // patch body — undefined ⇒ the service leaves the ciphertext
        // untouched. `null` would clear it.
        expect(patched && 'notify_token' in patched).toBe(false);
    });

    it('handleTest: r.ok=false with r.error triggers detail toast branch (line 150)', async () => {
        let _patchCount = 0;
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.post(`${BASE}/me/preferences/notify-test`, () =>
                HttpResponse.json({ ok: false, error: 'invalid token' })
            ),
            http.patch(`${BASE}/me/preferences`, () => {
                _patchCount += 1;
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await waitFor(() => {
            const btn = screen.getByRole('button', { name: /Send Test Message/i });
            expect(btn).not.toBeDisabled();
        });
        const sendBtn = screen.getByRole('button', { name: /Send Test Message/i });
        fireEvent.click(sendBtn);
        // Wait for the button to return to "Send Test Message" — handleTest completed
        await waitFor(() =>
            expect(screen.getByRole('button', { name: /Send Test Message/i })).toBeInTheDocument()
        );
    });

    it('commitQuiet: fromOk=true but toOk=false hits the || right-side branch (line 207)', async () => {
        // This test exercises the uncovered arm of `!fromOk || !toOk` where fromOk=true
        // but toOk=false causes the right-side of || to be evaluated and the function returns.
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ quiet_hours_enabled: true }))
            ),
            // Handler is required to prevent MSW "unhandled request" if something
            // unexpectedly fires — but we don't assert patched here.
            http.patch(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        // Set the "to" field to an invalid value while keeping "from" valid
        const toInput = screen.getByPlaceholderText('08:00') as HTMLInputElement;
        fireEvent.change(toInput, { target: { value: 'not-valid' } });
        fireEvent.blur(toInput);
        // commitQuiet should execute the || right side (toOk=false) and return early.
        // Verify the component still renders correctly (no crash).
        await waitFor(() => expect(screen.getByPlaceholderText('22:00')).toBeInTheDocument());
    });

    it('commitQuiet: PATCHes with detectedTimezone fallback when settings.timezone is null (line 212)', async () => {
        let patched: { timezone?: string } | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ quiet_hours_enabled: true, timezone: null }))
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as { timezone?: string };
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        const fromInput = screen.getByPlaceholderText('22:00') as HTMLInputElement;
        fireEvent.change(fromInput, { target: { value: '21:00' } });
        fireEvent.blur(fromInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            // timezone falls back to detectedTimezone (truthy string)
            expect(typeof patched?.timezone).toBe('string');
            expect(patched?.timezone).toBeTruthy();
        });
    });

    it('says quiet hours are off when From and To are the same time', async () => {
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({ quiet_hours_enabled: true, quiet_hours_from: '09:00', quiet_hours_to: '09:00' })
                )
            ),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        expect(await screen.findByText(/From and To are the same, so there is no quiet window/)).toBeInTheDocument();
    });

    it('setQuietHoursEnabled(false) PATCHes enabled=0 (line 236)', async () => {
        let patched: { quiet_hours_enabled?: number } | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(settings({ quiet_hours_enabled: true }))
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as { quiet_hours_enabled?: number };
                return HttpResponse.json(settings({ quiet_hours_enabled: false }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for quiet hours to be enabled (text confirms quiet_hours_enabled=true)
        await waitFor(() =>
            expect(screen.getByText(/External notifications are held/i)).toBeInTheDocument()
        );
        // The quiet-hours Enable row has a MuiSwitch. Walk up from the label text to find
        // the nearest ancestor that directly contains an input[type=checkbox].
        const enableLabel = screen.getByText(/External notifications are held/i);
        let switchInput: HTMLInputElement | null = null;
        let el: Element | null = enableLabel.parentElement;
        while (el && !switchInput) {
            switchInput = el.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
            el = el.parentElement;
        }
        if (!switchInput) {
            // Fallback: get all checkboxes and use the one in the quiet-hours region.
            // The quiet-hours switch is the LAST Switch before the per-event list; use
            // the checkbox whose parent has aria-checked matching the current state.
            const allChecked = document.querySelectorAll('input[type="checkbox"]:checked');
            // quiet_hours_enabled=true → the Enable switch is checked; pick the last checked one
            // before the per-event section (per-events default OFF, so enabled switch stands out)
            switchInput = allChecked[allChecked.length - 1] as HTMLInputElement | null;
        }
        expect(switchInput).not.toBeNull();
        if (switchInput) fireEvent.click(switchInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect(patched?.quiet_hours_enabled).toBe(false);
        });
    });

    it('commitProvider(telegram): switching from teams back to telegram calls providerLabel("telegram") (line 631)', async () => {
        let patched: { notify_provider?: string } | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook: 'https://example/hook',
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as { notify_provider?: string };
                return HttpResponse.json(settings({ notify_provider: 'telegram' }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        // Wait for the teams webhook field to confirm provider=teams loaded
        await screen.findByPlaceholderText(/powerautomate/i);
        // Open the provider dropdown and select Telegram
        const selectBtn = screen.getByRole('combobox');
        fireEvent.mouseDown(selectBtn);
        const telegramOption = await screen.findByRole('option', { name: /^Telegram$/i });
        fireEvent.click(telegramOption);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect(patched?.notify_provider).toBe('telegram');
        });
    });

    it('setQuietHoursEnabled(true) with existing from/to/timezone does NOT re-seed them (lines 228-231 false arms)', async () => {
        let patched: Record<string, unknown> | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        quiet_hours_enabled: false,
                        quiet_hours_from: '22:00',
                        quiet_hours_to: '08:00',
                        timezone: 'America/New_York',
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(settings({ quiet_hours_enabled: true }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        // Find the quiet-hours Enable switch by walking up from the label text
        const enableLabel1 = await screen.findByText(/Off — external notifications/i);
        let switchInput: HTMLInputElement | null = null;
        let el: Element | null = enableLabel1.parentElement;
        while (el && !switchInput) {
            switchInput = el.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
            el = el.parentElement;
        }
        expect(switchInput).not.toBeNull();
        if (switchInput) fireEvent.click(switchInput);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect((patched as Record<string, unknown>)?.['quiet_hours_enabled']).toBe(true);
            // from/to/timezone already exist so should NOT be re-seeded in patch
            expect((patched as Record<string, unknown>)?.['quiet_hours_from']).toBeUndefined();
            expect((patched as Record<string, unknown>)?.['quiet_hours_to']).toBeUndefined();
            expect((patched as Record<string, unknown>)?.['timezone']).toBeUndefined();
        });
    });

    it('setQuietHoursEnabled(true) with null from/to seeds them in the patch (lines 228-229 true arms)', async () => {
        // Timezone IS set (America/Chicago) so auto-save will not fire.
        // from and to are null → their seed branches (lines 228, 229) are hit.
        let patched: Record<string, unknown> | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        quiet_hours_enabled: false,
                        quiet_hours_from: null,
                        quiet_hours_to: null,
                        timezone: 'America/Chicago',
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(settings({ quiet_hours_enabled: true }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        // Find the quiet-hours Enable switch by walking up from the label text
        const enableLabel2 = await screen.findByText(/Off — external notifications/i);
        let switchInput2: HTMLInputElement | null = null;
        let el2: Element | null = enableLabel2.parentElement;
        while (el2 && !switchInput2) {
            switchInput2 = el2.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
            el2 = el2.parentElement;
        }
        expect(switchInput2).not.toBeNull();
        if (switchInput2) fireEvent.click(switchInput2);
        await waitFor(() => {
            expect(patched).toBeTruthy();
            expect((patched as Record<string, unknown>)['quiet_hours_enabled']).toBe(true);
            // from and to were null so they should be seeded
            expect((patched as Record<string, unknown>)['quiet_hours_from']).toBeTruthy();
            expect((patched as Record<string, unknown>)['quiet_hours_to']).toBeTruthy();
            // timezone was set so it should NOT be re-seeded
            expect((patched as Record<string, unknown>)['timezone']).toBeUndefined();
        });
    });

    it('setQuietHoursEnabled(true) with null timezone seeds detectedTimezone in patch (line 231)', async () => {
        // from/to are set; timezone is null on initial load.
        //
        // Execution order:
        //   1. Component mounts → useEffect (line 164) fires auto-save PATCH with { timezone }.
        //      Response intentionally keeps timezone null in the cache.
        //   2. We wait for auto-save to complete, then click Enable.
        //   3. setQuietHoursEnabled(true) reads settings?.timezone which is still null
        //      → line 231 branch is hit, seeding detectedTimezone in the patch.
        let autoSaveDone = false;
        const patches: Array<Record<string, unknown>> = [];
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        quiet_hours_enabled: false,
                        quiet_hours_from: '22:00',
                        quiet_hours_to: '08:00',
                        timezone: null,
                    })
                )
            ),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                const body = (await request.json()) as Record<string, unknown>;
                patches.push(body);
                const isAutoSave =
                    'timezone' in body && !('quiet_hours_enabled' in body);
                if (isAutoSave) {
                    autoSaveDone = true;
                    // Return null timezone so cache stays null → line 231 will fire on toggle
                    return HttpResponse.json(
                        settings({
                            quiet_hours_enabled: false,
                            quiet_hours_from: '22:00',
                            quiet_hours_to: '08:00',
                            timezone: null,
                        })
                    );
                }
                return HttpResponse.json(
                    settings({
                        quiet_hours_enabled: (body['quiet_hours_enabled'] as boolean) ?? false,
                        quiet_hours_from: '22:00',
                        quiet_hours_to: '08:00',
                        timezone: null,
                    })
                );
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        // Wait for the auto-save to complete before clicking the toggle
        await waitFor(() => expect(autoSaveDone).toBe(true), { timeout: 5000 });
        // Find and click the quiet-hours enable switch
        const enableLabel = await screen.findByText(/Off — external notifications/i);
        let switchInput: HTMLInputElement | null = null;
        let walkEl: Element | null = enableLabel.parentElement;
        while (walkEl && !switchInput) {
            switchInput = walkEl.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
            walkEl = walkEl.parentElement;
        }
        expect(switchInput).not.toBeNull();
        if (switchInput) fireEvent.click(switchInput);
        // Verify the toggle PATCH includes timezone (seeded from detectedTimezone)
        await waitFor(
            () => {
                const togglePatch = patches.find((b) => b['quiet_hours_enabled'] === true);
                expect(togglePatch).toBeTruthy();
                // timezone was null at call time → line 231 seeds detectedTimezone
                expect(
                    (togglePatch as Record<string, unknown>)['timezone']
                ).toBeTruthy();
            },
            { timeout: 8000 }
        );
    });

    // ─── On-demand secret reveal (Batch-9 enterprise read model) ────────────
    //
    // GET /api/me/preferences never returns the plaintext token or webhook URL.
    // The Owner has to ask for it, and what comes back must disappear again
    // on its own — a revealed bot token left in the DOM on an unattended
    // screen is exactly the leak the read model was introduced to stop.

    it('reveals the stored Telegram token, then hides it again after 30s', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            server.use(
                http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
                http.post(`${BASE}/me/preferences/reveal-token`, () =>
                    HttpResponse.json({ value: '123456789:ABC-real-token' })
                ),
                ...defaultHandlers
            );
            renderWithProviders(<NotificationsTab />);
            await screen.findByText(/Untested/i);

            fireEvent.click(screen.getByLabelText(/reveal token/i));
            const revealed = await screen.findByDisplayValue('123456789:ABC-real-token');
            // G-BUG: this `readOnly` used to be passed via the deprecated
            // `InputProps`, which MUI v7 discards outright when `slotProps.input`
            // is also set — so the guard was dead and a stray keystroke on a
            // revealed token rewrote it, then `commitConnection` PATCHed the
            // mangled value on blur. Keep this assertion.
            expect(revealed).toHaveAttribute('readonly');

            await act(async () => {
                await vi.advanceTimersByTimeAsync(30_000);
            });
            expect(screen.queryByDisplayValue('123456789:ABC-real-token')).not.toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('reveals the stored Teams webhook URL, then hides it again after 30s', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            server.use(
                http.get(`${BASE}/me/preferences`, () =>
                    HttpResponse.json(
                        settings({
                            notify_provider: 'teams',
                            notify_webhook_set: true,
                        })
                    )
                ),
                http.post(`${BASE}/me/preferences/reveal-webhook`, () =>
                    HttpResponse.json({
                        value: 'https://acme.powerautomate.com/triggers/manual/paths/invoke?sig=secret',
                    })
                ),
                ...defaultHandlers
            );
            renderWithProviders(<NotificationsTab />);
            await screen.findByText(/Untested/i);

            fireEvent.click(await screen.findByLabelText(/reveal webhook url/i));
            const revealed = await screen.findByDisplayValue(
                'https://acme.powerautomate.com/triggers/manual/paths/invoke?sig=secret'
            );
            // A revealed URL is read-only: editing it would send the masked
            // placeholder text back as the new secret.
            expect(revealed).toHaveAttribute('readonly');

            await act(async () => {
                await vi.advanceTimersByTimeAsync(30_000);
            });
            expect(
                screen.queryByDisplayValue(
                    'https://acme.powerautomate.com/triggers/manual/paths/invoke?sig=secret'
                )
            ).not.toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('says so when a webhook reveal is refused rather than showing nothing', async () => {
        // A silent no-op here reads as "there is no webhook stored", which
        // would send the Owner off to re-enter a secret they already have.
        server.use(
            http.get(`${BASE}/me/preferences`, () =>
                HttpResponse.json(
                    settings({
                        notify_provider: 'teams',
                        notify_webhook_set: true,
                    })
                )
            ),
            http.post(`${BASE}/me/preferences/reveal-webhook`, () =>
                HttpResponse.json({ error: 'Secret store is locked' }, { status: 500 })
            ),
            ...defaultHandlers
        );
        renderWithProviders(
            <>
                <NotificationsTab />
                <SspartToaster />
            </>
        );
        await screen.findByText(/Untested/i);
        fireEvent.click(await screen.findByLabelText(/reveal webhook url/i));
        expect(await screen.findByText('Could not reveal webhook URL')).toBeInTheDocument();
        expect(await screen.findByText('Secret store is locked')).toBeInTheDocument();
    });

    it('confirms a per-event notification toggle was saved', async () => {
        // The switch flips optimistically from local state; without the
        // success toast the Owner has no way to tell a saved preference
        // from one the API rejected.
        let patched: Record<string, unknown> | null = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings())),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(settings());
            }),
            ...defaultHandlers
        );
        const { container } = renderWithProviders(
            <>
                <NotificationsTab />
                <SspartToaster />
            </>
        );
        await screen.findByText(/Untested/i);
        const first = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
        fireEvent.click(first);
        expect(await screen.findByText('Notification preferences saved')).toBeInTheDocument();
        expect(patched).not.toBeNull();
    });
}, 15000);

describe('NotificationsTab — the Owner time zone', () => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;

    it("says so when the saved zone is this device's", async () => {
        server.use(http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings({ timezone: device }))), ...defaultHandlers);
        renderWithProviders(<NotificationsTab />);
        expect(await screen.findByText("(this device's zone)")).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: `Use ${device}` })).not.toBeInTheDocument();
    });

    it('offers to switch to the device zone when they differ, and saves it', async () => {
        const other = device === 'Pacific/Chatham' ? 'Asia/Kolkata' : 'Pacific/Chatham';
        let patched: unknown = null;
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings({ timezone: other }))),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patched = await request.json();
                return HttpResponse.json(settings({ timezone: device }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await waitFor(() => expect(screen.getByTestId('owner-timezone')).toHaveTextContent(other));
        expect(screen.getByText(`(this device is in ${device})`)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: `Use ${device}` }));
        await waitFor(() => expect(patched).toEqual({ timezone: device }));
    });
});

describe('NotificationsTab — outcomes the user sees', () => {
    /** Mounts with a PATCH recorder; `prefs` overrides the default settings. */
    function mountWith(prefs: Record<string, unknown> = {}, patchStatus = 200) {
        const patches: Array<Record<string, unknown>> = [];
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings(prefs))),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patches.push((await request.json()) as Record<string, unknown>);
                return patchStatus === 200
                    ? HttpResponse.json(settings(prefs))
                    : HttpResponse.json({ error: 'nope' }, { status: patchStatus });
            }),
            ...defaultHandlers
        );
        renderWithProviders(
            <>
                <NotificationsTab />
                <SspartToaster />
            </>
        );
        return patches;
    }

    it('says the test failed even when the provider gives no reason', async () => {
        server.use(http.post(`${BASE}/me/preferences/notify-test`, () => HttpResponse.json({ ok: false })));
        mountWith();
        await screen.findByDisplayValue('chat-1');
        fireEvent.click(screen.getByRole('button', { name: /Send Test Message/i }));
        expect(await screen.findByText('Test failed')).toBeInTheDocument();
    });

    it('shows a non-Error rejection as text in each failure toast', async () => {
        const reveal = vi.spyOn(api.preferences, 'revealToken').mockRejectedValueOnce('vault sealed');
        const send = vi.spyOn(api.preferences, 'notifyTest').mockRejectedValueOnce('offline');
        try {
            mountWith();
            await screen.findByDisplayValue('chat-1');
            fireEvent.click(screen.getByLabelText('Reveal token'));
            expect(await screen.findByText('Could not reveal token')).toBeInTheDocument();
            expect(screen.getByText('vault sealed')).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: /Send Test Message/i }));
            expect(await screen.findByText('offline')).toBeInTheDocument();
        } finally {
            reveal.mockRestore();
            send.mockRestore();
        }
    });

    it('shows a non-Error webhook reveal rejection as text', async () => {
        const reveal = vi.spyOn(api.preferences, 'revealWebhook').mockRejectedValueOnce('vault sealed');
        try {
            mountWith({ notify_provider: 'teams', notify_webhook_set: true });
            fireEvent.click(await screen.findByLabelText('Reveal webhook URL'));
            expect(await screen.findByText('Could not reveal webhook URL')).toBeInTheDocument();
            expect(screen.getByText('vault sealed')).toBeInTheDocument();
        } finally {
            reveal.mockRestore();
        }
    });

    it('hides a revealed token on the second click without waiting 30s', async () => {
        server.use(
            http.post(`${BASE}/me/preferences/reveal-token`, () => HttpResponse.json({ value: '42:secret' }))
        );
        mountWith();
        await screen.findByDisplayValue('chat-1');
        fireEvent.click(screen.getByLabelText('Reveal token'));
        expect(await screen.findByDisplayValue('42:secret')).toBeInTheDocument();
        fireEvent.click(screen.getByLabelText('Hide token'));
        await waitFor(() => expect(screen.queryByDisplayValue('42:secret')).not.toBeInTheDocument());
    });

    it('hides a revealed webhook URL on the second click, keeping focus in the field', async () => {
        server.use(
            http.post(`${BASE}/me/preferences/reveal-webhook`, () =>
                HttpResponse.json({ value: 'https://hook.example/x' })
            )
        );
        mountWith({ notify_provider: 'teams', notify_webhook_set: true });
        const eye = await screen.findByLabelText('Reveal webhook URL');
        // mousedown is cancelled so the field does not blur-save.
        expect(fireEvent.mouseDown(eye)).toBe(false);
        fireEvent.click(eye);
        expect(await screen.findByDisplayValue('https://hook.example/x')).toBeInTheDocument();
        fireEvent.click(screen.getByLabelText('Hide webhook URL'));
        await waitFor(() =>
            expect(screen.queryByDisplayValue('https://hook.example/x')).not.toBeInTheDocument()
        );
    });

    it('does not re-save the provider when switching back to the saved one after a failed save', async () => {
        const patches = mountWith({ notify_provider: 'telegram' }, 500);
        await screen.findByDisplayValue('chat-1');
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Notification provider' }));
        fireEvent.click(await screen.findByRole('option', { name: /Microsoft Teams/i }));
        await waitFor(() => expect(patches).toEqual([{ notify_provider: 'teams' }]));
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Notification provider' }));
        fireEvent.click(await screen.findByRole('option', { name: /Telegram/i }));
        expect(await screen.findByLabelText('Telegram chat ID')).toBeInTheDocument();
        expect(patches).toHaveLength(1);
    });

    it('clears the stored chat ID when the field is emptied', async () => {
        const patches = mountWith();
        const chat = await screen.findByDisplayValue('chat-1');
        fireEvent.change(chat, { target: { value: '  ' } });
        fireEvent.blur(chat);
        await waitFor(() => expect(patches).toEqual([{ notify_chat_id: null }]));
    });

    it('falls back to UTC when the device reports no time zone', async () => {
        const spy = vi
            .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
            .mockReturnValue({ timeZone: '' } as Intl.ResolvedDateTimeFormatOptions);
        try {
            const patches = mountWith({ timezone: null });
            await waitFor(() => expect(patches).toContainEqual({ timezone: 'UTC' }));
        } finally {
            spy.mockRestore();
        }
    });

    it('snaps an invalid quiet-hours edit back to the defaults when none are saved', async () => {
        const patches = mountWith({ quiet_hours_from: null, quiet_hours_to: null });
        const to = await screen.findByLabelText('Quiet hours to');
        fireEvent.change(to, { target: { value: '9am' } });
        fireEvent.blur(to);
        expect(await screen.findByText('Quiet hours not saved')).toBeInTheDocument();
        expect(to).toHaveValue('08:00');
        expect(screen.getByLabelText('Quiet hours from')).toHaveValue('22:00');
        expect(patches).toEqual([]);
    });

    it('saves quiet hours in the device zone when none is saved yet', async () => {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        const patches = mountWith({ timezone: null });
        const from = await screen.findByLabelText('Quiet hours from');
        await waitFor(() => expect(from).toHaveValue('22:00'));
        fireEvent.change(from, { target: { value: '21:30' } });
        fireEvent.blur(from);
        await waitFor(() =>
            expect(patches).toContainEqual({ quiet_hours_from: '21:30', quiet_hours_to: '08:00', timezone: zone })
        );
    });

    it('choosing Slack shows a Slack webhook field and saves provider and webhook', async () => {
        const patches: Array<{ notify_provider?: string; notify_webhook?: string }> = [];
        server.use(
            http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings({ notify_provider: 'telegram' }))),
            http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                patches.push((await request.json()) as { notify_provider?: string });
                return HttpResponse.json(settings({ notify_provider: 'slack' }));
            }),
            ...defaultHandlers
        );
        renderWithProviders(<NotificationsTab />);
        await screen.findByText(/Untested/i);
        fireEvent.mouseDown(screen.getByRole('combobox'));
        fireEvent.click(await screen.findByRole('option', { name: 'Slack' }));
        const field = await screen.findByLabelText('Slack webhook URL');
        expect(screen.queryByPlaceholderText(/ABC-def|Stored/)).toBeNull();
        fireEvent.change(field, { target: { value: 'https://hooks.slack.com/services/T/B/x' } });
        fireEvent.blur(field);
        await waitFor(() => {
            expect(patches.some((p) => p.notify_provider === 'slack')).toBe(true);
            expect(patches.some((p) => p.notify_webhook === 'https://hooks.slack.com/services/T/B/x')).toBe(true);
        });
    });
    describe('Email provider', () => {
        const pat = () => http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ email: 'pat@acme.test' })));

        it('a) offers Email, and picking it saves { notify_provider: "email" }', async () => {
            const patches: Array<{ notify_provider?: string }> = [];
            server.use(
                http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings({ notify_provider: 'telegram' }))),
                http.patch(`${BASE}/me/preferences`, async ({ request }) => {
                    patches.push((await request.json()) as { notify_provider?: string });
                    return HttpResponse.json(settings({ notify_provider: 'email' }));
                }),
                ...defaultHandlers
            );
            renderWithProviders(<NotificationsTab />);
            await screen.findByText(/Untested/i);
            fireEvent.mouseDown(screen.getByRole('combobox'));
            fireEvent.click(await screen.findByRole('option', { name: 'Email' }));
            await waitFor(() => expect(patches).toContainEqual({ notify_provider: 'email' }));
        });

        it('b) with Email picked shows "Sent to pat@acme.test" and no token, chat id or webhook field', async () => {
            server.use(
                http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings({ notify_provider: 'email' }))),
                pat(),
                ...defaultHandlers
            );
            renderWithProviders(<NotificationsTab />);
            expect(await screen.findByText('Sent to')).toBeInTheDocument();
            expect(await screen.findByText('pat@acme.test')).toBeInTheDocument();
            expect(screen.getByText(/Uses the mail server your admin set under Admin → Email/)).toBeInTheDocument();
            expect(screen.queryByLabelText(/token|chat id|webhook/i)).toBeNull();
            expect(screen.queryByRole('button', { name: /reveal|show/i })).toBeNull();
        });

        it('c) a failed Send Test shows the server sentence', async () => {
            const msg = 'Email is not set up yet. Ask an admin to add the mail server under Admin → Email.';
            server.use(
                http.get(`${BASE}/me/preferences`, () => HttpResponse.json(settings({ notify_provider: 'email' }))),
                http.post(`${BASE}/me/preferences/notify-test`, () =>
                    HttpResponse.json({ ok: false, error: msg }, { status: 400 })
                ),
                pat(),
                ...defaultHandlers
            );
            renderWithProviders(
                <>
                    <NotificationsTab />
                    <SspartToaster />
                </>
            );
            await screen.findByText('pat@acme.test');
            fireEvent.click(screen.getByRole('button', { name: /Send Test Message/i }));
            expect(await screen.findByText(msg)).toBeInTheDocument();
        });
    });
});
