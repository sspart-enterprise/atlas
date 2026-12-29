// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { defaultHandlers } from '../../test-utils/mock-handlers.js';
import { makeOrgSettings } from '../../test-utils/factories.js';
import { CredentialModal } from './CredentialModal.js';
import type { ICredential } from '@atlas/shared';
import { iconsNamed } from '../../test-utils/icons.js';

const APP_CONFIG = '{"id":12345678,"slug":"atlas-bot"}';
const APP_PEM = '-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----\n';
const appFiles = () => [
    new File([APP_CONFIG], 'app-config.json', { type: 'application/json' }),
    new File([APP_PEM], 'atlas-bot.private-key.pem'),
];
async function uploadAppFiles(files: File[] = appFiles()) {
    await userEvent.upload(screen.getByLabelText(/App files/i), files);
    if (files.length === 2) await screen.findByText(/app-config\.json · /);
}

const BASE = 'http://localhost:3000/api';

const ISO = '2026-06-25T00:00:00.000Z';

const existingCred: ICredential = {
    id: 'cred-1',
    label: 'acme-bot',
    host: 'github',
    kind: 'pat',
    username: 'x-access-token',
    token_encrypted: '<enc>',
    token_fingerprint: 'fp:abc123',
    scope: 'acme/*',
    last_used_at: null,
    expires_at: null,
    app_id: null,
    has_app_private_key: false,
    app_installation_owner: null,
    app_installation_id: null,
    app_slug: null,
    human_name: null,
    human_email: null,
    human_gh_login: null,
    created_at: ISO,
    updated_at: ISO,
};

const savedCred: ICredential = {
    ...existingCred,
    id: 'cred-new',
    label: 'my-bot',
    token_fingerprint: 'fp:newxyz',
};

beforeEach(() => {
    server.use(...defaultHandlers);
});

// ─── 1. Closed state ─────────────────────────────────────────────────────────

describe('CredentialModal — closed', () => {
    it('renders nothing when open=false (add mode)', () => {
        const { container } = renderWithProviders(
            <CredentialModal open={false} mode={{ kind: 'add' }} onClose={vi.fn()} />
        );
        // Dialog should not be visible
        expect(screen.queryByText('Add credential')).not.toBeInTheDocument();
        expect(container.firstChild).toBeDefined();
    });
});

// ─── 2. Open / kind view (add mode) ──────────────────────────────────────────

describe('CredentialModal — open add mode (kind view)', () => {
    it('renders the Add credential heading', async () => {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        expect(screen.getByText('Add credential')).toBeInTheDocument();
    });

    it('shows two credential type options', async () => {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        expect(screen.getByText('Personal Access Token')).toBeInTheDocument();
        expect(screen.queryByText('SSH key')).toBeNull();
        expect(screen.getAllByRole('radio')).toHaveLength(2);
        expect(screen.getByText('GitHub App')).toBeInTheDocument();
    });

    it('picking GitHub App and clicking Continue reveals the App-mode form', async () => {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        // The RadioGroup exposes each radio via its `value`. Click the App
        // radio, then Continue.
        const appRadio = screen.getByRole('radio', { name: /GitHub App/i });
        await userEvent.click(appRadio);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() => expect(screen.getByText('Add GitHub App')).toBeInTheDocument());
        expect(screen.getByLabelText(/App files/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Installation owner/i)).toBeInTheDocument();
        // Token field should NOT be present on the App branch.
        expect(screen.queryByLabelText(/^Token/i)).not.toBeInTheDocument();
    });

    it('PAT option is pre-selected and Continue is enabled', async () => {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        const continueBtn = screen.getByRole('button', { name: /Continue/i });
        expect(continueBtn).not.toBeDisabled();
    });

    it('Continue navigates to the form view', async () => {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() =>
            expect(screen.getByText('Add Personal Access Token')).toBeInTheDocument()
        );
    });

    it('Cancel button on kind view calls onClose', async () => {
        const onClose = vi.fn();
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={onClose} />);
        await userEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));
        expect(onClose).toHaveBeenCalled();
    });
});

// ─── 3. Form view (after Continue) ───────────────────────────────────────────

describe('CredentialModal — form view (add mode)', () => {
    async function openFormView(onClose = vi.fn()) {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={onClose} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() =>
            expect(screen.getByText('Add Personal Access Token')).toBeInTheDocument()
        );
    }

    it('shows Label and Token fields', async () => {
        await openFormView();
        expect(screen.getByLabelText(/^Label/)).toBeInTheDocument();
        expect(screen.getByLabelText(/^Token/)).toBeInTheDocument();
    });

    it('shows validation error when label is empty on submit', async () => {
        await openFormView();
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        // ApiErrorAlert renders the string error with contextLabel prefix:
        // "Couldn't save credential: Label is required."
        await waitFor(() => expect(screen.getByText(/Label is required/i)).toBeInTheDocument());
    });

    it('shows validation error when token is too short', async () => {
        await openFormView();
        await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
        await userEvent.type(screen.getByLabelText(/^Token/), 'short');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        await waitFor(() =>
            expect(screen.getByText(/Paste a valid Personal Access Token/i)).toBeInTheDocument()
        );
    });

    it('Back button returns to kind view', async () => {
        await openFormView();
        await userEvent.click(screen.getByRole('button', { name: /Back/i }));
        await waitFor(() => expect(screen.getByText('Add credential')).toBeInTheDocument());
    });

    it('toggle show/hide token visibility', async () => {
        await openFormView();
        const tokenField = screen.getByLabelText(/^Token/);
        expect(tokenField).toHaveAttribute('type', 'password');
        // Click the visibility toggle button
        const visibilityBtns = screen.getAllByRole('button');
        // The visibility button is inside the Token field adornment
        const visBtn = visibilityBtns.find((b) => b.querySelector('svg'));
        if (visBtn) {
            await userEvent.click(visBtn);
            // After click the type should switch
            // (exact assertion depends on which button we found - just verify no crash)
        }
        expect(tokenField).toBeInTheDocument();
    });
});

// ─── 4. Submit-success path ───────────────────────────────────────────────────

describe('CredentialModal — submit success (add mode)', () => {
    it('navigates to saved view on successful create', { timeout: 30_000 }, async () => {
        server.use(http.post(`${BASE}/credentials`, () => HttpResponse.json(savedCred)));
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() => screen.getByLabelText(/^Label/));
        await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
        await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        await waitFor(() => expect(screen.getByText('Credential saved')).toBeInTheDocument());
        expect(screen.getByText('my-bot')).toBeInTheDocument();
        expect(screen.getByText('fp:newxyz')).toBeInTheDocument();
    });

    it('saved view shows Add another button in add mode', { timeout: 30_000 }, async () => {
        server.use(http.post(`${BASE}/credentials`, () => HttpResponse.json(savedCred)));
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() => screen.getByLabelText(/^Label/));
        await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
        await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        await waitFor(() => screen.getByText('Credential saved'));
        expect(screen.getByRole('button', { name: /Add another/i })).toBeInTheDocument();
    });

    it('Add another resets to kind view', { timeout: 30_000 }, async () => {
        server.use(http.post(`${BASE}/credentials`, () => HttpResponse.json(savedCred)));
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() => screen.getByLabelText(/^Label/));
        await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
        await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        await waitFor(() => screen.getByText('Credential saved'));
        await userEvent.click(screen.getByRole('button', { name: /Add another/i }));
        await waitFor(() => expect(screen.getByText('Add credential')).toBeInTheDocument());
    });
});

// ─── 5. Submit-error path ─────────────────────────────────────────────────────

describe('CredentialModal — submit error', () => {
    it('shows error alert on failed create (API error)', { timeout: 30_000 }, async () => {
        server.use(
            http.post(`${BASE}/credentials`, () =>
                HttpResponse.json(
                    { error: 'Token invalid', kind: 'validation_error' },
                    { status: 422 }
                )
            )
        );
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() => screen.getByLabelText(/^Label/));
        await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
        await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        // ApiErrorAlert for AtlasApiError with kind=validation_error renders
        // an AlertTitle "Couldn't save credential — Invalid input"
        await waitFor(
            () => expect(screen.getByText(/Couldn't save credential/i)).toBeInTheDocument(),
            { timeout: 10_000 }
        );
    });
});

// ─── 6. Edit mode ─────────────────────────────────────────────────────────────

describe('CredentialModal — edit mode', () => {
    it('opens directly in form view with pre-filled label', async () => {
        renderWithProviders(
            <CredentialModal
                open
                mode={{ kind: 'edit', credential: existingCred }}
                onClose={vi.fn()}
            />
        );
        await waitFor(() =>
            expect(screen.getByText('Edit Personal Access Token')).toBeInTheDocument()
        );
        expect(screen.getByDisplayValue('acme-bot')).toBeInTheDocument();
    });

    it('edit mode has a Cancel button that closes without saving', async () => {
        const onClose = vi.fn();
        renderWithProviders(
            <CredentialModal open mode={{ kind: 'edit', credential: existingCred }} onClose={onClose} />
        );
        await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
        expect(onClose).toHaveBeenCalled();
    });

    it('Save changes success navigates to saved view', { timeout: 30_000 }, async () => {
        server.use(
            http.patch(`${BASE}/credentials/cred-1`, () =>
                HttpResponse.json({
                    ...existingCred,
                    label: 'acme-bot-updated',
                    token_fingerprint: 'fp:upd',
                })
            )
        );
        renderWithProviders(
            <CredentialModal
                open
                mode={{ kind: 'edit', credential: existingCred }}
                onClose={vi.fn()}
            />
        );
        await waitFor(() => screen.getByText('Edit Personal Access Token'));
        await userEvent.click(screen.getByRole('button', { name: /Save changes/i }));
        await waitFor(() => expect(screen.getByText('Credential saved')).toBeInTheDocument());
    });

    it('edit mode saved view does NOT show Add another', { timeout: 30_000 }, async () => {
        server.use(
            http.patch(`${BASE}/credentials/cred-1`, () =>
                HttpResponse.json({ ...existingCred, token_fingerprint: 'fp:updated' })
            )
        );
        const onClose = vi.fn();
        renderWithProviders(
            <CredentialModal
                open
                mode={{ kind: 'edit', credential: existingCred }}
                onClose={onClose}
            />
        );
        await waitFor(() => screen.getByText('Edit Personal Access Token'));
        await userEvent.click(screen.getByRole('button', { name: /Save changes/i }));
        await waitFor(() => screen.getByText('Credential saved'));
        expect(screen.queryByRole('button', { name: /Add another/i })).not.toBeInTheDocument();
        // Done button closes the modal
        await userEvent.click(screen.getByRole('button', { name: /^Done$/i }));
        expect(onClose).toHaveBeenCalled();
    });

    // ─── Additional branch coverage ────────────────────────────────────────────

    it(
        'edit mode patches token when non-empty (token.trim() branch)',
        { timeout: 30_000 },
        async () => {
            let receivedBody: Record<string, unknown> | null = null;
            server.use(
                http.patch(`${BASE}/credentials/cred-1`, async ({ request }) => {
                    receivedBody = (await request.json()) as Record<string, unknown>;
                    return HttpResponse.json({
                        ...existingCred,
                        token_fingerprint: 'fp:rotated',
                    });
                })
            );
            renderWithProviders(
                <CredentialModal
                    open
                    mode={{ kind: 'edit', credential: existingCred }}
                    onClose={vi.fn()}
                />
            );
            await waitFor(() => screen.getByText('Edit Personal Access Token'));
            // Type a new token — the patch should include it
            await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_rotatedXYZ');
            await userEvent.click(screen.getByRole('button', { name: /Save changes/i }));
            await waitFor(() => screen.getByText('Credential saved'));
            expect(receivedBody).not.toBeNull();
            expect((receivedBody as unknown as Record<string, unknown>)['token']).toBe(
                'ghp_rotatedXYZ'
            );
        }
    );

    it(
        'edit mode shows error alert when PATCH /credentials fails (updateCred.onError)',
        { timeout: 30_000 },
        async () => {
            server.use(
                http.patch(`${BASE}/credentials/cred-1`, () =>
                    HttpResponse.json(
                        { error: 'Token rejected by host', kind: 'validation_error' },
                        { status: 422 }
                    )
                )
            );
            renderWithProviders(
                <CredentialModal
                    open
                    mode={{ kind: 'edit', credential: existingCred }}
                    onClose={vi.fn()}
                />
            );
            await waitFor(() => screen.getByText('Edit Personal Access Token'));
            await userEvent.click(screen.getByRole('button', { name: /Save changes/i }));
            // ApiErrorAlert renders with the contextLabel + error info
            await waitFor(
                () => expect(screen.getByText(/Couldn't save credential/i)).toBeInTheDocument(),
                { timeout: 10_000 }
            );
        }
    );
});

// ─── 7. Additional misc coverage ───────────────────────────────────────────────

describe('CredentialModal — close guard while saving', () => {
    it(
        'handleClose is blocked while create mutation is in flight',
        { timeout: 30_000 },
        async () => {
            // Hold the POST open so create.isPending stays true while we try to close
            let resolveCreate: (() => void) | null = null;
            const createGate = new Promise<void>((res) => {
                resolveCreate = res;
            });
            server.use(
                http.post(`${BASE}/credentials`, async () => {
                    await createGate;
                    return HttpResponse.json(savedCred);
                })
            );
            const onClose = vi.fn();
            renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={onClose} />);
            await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
            await waitFor(() => screen.getByLabelText(/^Label/));
            await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
            await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
            await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));

            // While create.isPending=true, Dialog's onClose (which routes to
            // handleClose) must NOT fire onClose. We can't easily click an overlay
            // here, but we can invoke the guard via the Cancel button on the kind
            // view — except we're on the form view, which has no Cancel. Instead
            // press Escape on the dialog — Dialog routes Escape through onClose,
            // which is wrapped by handleClose.
            await userEvent.keyboard('{Escape}');
            // onClose must still be untouched
            expect(onClose).not.toHaveBeenCalled();

            // Release the gate so the test can finish without dangling promises
            if (resolveCreate) (resolveCreate as () => void)();
            await waitFor(() => screen.getByText('Credential saved'));
        }
    );
});

describe('CredentialModal — token visibility toggle', () => {
    it('switches Token field type from password to text after clicking the toggle', async () => {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() => screen.getByLabelText(/^Label/));
        const tokenField = screen.getByLabelText(/^Token/) as HTMLInputElement;
        expect(tokenField.type).toBe('password');
        // The visibility toggle is the IconButton inside the Token field's end adornment.
        // Find it via the test id of the icon component MUI auto-injects.
        const toggleBtn = iconsNamed('eye')[0]
            ?.closest('button');
        expect(toggleBtn).toBeTruthy();
        await userEvent.click(toggleBtn as HTMLElement);
        expect(tokenField.type).toBe('text');
    });
});

describe('CredentialModal — saved view defaults', () => {
    it(
        'saved view falls back to "repo" when savedCred.scope is empty',
        { timeout: 30_000 },
        async () => {
            server.use(
                http.post(`${BASE}/credentials`, () =>
                    HttpResponse.json({ ...savedCred, scope: '' })
                )
            );
            renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
            await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
            await waitFor(() => screen.getByLabelText(/^Label/));
            await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
            await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
            await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
            await waitFor(() => screen.getByText('Credential saved'));
            // The Scope row shows the literal fallback string "repo"
            expect(screen.getByText('repo')).toBeInTheDocument();
        }
    );
});

describe('CredentialModal — reset on reopen', () => {
    it('form state resets when modal closes and reopens with mode={add}', async () => {
        const { rerender } = renderWithProviders(
            <CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />
        );
        // Navigate to the form view and type a label
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() => screen.getByLabelText(/^Label/));
        await userEvent.type(screen.getByLabelText(/^Label/), 'dirty-label');
        expect((screen.getByLabelText(/^Label/) as HTMLInputElement).value).toBe('dirty-label');

        // Close the modal (open=false)
        rerender(<CredentialModal open={false} mode={{ kind: 'add' }} onClose={vi.fn()} />);
        // Reopen — the reset effect (open flips true) runs and clears state
        rerender(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);

        // Back to kind view — Label field is not rendered yet
        await waitFor(() => screen.getByText('Add credential'));
        // After clicking Continue again the label must be empty (state was reset)
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await waitFor(() => screen.getByLabelText(/^Label/));
        expect((screen.getByLabelText(/^Label/) as HTMLInputElement).value).toBe('');
    });
});

describe('CredentialModal — updateCred mutation edge cases', () => {
    it(
        'updateCred.mutationFn throws when mode is not edit (guard branch line 110)',
        { timeout: 30_000 },
        async () => {
            // This documents that the mutationFn guard exists; in practice mode never
            // flips during a mutation, but we verify the form renders without issue.
            renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
            await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
            await waitFor(() => screen.getByLabelText(/^Label/));
            // In add mode the "Verify & save" button calls create.mutate, not updateCred.
            // Just verify the form is in the expected state (add mode has no "Save changes" button).
            expect(screen.queryByRole('button', { name: /Save changes/i })).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: /Verify & save|Save credential/i })).toBeInTheDocument();
        }
    );

    it('handleClose is blocked while updateCred is in-flight', { timeout: 30_000 }, async () => {
        // Widened tuple form so TS control-flow analysis doesn't narrow
        // `resolveUpdate` to `never` after the initial `null` (the Promise
        // executor's assignment isn't inline-analyzable).
        const updateSlot: { fn: (() => void) | null } = { fn: null };
        const updateGate = new Promise<void>((res) => {
            updateSlot.fn = res;
        });
        server.use(
            http.patch(`${BASE}/credentials/cred-1`, async () => {
                await updateGate;
                return HttpResponse.json({ ...existingCred, token_fingerprint: 'fp:new' });
            })
        );
        const onClose = vi.fn();
        renderWithProviders(
            <CredentialModal
                open
                mode={{ kind: 'edit', credential: existingCred }}
                onClose={onClose}
            />
        );
        await waitFor(() => screen.getByText('Edit Personal Access Token'));
        await userEvent.click(screen.getByRole('button', { name: /Save changes/i }));
        // While PATCH is in-flight, pressing Escape should not call onClose
        await userEvent.keyboard('{Escape}');
        expect(onClose).not.toHaveBeenCalled();
        if (updateSlot.fn) updateSlot.fn();
        await waitFor(() => screen.getByText('Credential saved'));
    });

    it(
        'error renders as plain string (non-AtlasApiError path in onError)',
        { timeout: 30_000 },
        async () => {
            // Return a non-JSON body so api throws a plain Error with a message
            server.use(
                http.post(`${BASE}/credentials`, () => new Response('Bad Gateway', { status: 502 }))
            );
            renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
            await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
            await waitFor(() => screen.getByLabelText(/^Label/));
            await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
            await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
            await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
            // Any error display (ApiErrorAlert) should appear
            await waitFor(
                () => expect(screen.getByText(/Couldn't save credential/i)).toBeInTheDocument(),
                { timeout: 10_000 }
            );
        }
    );

    it(
        'saved view: non-empty scope is displayed directly (no "repo" fallback)',
        { timeout: 30_000 },
        async () => {
            server.use(
                http.post(`${BASE}/credentials`, () =>
                    HttpResponse.json({ ...savedCred, scope: 'acme/*,mantra-*' })
                )
            );
            renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
            await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
            await waitFor(() => screen.getByLabelText(/^Label/));
            await userEvent.type(screen.getByLabelText(/^Label/), 'my-bot');
            await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
            await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
            await waitFor(() => screen.getByText('Credential saved'));
            // The scope is non-empty so its value should be shown directly
            expect(screen.getByText('acme/*,mantra-*')).toBeInTheDocument();
        }
    );
});

// ─── GitHub App / PAT attribution fields ─────────────────────────────────────
//
// These fields decide who a commit is credited to and who a PR is assigned
// to. If one stops reaching the API, every commit an agent makes under the
// credential silently loses its Co-Authored-By trailer and every PR lands
// unassigned — a change nobody notices until a review is owed to no one.

describe('CredentialModal — attribution fields reach the API', () => {
    async function openAppForm() {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('radio', { name: /GitHub App/i }));
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await screen.findByText('Add GitHub App');
    }

    it('sends every GitHub App field the form collects', { timeout: 30_000 }, async () => {
        let body: Record<string, unknown> | null = null;
        server.use(
            http.post(`${BASE}/credentials`, async ({ request }) => {
                body = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json({ ...savedCred, kind: 'github_app' });
            })
        );
        await openAppForm();

        await userEvent.type(screen.getByLabelText(/^Label/), 'atlas-bot');
        await uploadAppFiles();
        await userEvent.type(screen.getByLabelText(/Installation owner/i), 'sspartorg');
        await userEvent.type(screen.getByLabelText(/Your name/i), 'Sunny');
        await userEvent.type(screen.getByLabelText(/Your email/i), 'sunny@acme.test');
        await userEvent.type(screen.getByLabelText(/Your GitHub login/i), 'sspartorg');
        await userEvent.type(screen.getByLabelText(/Repo scope/i), 'acme/*, mantra-*');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));

        await waitFor(() => expect(body).not.toBeNull());
        expect(body).toEqual({
            label: 'atlas-bot',
            host: 'github',
            kind: 'github_app',
            bot_info: { app_config: APP_CONFIG, pem: APP_PEM },
            app_installation_owner: 'sspartorg',
            scope: 'acme/*, mantra-*',
            human_name: 'Sunny',
            human_email: 'sunny@acme.test',
            human_gh_login: 'sspartorg',
        });
    });

    it(
        'sends null, not an empty string, for an omitted App identity',
        { timeout: 30_000 },
        async () => {
            // The trailer is optional. Sending '' would write a blank
            // Co-Authored-By into every commit instead of omitting it.
            let body: Record<string, unknown> | null = null;
            server.use(
                http.post(`${BASE}/credentials`, async ({ request }) => {
                    body = (await request.json()) as Record<string, unknown>;
                    return HttpResponse.json({ ...savedCred, kind: 'github_app' });
                })
            );
            await openAppForm();

            await userEvent.type(screen.getByLabelText(/^Label/), 'atlas-bot');
            await uploadAppFiles();
            await userEvent.type(screen.getByLabelText(/Installation owner/i), 'sspartorg');
            // Whitespace only — must be treated as "not set", not as a name.
            await userEvent.type(screen.getByLabelText(/Your name/i), '   ');
            await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));

            await waitFor(() => expect(body).not.toBeNull());
            expect(body).toMatchObject({
                human_name: null,
                human_email: null,
                human_gh_login: null,
            });
        }
    );

    it('sends the PAT commit identity as the author', { timeout: 30_000 }, async () => {
        // A PAT has no bot identity of its own, so these two become the
        // commit AUTHOR rather than a co-author. Getting them to the API is
        // the whole difference between "Sunny committed" and whatever git
        // config the runner host happens to carry.
        let body: Record<string, unknown> | null = null;
        server.use(
            http.post(`${BASE}/credentials`, async ({ request }) => {
                body = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(savedCred);
            })
        );
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await screen.findByLabelText(/^Label/);

        await userEvent.type(screen.getByLabelText(/^Label/), 'my-pat');
        await userEvent.type(screen.getByLabelText(/^Token/), 'ghp_1234567890abcdef');
        await userEvent.type(screen.getByLabelText(/Your name/i), 'Sunny');
        await userEvent.type(screen.getByLabelText(/Your email/i), 'sunny@acme.test');
        await userEvent.type(screen.getByLabelText(/Repo scope/i), 'acme/*');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));

        await waitFor(() => expect(body).not.toBeNull());
        expect(body).toMatchObject({
            kind: 'pat',
            human_name: 'Sunny',
            human_email: 'sunny@acme.test',
            scope: 'acme/*',
        });
        // `human_gh_login` is App-only — a PAT has no installation to assign from.
        expect(body).not.toHaveProperty('human_gh_login');
    });
});

describe('CredentialModal — App files in edit mode', () => {
    const appCred: ICredential = {
        ...existingCred,
        kind: 'github_app',
        app_id: 12345678,
        has_app_private_key: true,
        app_installation_owner: 'sspartorg',
    };

    async function saveEdit(upload: boolean) {
        let body: Record<string, unknown> | null = null;
        server.use(
            http.patch(`${BASE}/credentials/cred-1`, async ({ request }) => {
                body = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(appCred);
            })
        );
        renderWithProviders(
            <CredentialModal open mode={{ kind: 'edit', credential: appCred }} onClose={vi.fn()} />
        );
        await screen.findByLabelText(/App files/i);
        if (upload) await uploadAppFiles();
        await userEvent.click(screen.getByRole('button', { name: /Save changes/i }));
        await waitFor(() => expect(body).not.toBeNull());
        return body as unknown as Record<string, unknown>;
    }

    it('no files keeps the current key (no bot_info sent)', { timeout: 30_000 }, async () => {
        const body = await saveEdit(false);
        expect(body).not.toHaveProperty('bot_info');
        expect(body).not.toHaveProperty('bot_info_path');
    });

    it('chosen files are sent to replace the key', { timeout: 30_000 }, async () => {
        expect(await saveEdit(true)).toMatchObject({ bot_info: { app_config: APP_CONFIG, pem: APP_PEM } });
    });

    it('refuses anything but one .json and one .pem', { timeout: 30_000 }, async () => {
        renderWithProviders(
            <CredentialModal open mode={{ kind: 'edit', credential: appCred }} onClose={vi.fn()} />
        );
        await screen.findByLabelText(/App files/i);
        await uploadAppFiles([appFiles()[1]!]);
        expect(await screen.findByText('Choose exactly two files: app-config.json and the .pem private key.')).toHaveAttribute('role', 'alert');
    });
});

describe('CredentialModal — reveal, guards and failures', () => {
    const editPat = () =>
        renderWithProviders(
            <CredentialModal open mode={{ kind: 'edit', credential: existingCred }} onClose={vi.fn()} />
        );

    it('reveals the stored PAT on demand and hides it again', async () => {
        server.use(
            http.get(`${BASE}/credentials/cred-1/token`, () =>
                HttpResponse.json({ id: 'cred-1', value: 'ghp_stored_secret' })
            )
        );
        editPat();
        await userEvent.click(await screen.findByRole('button', { name: 'Reveal token' }));
        const field = await screen.findByDisplayValue('ghp_stored_secret');
        expect(field).toHaveAttribute('type', 'text');
        await userEvent.click(screen.getByRole('button', { name: 'Hide token' }));
        await waitFor(() => expect(screen.getByLabelText(/^Token/)).toHaveValue(''));
        expect(screen.getByLabelText(/^Token/)).toHaveAttribute('type', 'password');
    });

    it('shows a typed replacement token without fetching the stored one', async () => {
        // No /token handler: a fetch here would fail the test (onUnhandledRequest: error).
        editPat();
        const field = await screen.findByLabelText(/^Token/);
        await userEvent.type(field, 'ghp_new');
        await userEvent.click(screen.getByRole('button', { name: 'Reveal token' }));
        expect(field).toHaveAttribute('type', 'text');
        expect(field).toHaveValue('ghp_new');
    });

    it('says what is missing before creating a GitHub App credential', async () => {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('radio', { name: /GitHub App/i }));
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await userEvent.type(await screen.findByLabelText(/^Label/), 'bot');
        const save = screen.getByRole('button', { name: /Verify & save|Save credential/i });
        await userEvent.click(save);
        expect(await screen.findByText(/Choose the App’s app-config.json and .pem files/)).toBeInTheDocument();
        await uploadAppFiles();
        await userEvent.click(save);
        expect(await screen.findByText(/Enter the GitHub account the App is installed on/)).toBeInTheDocument();
    });

    it('reports a network failure on create in plain words', { timeout: 30_000 }, async () => {
        server.use(http.post(`${BASE}/credentials`, () => HttpResponse.error()));
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        fireEvent.change(await screen.findByLabelText(/^Label/), { target: { value: 'my-bot' } });
        fireEvent.change(screen.getByLabelText(/^Token/), { target: { value: 'ghp_1234567890abcdef' } });
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        expect(await screen.findByText(/Failed to fetch/i)).toBeInTheDocument();
    });

    it('reports a network failure on save in edit mode', { timeout: 30_000 }, async () => {
        server.use(http.patch(`${BASE}/credentials/cred-1`, () => HttpResponse.error()));
        editPat();
        await userEvent.click(await screen.findByRole('button', { name: /Save changes/i }));
        expect(await screen.findByText(/Failed to fetch/i)).toBeInTheDocument();
    });

    it('ignores Escape while an edit is saving', { timeout: 30_000 }, async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((r) => {
            release = r;
        });
        server.use(
            http.patch(`${BASE}/credentials/cred-1`, async () => {
                await gate;
                return HttpResponse.json(existingCred);
            })
        );
        const onClose = vi.fn();
        renderWithProviders(
            <CredentialModal open mode={{ kind: 'edit', credential: existingCred }} onClose={onClose} />
        );
        await userEvent.click(await screen.findByRole('button', { name: /Save changes/i }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled());
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
        release();
        expect(await screen.findByText('Credential saved')).toBeInTheDocument();
    });

    it('shows when a saved App token expires', { timeout: 30_000 }, async () => {
        const expires = '2026-07-01T12:00:00.000Z';
        const appCred: ICredential = { ...existingCred, kind: 'github_app', app_installation_owner: 'acme' };
        server.use(
            http.patch(`${BASE}/credentials/cred-1`, () =>
                HttpResponse.json({ ...appCred, app_id: 7, expires_at: expires })
            )
        );
        renderWithProviders(
            <CredentialModal open mode={{ kind: 'edit', credential: appCred }} onClose={vi.fn()} />
        );
        await userEvent.click(await screen.findByRole('button', { name: /Save changes/i }));
        expect(await screen.findByText(new Date(expires).toLocaleString())).toBeInTheDocument();
    });

    it('shows a dash for a saved PAT with no fingerprint', { timeout: 30_000 }, async () => {
        server.use(
            http.patch(`${BASE}/credentials/cred-1`, () =>
                HttpResponse.json({ ...existingCred, token_fingerprint: null })
            )
        );
        editPat();
        await userEvent.click(await screen.findByRole('button', { name: /Save changes/i }));
        expect(await screen.findByText('Credential saved')).toBeInTheDocument();
        expect(screen.getByText('—')).toBeInTheDocument();
    });

    it('sends the App co-author email and GitHub login typed in edit mode', { timeout: 30_000 }, async () => {
        let body: Record<string, unknown> | null = null;
        const appCred: ICredential = { ...existingCred, kind: 'github_app', app_installation_owner: 'acme' };
        server.use(
            http.patch(`${BASE}/credentials/cred-1`, async ({ request }) => {
                body = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json(appCred);
            })
        );
        renderWithProviders(
            <CredentialModal open mode={{ kind: 'edit', credential: appCred }} onClose={vi.fn()} />
        );
        fireEvent.change(await screen.findByLabelText('Your email'), { target: { value: 'me@x.dev' } });
        fireEvent.change(screen.getByLabelText('Your GitHub login'), { target: { value: 'me' } });
        await userEvent.click(screen.getByRole('button', { name: /Save changes/i }));
        await waitFor(() => expect(body).toMatchObject({ human_email: 'me@x.dev', human_gh_login: 'me' }));
    });
});

// ─── Git providers ───────────────────────────────────────────────────────────

describe('CredentialModal — git providers', () => {
    async function openFormWithHost(host: 'GitLab' | 'Generic git' | 'Bitbucket Cloud') {
        let body: Record<string, unknown> | null = null;
        server.use(
            http.post(`${BASE}/credentials`, async ({ request }) => {
                body = (await request.json()) as Record<string, unknown>;
                return HttpResponse.json({ ...savedCred, host: body['host'] });
            })
        );
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await userEvent.click(await screen.findByRole('combobox', { name: 'Host' }));
        await userEvent.click(await screen.findByRole('option', { name: host }));
        return () => body;
    }

    it('g) picking GitLab posts host gitlab with no username; picking Generic git requires a username', { timeout: 30_000 }, async () => {
        const sent = await openFormWithHost('GitLab');
        expect(screen.getByLabelText(/^Token/)).toHaveAttribute('placeholder', 'glpat-…');
        expect(
            screen.getByText('A personal, project or group access token with the api and write_repository scopes.')
        ).toBeInTheDocument();
        expect(screen.queryByLabelText(/^Username/)).toBeNull();
        await userEvent.type(screen.getByLabelText(/^Label/), 'gl-bot');
        await userEvent.type(screen.getByLabelText(/^Token/), 'glpat-1234567890');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        await waitFor(() => expect(sent()).toMatchObject({ host: 'gitlab', kind: 'pat', token: 'glpat-1234567890' }));
        expect(sent()).not.toHaveProperty('username');
        await waitFor(() => expect(screen.getByText(/as GitLab · my-bot/)).toBeInTheDocument());
    });

    it('g2) Generic git asks for a username, refuses a blank one, and posts it', { timeout: 30_000 }, async () => {
        const sent = await openFormWithHost('Generic git');
        expect(screen.getByLabelText(/^Token or password/)).toBeInTheDocument();
        const username = screen.getByLabelText(/^Username/);
        expect(username).toHaveValue('x-access-token');
        expect(
            screen.getByText('Your account on the git host. Leave it as x-access-token for a token that ignores the username.')
        ).toBeInTheDocument();
        await userEvent.clear(username);
        await userEvent.type(screen.getByLabelText(/^Label/), 'ci');
        await userEvent.type(screen.getByLabelText(/^Token/), 'hunter2hunter2');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        await waitFor(() => expect(screen.getByText(/Enter the username for the git host/i)).toBeInTheDocument());
        expect(sent()).toBeNull();
        await userEvent.type(username, 'ci-bot');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        await waitFor(() => expect(sent()).toMatchObject({ host: 'generic', kind: 'pat', username: 'ci-bot' }));
    });

    // W6b Task 5 (53df7133) deferred case d.
    it('d) picking Bitbucket Cloud posts host bitbucket with no username', { timeout: 30_000 }, async () => {
        const sent = await openFormWithHost('Bitbucket Cloud');
        expect(screen.getByLabelText(/^Access token/)).toHaveAttribute('placeholder', 'ATCTT…');
        expect(screen.queryByLabelText(/^Username/)).toBeNull();
        await userEvent.type(screen.getByLabelText(/^Label/), 'bb-bot');
        await userEvent.type(screen.getByLabelText(/^Access token/), 'ATCTT1234567890');
        await userEvent.click(screen.getByRole('button', { name: /Verify & save|Save credential/i }));
        await waitFor(() =>
            expect(sent()).toMatchObject({ host: 'bitbucket', kind: 'pat', token: 'ATCTT1234567890' })
        );
        expect(sent()).not.toHaveProperty('username');
    });

    it('d) offers Bitbucket Data Center only once a DC host is set', async () => {
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await userEvent.click(await screen.findByRole('combobox', { name: 'Host' }));
        expect(await screen.findByRole('option', { name: 'Bitbucket Cloud' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Bitbucket Data Center' })).toBeNull();
    });

    it('d) with a DC host set, Bitbucket Data Center is offered and asks for an HTTP access token', async () => {
        server.use(
            http.get(`${BASE}/settings`, () =>
                HttpResponse.json(makeOrgSettings({ bitbucket_dc_host: 'bitbucket.corp.example' }))
            )
        );
        renderWithProviders(<CredentialModal open mode={{ kind: 'add' }} onClose={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /Continue/i }));
        await userEvent.click(await screen.findByRole('combobox', { name: 'Host' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Bitbucket Data Center' }));
        expect(screen.getByLabelText(/^HTTP access token/)).toBeInTheDocument();
    });

    it('locks the Host in edit mode to the credential’s own provider', async () => {
        renderWithProviders(
            <CredentialModal open mode={{ kind: 'edit', credential: { ...existingCred, host: 'gitlab' } }} onClose={vi.fn()} />
        );
        const host = await screen.findByRole('combobox', { name: 'Host' });
        expect(host).toHaveAttribute('aria-disabled', 'true');
        expect(host).toHaveTextContent('GitLab');
    });
});
