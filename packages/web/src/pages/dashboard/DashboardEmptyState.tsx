// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import { lazyNamed } from '../../utils/lazyNamed.js';
import { useAgents } from '../../hooks/useAgents.js';
import { useCredentials } from '../../hooks/useCredentials.js';

import { SspartAlert, SspartEmptyState } from '@sspart/ui/feedback';

import { SspartButton } from '@sspart/ui/button';
import { SspartStack } from '@sspart/ui/layout';

const NewProjectModal = lazyNamed(
    () => import('../projects/NewProjectModal.js'),
    'NewProjectModal'
);

interface IDashboardEmptyStateProps {
    ownerFirstName: string;
    /** The Get started card, placed after the page's h1. */
    getStarted?: ReactNode;
}

export function DashboardEmptyState({
    ownerFirstName: _ownerFirstName,
    getStarted,
}: IDashboardEmptyStateProps) {
    const navigate = useNavigate();
    const [newProjectOpen, setNewProjectOpen] = useState(false);
    const { data: agents } = useAgents();
    // F-007 — this hint used to render unconditionally, telling an Owner who
    // already has credentials to go and add one. The agents hint below was
    // already conditioned; credentials simply were not.
    const { data: credentials } = useCredentials();
    // Only hide the hint once we positively know a credential exists.
    // While the query is still loading, `credentials` is undefined and the
    // hint shows — the pre-F-007 behaviour — so it never flashes in late.
    const noCredentials = (credentials?.length ?? 0) === 0;
    const noAgents = agents?.length === 0;
    const linkSx = { color: COLOR.brand.fg, cursor: 'pointer', fontWeight: 500 } as const;

    return (
        <>
            <SspartStack sx={{ maxWidth: 720, mx: 'auto' }}>
                <SspartEmptyState
                    titleAs='h1'
                    size='page'
                    icon='folder-open'
                    title="No projects yet."
                    description={
                        <>
                            Point Atlas at a repository on GitHub, GitLab, Bitbucket or any HTTPS git
                            host. The clone and every Task run on your runner, with your own git and CLI
                            logins.
                        </>
                    }
                    action={
                        <SspartButton icon='plus' onClick={() => setNewProjectOpen(true)}>
                            New Project
                        </SspartButton>
                    } />
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    {getStarted && <Box sx={{ textAlign: 'left' }}>{getStarted}</Box>}
                    {noCredentials && (
                        <SspartAlert>
                            <Box component="span" sx={{ fontWeight: 600 }}>
                                No credentials yet?
                            </Box>{' '}
                            Add a Personal Access Token or GitHub App in{' '}
                            <Box
                                component="a"
                                onClick={() => navigate('/admin/credentials')}
                                sx={linkSx}
                            >
                                Admin → Service credentials
                            </Box>{' '}
                            first. Atlas encrypts them with AES-256-GCM and never writes them to
                            disk in plaintext.
                        </SspartAlert>
                    )}
                    {noAgents && (
                        <SspartAlert>
                            <Box component="span" sx={{ fontWeight: 600 }}>
                                No agents yet?
                            </Box>{' '}
                            Install them from{' '}
                            <Box
                                component="a"
                                onClick={() => navigate('/agents/marketplace')}
                                sx={linkSx}
                            >
                                Agents → Marketplace
                            </Box>
                            .
                        </SspartAlert>
                    )}
                </Box>
            </SspartStack>
            {newProjectOpen && (
                <Suspense fallback={null}>
                    <NewProjectModal
                        open={newProjectOpen}
                        onClose={() => setNewProjectOpen(false)}
                    />
                </Suspense>
            )}
        </>
    );
}
