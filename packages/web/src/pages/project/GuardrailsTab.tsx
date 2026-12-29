// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense, lazy } from 'react';
import Box from '@mui/material/Box';
import type { IProject } from '@atlas/shared';
import { useProjectGuardrailScripts } from '../../hooks/useProjectGuardrails.js';
import { SspartSkeleton } from '@sspart/ui/loading';

const ProjectGuardrailsBody = lazy(() =>
    import('../ProjectGuardrails.js').then((m) => ({ default: m.ProjectGuardrailsBody }))
);

interface Props {
    project: IProject;
}

export function GuardrailsTab({ project }: Props) {
    // Start the scripts read alongside the body's chunk download instead of
    // after it (the rules are already fetched by ProjectDetail); the body
    // reads both from the same cache.
    useProjectGuardrailScripts(project.id);
    return (
        <Suspense
            fallback={
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                    <SspartSkeleton variant='rect' height={120} />
                    <SspartSkeleton variant='rect' height={300} />
                </Box>
            }
        >
            <ProjectGuardrailsBody projectId={project.id} projectName={project.name} />
        </Suspense>
    );
}
