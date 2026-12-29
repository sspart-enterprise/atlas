// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { Link as RouterLink } from 'react-router-dom';
import { COLOR } from '../../theme/colors.js';
import { useCredentials } from '../../hooks/useCredentials.js';

import { SspartAlert, SspartEmptyState } from '@sspart/ui/feedback';

import { SspartButton } from '@sspart/ui/button';
import { SspartStack } from '@sspart/ui/layout';

interface IProjectsEmptyStateProps {
    onNewProject: () => void;
}

export function ProjectsEmptyState({ onNewProject }: IProjectsEmptyStateProps) {
    // F-007 — this hint rendered unconditionally, telling an Owner who already
    // has a credential to go and add one, and naming a PAT even when the saved
    // credential is a GitHub App.
    const { data: credentials } = useCredentials();
    // Only hide the hint once we positively know a credential exists.
    // While the query is still loading, `credentials` is undefined and the
    // hint shows — the pre-F-007 behaviour — so it never flashes in late.
    const noCredentials = (credentials?.length ?? 0) === 0;
    return (
        <SspartStack sx={{ maxWidth: 720, mx: 'auto' }}>
            <SspartEmptyState
                titleAs='h1'
                size='page'
                icon='folder-open'
                title="No projects yet."
                description={
                    <>
                        A project holds your Tasks and the repos they work on. Create one, then add its
                        repos — Atlas clones each into your workspace folder in the background.
                    </>
                }
                action={
                    <SspartButton icon='plus' onClick={onNewProject}>
                        New Project
                    </SspartButton>
                } />
            {noCredentials ? (
                <SspartAlert icon='info'>
                    <Box component="span" sx={{ fontWeight: 600 }}>
                        Cloning a private repo?
                    </Box>{' '}Add a credential in{' '}
                    <Box
                        component={RouterLink}
                        to="/admin/credentials"
                        sx={{
                            color: COLOR.brand.fg,
                            fontWeight: 500,
                        }}
                    >
                        Admin → Service credentials
                    </Box>{' '}before you add the repo. Atlas encrypts it with AES-256-GCM and never writes
                                            it to disk in plaintext.
                                        </SspartAlert>
            ) : undefined}
        </SspartStack>
    );
}
