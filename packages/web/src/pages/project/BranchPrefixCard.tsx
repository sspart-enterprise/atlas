// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { font } from '@sspart/core/tokens';
import { useState } from 'react';
import Box from '@mui/material/Box';
import { BRANCH_PREFIX_RE_SOURCE, type IProject } from '@atlas/shared';
import { useUpdateProject } from '../../hooks/useProjects.js';
import { useToast } from '../../hooks/useToast.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    project: IProject;
}

const PREFIX_RE = new RegExp(BRANCH_PREFIX_RE_SOURCE);

/**
 * The first segment of every branch Atlas creates for this project. Only new
 * branches use it: runs and sessions already started keep the branch they have.
 */
export function BranchPrefixCard({ project }: Props) {
    const update = useUpdateProject();
    const toast = useToast();
    const [draft, setDraft] = useState(project.branch_prefix);
    const [error, setError] = useState<string | null>(null);

    const valid = PREFIX_RE.test(draft);
    const dirty = draft !== project.branch_prefix;

    async function save() {
        setError(null);
        try {
            await update.mutateAsync({ id: project.id, data: { branch_prefix: draft } });
            toast.show({ message: 'Branch prefix saved' });
        } catch (e) {
            // api.ts always throws an Error carrying the API's message.
            setError((e as Error).message);
        }
    }

    return (
        <Box sx={{ mb: 2.5 }}>
            <SspartText
                variant='h6'
                as='p'
                sx={{
                    mb: 0.25
                }}>
                Branch prefix
            </SspartText>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 1
                }}>
                New workflow and terminal branches start with this, e.g.{' '}
                <Box component="span" sx={{ fontFamily: font.mono }}>
                    {valid ? draft : project.branch_prefix}/wf/{project.issue_key_prefix}-12
                </Box>
                . Existing branches keep their names.
            </SspartText>
            <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'flex-start' }}>
                <Box sx={{ minWidth: 280 }}>
                    <SspartTextField
                        label="Branch prefix"
                        value={draft}
                        disabled={update.isPending}
                        error={!valid ? 'Lowercase letters, digits, ".", "_" or "-"; no slash' : error}
                        onChange={(v) => setDraft(v.trim())} />
                </Box>
                <SspartButton
                    onClick={() => void save()}
                    disabled={!dirty || !valid || update.isPending}>
                    Save
                </SspartButton>
            </Box>
        </Box>
    );
}
