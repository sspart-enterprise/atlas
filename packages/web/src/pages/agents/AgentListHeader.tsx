// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Link as RouterLink } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader.js';
import { SspartButton } from '@sspart/ui/button';

import Box from '@mui/material/Box';

interface Props {
    installedCount: number;
    categoryCount: number;
    /** Absent for members: Add Agent is hidden (POST /api/agents is org_admin). */
    onAdd?: () => void;
    onImport?: () => void;
    /** GET /api/agents/performance is org_admin. */
    showPerformance?: boolean;
}

export function AgentListHeader({
    installedCount,
    categoryCount,
    onAdd,
    onImport,
    showPerformance = true,
}: Props) {
    const subtitle =
        installedCount === 0
            ? '0 installed'
            : `${installedCount} installed · ${categoryCount} ${categoryCount === 1 ? 'category' : 'categories'}`;
    return (
        <PageHeader
            icon="smart_toy"
            title="Agents"
            subtitle={<>{subtitle}</>}
            actions={
                <>
                    {showPerformance && (
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            component={RouterLink}
                            to="/agents/performance"
                            icon='activity'
                        >
                            Fleet performance
                        </SspartButton>
                    )}
                    {onImport && (
                        <Box
                            sx={{
                                display: { xs: 'none', md: 'inline-flex' }
                            }}>
                            <SspartButton
                                tone='neutral'
                                variant='outline'
                                icon='upload'
                                onClick={onImport}
                            >Import zip
                                                        </SspartButton>
                        </Box>
                    )}
                    {onAdd && (
                        <Box
                            sx={{
                                display: { xs: 'none', md: 'inline-flex' }
                            }}>
                            <SspartButton icon='plus' onClick={onAdd}>Add Agent
                                                        </SspartButton>
                        </Box>
                    )}
                </>
            }
        />
    );
}
