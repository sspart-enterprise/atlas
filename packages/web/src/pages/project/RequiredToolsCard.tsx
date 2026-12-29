// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import { RUNNER_PROBED_TOOLS, RunnerToolNameSchema } from '@atlas/shared';
import { useProject, useUpdateProject } from '../../hooks/useProjects.js';
import { useRunners } from '../../hooks/useRunners.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { COLOR } from '../../theme/colors.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { TagsInput } from '../../components/TagsInput.js';
import { SspartText, SspartStack, SspartCard } from '@sspart/ui/layout';

import { TextLink } from '../../components/RouterLink.js';

const TOOL_RULE = 'Lowercase letters, digits and . _ + - (up to 40 characters).';

/** Toolchains a runner must report before this project's Tasks go to it. Project admins only. */
export function RequiredToolsCard({ projectId }: { projectId: string }) {
    const { canAdmin } = useProjectRole(projectId);
    const { data: project } = useProject(projectId);
    if (!canAdmin || !project) return null;
    return <RequiredToolsForm key={project.required_tools.join(',')} projectId={projectId} saved={project.required_tools} />;
}

function RequiredToolsForm({ projectId, saved }: { projectId: string; saved: string[] }) {
    const update = useUpdateProject();
    const { data: runners } = useRunners('mine');
    const [tools, setTools] = useState<string[]>(saved);
    const bad = tools.filter((t) => !RunnerToolNameSchema.safeParse(t).success);
    const dirty = tools.join(',') !== saved.join(',');
    const mine = (runners ?? []).filter((r) => !r.revoked_at);
    return (
        <SspartCard
            as="section"
            sx={{
                mb: 1.5
            }}>
            <SspartText variant='h6' as='h2'>
                Required tools
            </SspartText>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mt: 0.25,
                    mb: 1
                }}>
                Tasks in this project only run on runners that have these. Runners report what they have on their page.
            </SspartText>
            {update.error && (
                <Box
                    sx={{
                        mb: 1
                    }}>
                    <SspartAlert tone="error">
                        {update.error.message}
                    </SspartAlert>
                </Box>
            )}
            <SspartStack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} sx={{ alignItems: { sm: 'flex-start' } }}>
                <Box sx={{ flex: 1, maxWidth: 520 }}>
                    <TagsInput
                        label="Required tools"
                        suggestions={[...RUNNER_PROBED_TOOLS]}
                        value={tools}
                        onChange={(v) => setTools([...new Set(v.map((t) => t.toLowerCase()))])}
                        error={bad.length > 0 ? `${bad.join(', ')}: ${TOOL_RULE}` : null}
                        hint="Pick or type a tool, then press Enter."
                    />
                </Box>
                <SspartButton
                    disabled={!dirty || bad.length > 0 || tools.length > 20 || update.isPending}
                    onClick={() => update.mutate({ id: projectId, data: { required_tools: tools } })}>
                    Save
                </SspartButton>
            </SspartStack>
            {saved.length > 0 && mine.length > 0 && (
                <Box component="ul" aria-label="My runners" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0 }}>
                    {mine.map((r) => {
                        const missing = saved.filter((t) => !r.capabilities?.tools || !Object.hasOwn(r.capabilities.tools, t));
                        return (
                            <Box component="li" key={r.id} sx={{ fontSize: 13, py: 0.125 }}>
                                <TextLink to={`/runners/${r.id}`} underline="hover">
                                    {r.name}
                                </TextLink>
                                {': '}
                                {missing.length === 0 ? (
                                    'has all'
                                ) : (
                                    <Box component="span" sx={{ color: COLOR.warning.fg }}>
                                        missing {missing.join(', ')}
                                    </Box>
                                )}
                            </Box>
                        );
                    })}
                </Box>
            )}
        </SspartCard>
    );
}
