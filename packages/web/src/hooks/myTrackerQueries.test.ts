// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { makeWrapper } from '../test-utils/renderWithProviders.js';
import { useDeleteMyJiraQuery, useMyJiraQuery } from './useJira.js';
import { useDeleteMyLinearQuery, useMyLinearQuery } from './useLinear.js';
import { useDeleteMyAsanaQuery, useMyAsanaQuery } from './useAsana.js';
import { useDeleteMyAzdoQuery, useMyAzdoQuery } from './useAzdo.js';

// A member's own query on a personal tracker source: a 404 reads as "none yet",
// any other error stays an error, and deleting it clears the cached query.
const API = 'http://localhost:3000/api';
const trackers = [
    { name: 'Jira', path: 'jira', useMine: useMyJiraQuery, useDelete: useDeleteMyJiraQuery, saved: { jql: 'assignee = currentUser()' } },
    { name: 'Linear', path: 'linear', useMine: useMyLinearQuery, useDelete: useDeleteMyLinearQuery, saved: { filter: '{}' } },
    { name: 'Asana', path: 'asana', useMine: useMyAsanaQuery, useDelete: useDeleteMyAsanaQuery, saved: { filter: '{"assignee":"me"}' } },
    { name: 'Azure DevOps', path: 'azdo', useMine: useMyAzdoQuery, useDelete: useDeleteMyAzdoQuery, saved: { wiql: 'SELECT 1' } },
] as const;

describe.each(trackers)('$name my-query hooks', ({ path, useMine, useDelete, saved }) => {
    it('reads a 404 as no query yet', async () => {
        server.use(http.get(`${API}/${path}/sources/7/my-query`, () => HttpResponse.json({ error: 'none' }, { status: 404 })));
        const { result } = renderHook(() => useMine(7), { wrapper: makeWrapper() });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(result.current.data).toBeNull();
    });

    it('keeps any other failure an error', async () => {
        server.use(http.get(`${API}/${path}/sources/7/my-query`, () => HttpResponse.json({ error: 'boom' }, { status: 500 })));
        const { result } = renderHook(() => useMine(7), { wrapper: makeWrapper() });
        await waitFor(() => expect(result.current.isError).toBe(true));
    });

    it('deleting the query empties the cached one', async () => {
        let deleted = false;
        server.use(
            http.get(`${API}/${path}/sources/7/my-query`, () => HttpResponse.json({ source_id: 7, workflow_id: null, ...saved })),
            http.delete(`${API}/${path}/sources/7/my-query`, () => {
                deleted = true;
                return new HttpResponse(null, { status: 204 });
            }),
        );
        const { result } = renderHook(() => ({ mine: useMine(7), remove: useDelete(7) }), { wrapper: makeWrapper() });
        await waitFor(() => expect(result.current.mine.data).toMatchObject(saved));
        await act(() => result.current.remove.mutateAsync());
        expect(deleted).toBe(true);
        await waitFor(() => expect(result.current.mine.data).toBeNull());
    });
});
