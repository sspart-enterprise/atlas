// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { makeWrapper } from '../test-utils/renderWithProviders.js';
import { makeOrgSettings } from '../test-utils/factories.js';
import { useSettings, useUpdateOrgSettings } from './useSettings.js';

describe('useSettings', () => {
    it('fetches org settings', async () => {
        server.use(http.get('http://localhost:3000/api/settings', () => HttpResponse.json(makeOrgSettings())));
        const { result } = renderHook(() => useSettings(), { wrapper: makeWrapper() });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(result.current.data?.org_name).toBe('Acme');
    });
});

describe('useUpdateOrgSettings', () => {
    it('PATCHes /settings', async () => {
        server.use(
            http.patch('http://localhost:3000/api/settings', async ({ request }) => {
                expect(await request.json()).toEqual({ org_name: 'X' });
                return HttpResponse.json(makeOrgSettings({ org_name: 'X' }));
            }),
        );
        const { result } = renderHook(() => useUpdateOrgSettings(), { wrapper: makeWrapper() });
        const r = await result.current.mutateAsync({ org_name: 'X' });
        expect(r.org_name).toBe('X');
    });
});
