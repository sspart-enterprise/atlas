// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { makeWrapper } from '../test-utils/renderWithProviders.js';
import { issueSourceHooks } from './useGithubIssues.js';

const API = 'http://localhost:3000/api';

describe.each(['github', 'gitlab'] as const)('%s issue source hooks', (tracker) => {
    const hooks = issueSourceHooks(tracker);
    const base = `${API}/projects/p1/${tracker}-issue-sources`;

    it('updates and deletes a source on its own host path, refetching the list each time', async () => {
        let sources = [{ id: 3, labels: ['atlas'] }];
        const calls: string[] = [];
        server.use(
            http.get(base, () => HttpResponse.json(sources)),
            http.patch(`${base}/3`, async ({ request }) => {
                calls.push(`PATCH ${JSON.stringify(await request.json())}`);
                sources = [{ id: 3, labels: ['ready'] }];
                return HttpResponse.json(sources[0]);
            }),
            http.delete(`${base}/3`, () => {
                calls.push('DELETE');
                sources = [];
                return new HttpResponse(null, { status: 204 });
            }),
        );
        const { result } = renderHook(() => ({ list: hooks.useSources('p1'), update: hooks.useUpdate('p1'), remove: hooks.useDelete('p1') }), { wrapper: makeWrapper() });
        await waitFor(() => expect(result.current.list.data).toEqual([{ id: 3, labels: ['atlas'] }]));
        await act(() => result.current.update.mutateAsync({ id: 3, data: { labels: ['ready'] } }));
        await waitFor(() => expect(result.current.list.data).toEqual([{ id: 3, labels: ['ready'] }]));
        await act(() => result.current.remove.mutateAsync(3));
        await waitFor(() => expect(result.current.list.data).toEqual([]));
        expect(calls).toEqual(['PATCH {"labels":["ready"]}', 'DELETE']);
    });
});
