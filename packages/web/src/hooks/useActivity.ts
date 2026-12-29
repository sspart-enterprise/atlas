// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/api.js';
import type { IssueType } from '@atlas/shared';

export function useActivity(
    issueType: IssueType,
    issueId: string,
    opts: { enabled?: boolean } = {}
) {
    const { enabled = true } = opts;
    return useQuery({
        queryKey: ['activity', issueType, issueId],
        queryFn: () => api.activity.get(issueType, issueId),
        enabled: enabled && Boolean(issueId),
    });
}
