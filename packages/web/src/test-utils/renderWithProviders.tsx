// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import userEvent from '@testing-library/user-event';
import type { ReactElement, ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, type MemoryRouterProps } from 'react-router-dom';
import { render, type RenderOptions, type RenderResult, screen, within } from '@testing-library/react';
import type { IUser } from '@atlas/shared';
import { CURRENT_USER_KEY } from '../hooks/useAuth.js';
import { makeUser } from './factories.js';
import { AtlasTheme } from '../theme/AtlasTheme.js';

interface ProvidersProps {
    children: ReactNode;
    initialEntries?: MemoryRouterProps['initialEntries'];
    queryClient?: QueryClient;
}

// Mirrors the production provider stack: ThemeProvider → QueryClientProvider
// → MemoryRouter. A fresh QueryClient per render keeps tests
// isolated from each other's caches; pass a shared one explicitly when a test
// needs to verify cache invalidation across mutations.
function makeTestQueryClient() {
    return new QueryClient({
        defaultOptions: {
            queries: {
                retry: false,
                staleTime: 0,
                gcTime: 0,
                refetchOnMount: 'always',
                refetchOnWindowFocus: false,
                refetchOnReconnect: false,
            },
            mutations: { retry: false },
        },
    });
}

function AllProviders({ children, initialEntries, queryClient }: ProvidersProps) {
    const client = queryClient ?? makeTestQueryClient();

    // exactOptionalPropertyTypes: spread only when defined so we don't pass
    // `initialEntries: undefined` (which the strict optional contract rejects).
    const routerProps = initialEntries ? { initialEntries } : {};
    return (
        <AtlasTheme>
            <QueryClientProvider client={client}>
                <MemoryRouter {...routerProps}>
                    {children}
                </MemoryRouter>
            </QueryClientProvider>
        </AtlasTheme>
    );
}

export interface RenderWithProvidersOptions extends Omit<RenderOptions, 'wrapper'> {
    initialEntries?: MemoryRouterProps['initialEntries'];
    queryClient?: QueryClient;
    /** Signed in as this user from the first paint (seeds `useCurrentUser`), so role-gated controls render synchronously. */
    user?: IUser;
}

export function renderWithProviders(
    ui: ReactElement,
    { initialEntries, queryClient: givenClient, user, ...options }: RenderWithProvidersOptions = {}
): RenderResult {
    const queryClient = givenClient ?? (user ? makeTestQueryClient() : undefined);
    if (user && queryClient) {
        // gcTime 0 would drop the seed before a lazily mounted reader subscribes.
        queryClient.setQueryDefaults(CURRENT_USER_KEY, { gcTime: Infinity });
        queryClient.setQueryData(CURRENT_USER_KEY, user);
    }
    const providerProps = {
        ...(initialEntries ? { initialEntries } : {}),
        ...(queryClient ? { queryClient } : {}),
    };
    return render(ui, {
        wrapper: ({ children }) => <AllProviders {...providerProps}>{children}</AllProviders>,
        ...options,
    });
}

// For hook tests: a renderHook wrapper with the same provider stack.
export function makeWrapper(initialEntries?: MemoryRouterProps['initialEntries']) {
    return function Wrapper({ children }: { children: ReactNode }) {
        return <AllProviders initialEntries={initialEntries}>{children}</AllProviders>;
    };
}

/** `renderWithProviders` signed in as an org admin, for pages whose controls are org-admin only. */
export function renderAsAdmin(
    ui: ReactElement,
    options: RenderWithProvidersOptions = {}
): RenderResult {
    return renderWithProviders(ui, { user: makeUser(), ...options });
}

/** `renderWithProviders` signed in as an org member, who sees no org-admin controls. */
export function renderAsMember(
    ui: ReactElement,
    options: RenderWithProvidersOptions = {}
): RenderResult {
    return renderWithProviders(ui, { user: makeUser({ org_role: 'member' }), ...options });
}

/** A table row by something it says, e.g. an email address. */
export const findRow = (text: string) =>
    screen.findByRole('row', { name: new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });

/** Picks a row's action: its icon button, or the item in the row's menu. */
export async function rowAction(row: HTMLElement, label: string) {
    const button = within(row).queryByRole('button', { name: new RegExp(`^${label}\\b`) });
    if (button) return userEvent.click(button);
    await userEvent.click(within(row).getByRole('button', { name: /^More actions/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: label }));
}
