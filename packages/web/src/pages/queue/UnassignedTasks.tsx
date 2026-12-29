// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { ITask, IWorkflow } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { itemPath } from '../../utils/itemPath.js';
import { ShowMoreButton, usePaged } from '../../components/ShowMore.js';
import { SspartSelect } from '@sspart/ui/inputs';
import { SspartText } from '@sspart/ui/layout';

import { TextLink } from '../../components/RouterLink.js';

interface Props {
    tasks: ITask[];
    /** Workflows that take Tasks; each Task is offered its own project's. */
    workflows: IWorkflow[];
    projectName: (id: string) => string;
    onPick: (taskId: string, workflowId: string) => void;
    /** Viewers read the list but queue nothing. */
    mayPick: (task: ITask) => boolean;
}

export function UnassignedTasks({ tasks, workflows, projectName, onPick, mayPick }: Props) {
    const paged = usePaged(tasks);
    if (tasks.length === 0) return null;
    return (
        <Box component="section" aria-label="Needs a workflow" sx={{ mt: 4 }}>
            <SspartText variant='caption'>
                Needs a workflow{' '}
                <Box component="span" sx={{ fontFamily: font.mono }}>
                    {tasks.length}
                </Box>
            </SspartText>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mb: 1
                }}>
                No workflow will pick these Tasks up. Pick one to queue each — a draft is queued at
                the same time.
            </SspartText>
            <Box
                component="ul"
                sx={{
                    listStyle: 'none',
                    m: 0,
                    p: 0,
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '12px',
                }}
            >
                {paged.visible.map((t, i) => {
                    const options = workflows.filter((w) => w.project_id === t.project_id);
                    return (
                        <Box
                            component="li"
                            key={t.id}
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                flexWrap: 'wrap',
                                gap: 1,
                                px: 1.5,
                                py: 1,
                                borderTop: i === 0 ? 'none' : `1px solid ${COLOR.border.base}`,
                            }}
                        >
                            <TextLink
                                to={itemPath('task', t.id)}
                                underline="hover"
                                sx={{
                                    display: 'flex',
                                    gap: 0.75,
                                    minWidth: 0,
                                    flex: 1,
                                    color: COLOR.text.primary,
                                }}>
                                <Box
                                    component="span"
                                    sx={{
                                        fontFamily: font.mono,
                                        fontSize: 12,
                                        color: COLOR.text.secondary,
                                        flexShrink: 0,
                                    }}
                                >
                                    {t.id}
                                </Box>
                                <Box
                                    component="span"
                                    sx={{
                                        fontSize: 13,
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                    }}
                                >
                                    {t.title}
                                </Box>
                            </TextLink>
                            <SspartText variant='caption' tone='secondary' as='p'>
                                {projectName(t.project_id)}
                                {/* A Jira source with no workflow imports its Task as a
                                    draft (ADR 0016). Say so, or the row looks queued. */}
                                {t.status === 'draft' ? ' · Draft' : ''}
                            </SspartText>
                            {!mayPick(t) ? null : options.length === 0 ? (
                                <TextLink to="/workflows" sx={{ fontSize: 12 }}>
                                    Create a workflow
                                </TextLink>
                            ) : (
                                <Box
                                    sx={{
                                        minWidth: 160
                                    }}>
                                    <SspartSelect
                                        aria-label={`Workflow for ${t.id}`}
                                        value=""
                                        onChange={(v) => onPick(t.id, v)}
                                        options={[{
                                            value: "",
                                            label: 'Pick a workflow',
                                            disabled: true
                                        }, ...options.map((w) => (
                                            ({
                                                value: w.id,
                                                label: w.name
                                            })
                                        ))]} />
                                </Box>
                            )}
                        </Box>
                    );
                })}
            </Box>
            <ShowMoreButton remaining={paged.remaining} onMore={paged.more} />
        </Box>
    );
}
