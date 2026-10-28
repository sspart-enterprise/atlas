/**
 * The session, licence and runner hooks (Atlas Enterprise): what they fetch
 * and what each mutation leaves in the cache for the rest of the app.
 */
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { makeUser } from '../test-utils/factories.js';
import {
    CURRENT_USER_KEY,
    useAuthConfig,
    useCompleteSetup,
    useCurrentUser,
    useLogin,
    useLogout,
    useSetupStatus,
} from './useAuth.js';
import { useLicenseStatus, useUploadLicense } from './useLicense.js';
import { useRunnerMode, useRunners } from './useRunners.js';

const BASE = 'http://localhost:3000/api';

function setup() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    return { qc, wrapper };
}

const ada = makeUser({ id: 'u-ada', display_name: 'Ada' });

describe('useAuth', () => {
    it('reads setup status, auth config and the signed-in user', async () => {
        server.use(
            http.get(`${BASE}/setup/status`, () => HttpResponse.json({ needs_setup: true })),
            http.get(`${BASE}/auth/config`, () => HttpResponse.json({ org_name: 'Acme', local_login_enabled: true, oidc_enabled: false })),
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(ada)),
        );
        const { wrapper } = setup();
        const { result } = renderHook(() => ({ s: useSetupStatus(), c: useAuthConfig(), me: useCurrentUser() }), { wrapper });
        await waitFor(() => expect(result.current.me?.id).toBe('u-ada'));
        await waitFor(() => expect(result.current.s.data).toEqual({ needs_setup: true }));
        await waitFor(() => expect(result.current.c.data?.org_name).toBe('Acme'));
    });

    it('login caches the user; logout empties the whole cache', async () => {
        server.use(
            http.post(`${BASE}/auth/login`, () => HttpResponse.json(ada)),
            http.post(`${BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
        );
        const { qc, wrapper } = setup();
        qc.setQueryData(['projects'], []);
        const { result } = renderHook(() => ({ login: useLogin(), logout: useLogout() }), { wrapper });
        await act(() => result.current.login.mutateAsync({ email: 'ada@x.io', password: 'pw' }));
        expect(qc.getQueryData(CURRENT_USER_KEY)).toEqual(ada);
        await act(() => result.current.logout.mutateAsync());
        expect(qc.getQueryData(CURRENT_USER_KEY)).toBeUndefined();
        expect(qc.getQueryData(['projects'])).toBeUndefined();
    });

    it('completing setup marks setup done and signs the admin in', async () => {
        server.use(http.post(`${BASE}/setup`, () => HttpResponse.json(ada, { status: 201 })));
        const { qc, wrapper } = setup();
        const { result } = renderHook(() => useCompleteSetup(), { wrapper });
        await act(() =>
            result.current.mutateAsync({
                setup_token: 't',
                admin: { email: 'ada@x.io', display_name: 'Ada', password: 'a-long-password' },
                org_name: 'Acme',
                scheduling_timezone: 'UTC',
            }),
        );
        expect(qc.getQueryData(['setup', 'status'])).toEqual({ needs_setup: false });
        expect(qc.getQueryData(CURRENT_USER_KEY)).toEqual(ada);
    });
});

describe('useLicense', () => {
    it('reads the status and replaces it with what an upload returns', async () => {
        const before = { banner: null, read_only: false, expires_at: null, grace_ends_at: null, detail: null };
        const after = { ...before, expires_at: '2027-01-31T00:00:00.000Z' };
        server.use(
            http.get(`${BASE}/license`, () => HttpResponse.json(before)),
            http.put(`${BASE}/admin/license`, () => HttpResponse.json(after)),
        );
        const { wrapper } = setup();
        const { result } = renderHook(() => ({ s: useLicenseStatus(), up: useUploadLicense() }), { wrapper });
        await waitFor(() => expect(result.current.s.data).toEqual(before));
        await act(() => result.current.up.mutateAsync('key'));
        await waitFor(() => expect(result.current.s.data).toEqual(after));
    });
});

describe('useRunners', () => {
    it('reads my runners or every runner by scope', async () => {
        server.use(
            http.get(`${BASE}/runners`, () => HttpResponse.json([{ id: 'mine' }])),
            http.get(`${BASE}/admin/runners`, () => HttpResponse.json([{ id: 'all' }])),
        );
        const { wrapper } = setup();
        const { result } = renderHook(() => ({ mine: useRunners('mine'), all: useRunners('all') }), { wrapper });
        await waitFor(() => expect(result.current.mine.data).toEqual([{ id: 'mine' }]));
        await waitFor(() => expect(result.current.all.data).toEqual([{ id: 'all' }]));
    });

    it.each([
        ['runner', true],
        ['local', false],
    ] as const)('is in runner mode only when the server executes on runners (%s)', async (execution, expected) => {
        server.use(
            http.get(`${BASE}/auth/config`, () =>
                HttpResponse.json({ org_name: 'Acme', local_login_enabled: true, oidc_enabled: false, execution }),
            ),
        );
        const { wrapper } = setup();
        const { result } = renderHook(() => ({ mode: useRunnerMode(), cfg: useAuthConfig() }), { wrapper });
        await waitFor(() => expect(result.current.cfg.isSuccess).toBe(true));
        expect(result.current.mode).toBe(expected);
    });
});
