// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { memo } from 'react';
import Box from '@mui/material/Box';
import { Link as RouterLink } from 'react-router-dom';
import { InfoPanel, InfoRow, AgentChip } from '../../components/index.js';
import { COLOR } from '../../theme/colors.js';
import { useProjectHealth } from '../../hooks/useProjects.js';
import { useActiveRuns } from '../../hooks/useActiveRuns.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { formatSpan } from '../../utils/time.js';
import type { AgentSummary } from '../../api/types.js';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    projectId: string;
    activeAgents: AgentSummary[];
    /** Titles of the project's enabled guard-rail rules. */
    activeRuleTitles: string[];
    onEditGuardrails?: () => void;
}

function MonoValue({ children }: { children: React.ReactNode }) {
    return (
        <SspartText variant='caption' weight={500} mono as='p'>
            {children}
        </SspartText>
    );
}

/** "3 of 5", or a dash when there is nothing to count yet. */
function ofTotal(part: number, total: number): string {
    return total === 0 ? '—' : `${part} of ${total}`;
}

// The same delivery maths as the fleet page (`agent-scorecard.ts`), scoped to
// this project over 30 days. Counts carry their denominators and nothing is a
// percentage: a spec the Architect Reviewer sent back is the reviewer doing
// its job (ADR 0023), not a failure to rank.
function HealthPanel({ projectId }: { projectId: string }) {
    const { data, isLoading, error } = useProjectHealth(projectId);
    const caption = error
        ? `Could not load: ${error.message}`
        : !data
          ? ''
          : data.runs === 0
            ? 'No workflow runs in the last 30 days.'
            : `From ${data.runs} workflow run${data.runs === 1 ? '' : 's'} started in the last 30 days.`;
    const value = (text: string) => <MonoValue>{isLoading || !data ? '—' : text}</MonoValue>;

    return (
        <InfoPanel label="Health · 30 d">
            <InfoRow label="PRs merged">
                {value(ofTotal(data?.prs_merged ?? 0, data?.prs_opened ?? 0))}
            </InfoRow>
            <InfoRow label="Specs accepted first try">
                {value(ofTotal(data?.specs.accepted_first_try ?? 0, data?.specs.reviewed ?? 0))}
            </InfoRow>
            <InfoRow label="Median time to PR">
                {value(formatSpan(data?.median_s_to_pr ?? null))}
            </InfoRow>
            <InfoRow label="Tasks that needed you">
                {value(
                    data?.escalations.since === null ? '—' : String(data?.escalations.items ?? 0)
                )}
            </InfoRow>
            {caption && (
                <SspartText
                    variant='caption2'
                    tone='secondary'
                    as='p'
                    sx={{
                        mt: 0.75
                    }}>
                    {caption}
                </SspartText>
            )}
        </InfoPanel>
    );
}

export const ProjectRightRail = memo(function ProjectRightRail({
    projectId,
    activeAgents,
    activeRuleTitles,
    onEditGuardrails,
}: Props) {
    const { canAdmin } = useProjectRole(projectId);
    const joined = activeRuleTitles.join(' · ');
    const preview = joined.length > 140 ? `${joined.slice(0, 140)}…` : joined;
    const { agentIds: runningAgentIds } = useActiveRuns();

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <HealthPanel projectId={projectId} />

            <InfoPanel
                label="Active agents"
                headerRight={
                    <Box
                        component={RouterLink}
                        to="/agents"
                        sx={{
                            fontSize: 12,
                            color: COLOR.brand.fg,
                            textDecoration: 'none',
                            '&:hover': { textDecoration: 'underline' },
                        }}
                    >
                        All →
                    </Box>
                }
            >
                {activeAgents.length === 0 ? (
                    <SspartText variant='caption' tone='secondary' as='p'>
                        No agents assigned to this project yet.
                    </SspartText>
                ) : (
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        {activeAgents.map((w) => (
                            <Box
                                key={w.id}
                                sx={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 1,
                                    // minWidth: 0 lets the AgentChip's inner
                                    // ellipsis fire when name + designation
                                    // would otherwise push the row past the
                                    // rail. Without this, the chip's
                                    // intrinsic content width wins and the
                                    // panel scrolls horizontally.
                                    minWidth: 0,
                                }}
                            >
                                <Box sx={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                                    <AgentChip agent={w} size="sm" showName layout="stacked" />
                                </Box>
                                <SspartText
                                    variant='caption2'
                                    tone={runningAgentIds.has(w.id) ? 'success' : 'secondary'}
                                    mono
                                    as='p'
                                    sx={{
                                        flexShrink: 0
                                    }}>
                                    {runningAgentIds.has(w.id) ? 'running' : 'idle'}
                                </SspartText>
                            </Box>
                        ))}
                    </Box>
                )}
            </InfoPanel>

            <InfoPanel
                label="Guard-rails"
                headerRight={
                    <Box
                        component="button"
                        type="button"
                        onClick={onEditGuardrails}
                        sx={{
                            fontSize: 12,
                            color: COLOR.brand.fg,
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            '&:hover': { textDecoration: 'underline' },
                            '&:focus-visible': {
                                outline: `2px solid ${COLOR.brand.mark}`,
                                outlineOffset: 2,
                            },
                        }}
                    >
                        {canAdmin ? 'Edit →' : 'View →'}
                    </Box>
                }
            >
                <SspartText
                    variant='caption'
                    tone='secondary'
                    as='p'
                    sx={{
                        mb: 0.75
                    }}>
                    Rules every agent must respect inside this project.
                </SspartText>
                {activeRuleTitles.length === 0 ? (
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        as='p'
                        sx={{
                            fontStyle: 'italic'
                        }}>
                        No active rules.
                    </SspartText>
                ) : (
                    <SspartText
                        variant='caption2'
                        tone='secondary'
                        mono
                        as='p'
                        sx={{
                            background: COLOR.neutral.bg,
                            borderRadius: '6px',
                            p: 1,
                            whiteSpace: 'pre-wrap'
                        }}>
                        {preview}
                    </SspartText>
                )}
            </InfoPanel>
        </Box>
    );
});
