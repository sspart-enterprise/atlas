// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { makeWrapper } from '../test-utils/renderWithProviders.js';
import {
    useAsanaConnected,
    useAtlassianConnected,
    useAzdoConnected,
    useConnections,
    useDisconnect,
    useGithubConnected,
    useLinearConnected,
    useOAuthApps,
    useUpdateOAuthApps,
} from './useConnections.js';

const API = 'http://localhost:3000/api';

describe('useConnections', () => {
    it('says which providers the caller has connected', async () => {
        server.use(
            http.get(`${API}/me/connections`, () =>
                HttpResponse.json([
                    { provider: 'atlassian', connected: true },
                    { provider: 'github', connected: false },
                    { provider: 'azure_devops', connected: true },
                    { provider: 'linear', connected: true },
                ]),
            ),
        );
        const { result } = renderHook(
            () => ({
                atlassian: useAtlassianConnected(),
                github: useGithubConnected(),
                azdo: useAzdoConnected(),
                linear: useLinearConnected(),
                asana: useAsanaConnected(),
            }),
            { wrapper: makeWrapper() },
        );
        await waitFor(() => expect(result.current.atlassian).toBe(true));
        expect(result.current).toEqual({ atlassian: true, github: false, azdo: true, linear: true, asana: false });
    });

    it('disconnecting a provider refetches the list', async () => {
        let connected = true;
        server.use(
            http.get(`${API}/me/connections`, () => HttpResponse.json([{ provider: 'asana', connected }])),
            http.delete(`${API}/me/connections/asana`, () => {
                connected = false;
                return new HttpResponse(null, { status: 204 });
            }),
        );
        const { result } = renderHook(() => ({ list: useConnections(), asana: useAsanaConnected(), disconnect: useDisconnect() }), { wrapper: makeWrapper() });
        await waitFor(() => expect(result.current.asana).toBe(true));
        await act(() => result.current.disconnect.mutateAsync('asana'));
        await waitFor(() => expect(result.current.asana).toBe(false));
    });
});

describe('the org OAuth apps', () => {
    it('reads them, and a save replaces the cached copy and refetches the connections', async () => {
        let saved: unknown = null;
        let connectionReads = 0;
        server.use(
            http.get(`${API}/admin/oauth-apps`, () => HttpResponse.json({ github: { client_id: 'old', configured: true } })),
            http.put(`${API}/admin/oauth-apps`, async ({ request }) => {
                saved = await request.json();
                return HttpResponse.json({ github: { client_id: 'new', configured: true } });
            }),
            http.get(`${API}/me/connections`, () => {
                connectionReads++;
                return HttpResponse.json([]);
            }),
        );
        const { result } = renderHook(() => ({ apps: useOAuthApps(), list: useConnections(), update: useUpdateOAuthApps() }), { wrapper: makeWrapper() });
        await waitFor(() => expect(result.current.apps.data).toMatchObject({ github: { client_id: 'old' } }));
        await waitFor(() => expect(connectionReads).toBe(1));
        await act(() => result.current.update.mutateAsync({ github: { client_id: 'new' } } as never));
        expect(saved).toEqual({ github: { client_id: 'new' } });
        await waitFor(() => expect(result.current.apps.data).toMatchObject({ github: { client_id: 'new' } }));
        await waitFor(() => expect(connectionReads).toBe(2));
    });
});
