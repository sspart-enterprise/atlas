// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo } from 'react';
import Box from '@mui/material/Box';
import type { IAgent, IAgentRun } from '@atlas/shared';
import type { QualificationVerdict } from '../api/types.js';
import { COLOR } from '../theme/colors.js';

/** Short enough for a chip; the tooltip carries the sentence. */
const QUALIFICATION_CHIP: Record<QualificationVerdict, string> = {
    qualified: 'Qualified',
    running: 'Running',
    failing: 'Failing',
    stale: 'Stale',
    blocked: 'Blocked',
    never_run: 'Untested',
    no_tests: 'No tests',
};

const QUALIFICATION_HINT: Record<QualificationVerdict, string> = {
    qualified: 'Every test passed, on this configuration',
    running: 'A test run is in progress',
    failing: 'A test failed the last time it ran',
    stale: 'Passing, but on a configuration this agent no longer runs',
    blocked: 'The last run judged nothing — a broken environment, not a wrong answer',
    never_run: 'It has tests, and none has ever been run',
    no_tests: 'Nothing here has been proven',
};
import { AgentCardMenu, type AgentCardMenuActions } from '../pages/agents/AgentCardMenu.js';
import {
    agentStatusColor,
    agentStatusTextColor,
    agentSubtitle,
    getAgentView,
    getRuntimeStats,
    relativeTime,
    resolveAgentStatusLabel,
} from '../pages/agents/agentViewModel.js';
import { formatCostUsd } from '../utils/formatCost.js';
import { LiveDot } from './LiveDot.js';
import { keyActivate } from '../utils/keyActivate.js';

import { SspartIcon } from '@sspart/ui/icon';
import { iconFor } from '../theme/icons.js';

import { SspartTooltip } from '@sspart/ui/feedback';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    agent: IAgent;
    runs?: IAgentRun[];
    /** Ready + in-progress items assigned to this agent — the Queue page's count. */
    queueDepth?: number;
    isFavorite?: boolean;
    onToggleFavorite?: () => void;
    onClick?: () => void;
    menuActions?: AgentCardMenuActions;
    focused?: boolean;
    runtimeError?: boolean;
    /** When true, a small "Upgrade" pill is shown next to the agent name.
     *  Driven by the parent which compares marketplace_pulled_version against
     *  the catalog's current version. */
    upgradeAvailable?: boolean;
    /**
     * The suite verdict for this agent, if one has been fetched.
     *
     * A chip, never a sort key — see the comment at the render site.
     */
    qualification?: QualificationVerdict | undefined;
    /** Set by the parent when this agent's CLI binary isn't installed. */
    cliWarning?: string | null;
}

function hexToRgba(hex: string, alpha: number): string {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.replace('#', ''));
    if (!m || !m[1] || !m[2] || !m[3]) return hex;
    const r = parseInt(m[1], 16);
    const g = parseInt(m[2], 16);
    const b = parseInt(m[3], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function AgentCard({
    agent,
    runs,
    queueDepth = 0,
    isFavorite = false,
    onToggleFavorite,
    onClick,
    menuActions,
    focused = false,
    runtimeError = false,
    upgradeAvailable = false,
    qualification,
    cliWarning = null,
}: Props) {
    const view = useMemo(() => getAgentView(agent), [agent]);
    const stats = useMemo(() => getRuntimeStats(runs), [runs]);

    const isPaused = agent.status === 'inactive';
    // One definition, shared with the Queue page and the Agent Detail hero.
    // queueDepth counts Ready items, which exist before any run is queued.
    const statusLabel = resolveAgentStatusLabel(
        agent.status,
        stats.runningCount,
        stats.queuedCount + queueDepth,
        stats.lastRunErrored
    );
    const statusColor = agentStatusColor(statusLabel);

    const lastRunLabel = runtimeError
        ? 'last run —'
        : `last run ${stats.lastRunAt ? relativeTime(stats.lastRunAt) : '—'}`;

    function handleCardClick(e: React.MouseEvent<HTMLDivElement>) {
        // Guard against clicks that originated inside an open MUI Menu /
        // Popover overlay. The backdrop closes the menu, but the underlying
        // click event still reaches the card unless we filter it here.
        const target = e.target as HTMLElement | null;
        if (target?.closest('.MuiMenu-root, .MuiPopover-root, .MuiModal-root, .MuiBackdrop-root')) {
            return;
        }
        onClick?.();
    }

    return (
        <Box
            // The card is clickable by mouse; the name is its keyboard stop. A focusable card
            // around the favourite and menu buttons was nested-interactive (axe, WCAG 4.1.2).
            onClick={handleCardClick}
            sx={{
                position: 'relative',
                background: COLOR.bg.elevated,
                border: `1px solid ${focused ? COLOR.brand.mark : COLOR.border.base}`,
                outline: focused ? `2px solid ${COLOR.brand.mark}` : 'none',
                outlineOffset: focused ? '-2px' : 0,
                borderRadius: '12px',
                p: 1.5,
                cursor: 'pointer',
                transition: 'box-shadow 150ms ease, transform 150ms ease, border-color 150ms ease',
                display: 'flex',
                flexDirection: 'column',
                // Belt-and-suspenders: the card is a grid item with a
                // minmax(0, 1fr) column on every breakpoint, so it
                // shouldn't grow past its track. Keep minWidth: 0 here
                // anyway in case a future caller drops the minmax.
                minWidth: 0,
                maxWidth: '100%',
                overflow: 'hidden',
                '&:hover': {
                    boxShadow: '0 4px 12px rgba(0,0,14,.08)',
                    transform: 'translateY(-1px)',
                    borderColor: focused ? COLOR.brand.mark : COLOR.border.base,
                },
                '&:focus-visible': {
                    outline: `2px solid ${COLOR.brand.mark}`,
                    outlineOffset: '-2px',
                },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mb: 1 }}>
                <Box
                    sx={{
                        width: 36,
                        height: 36,
                        borderRadius: '8px',
                        background: hexToRgba(agent.accent_color, 0.12),
                        border: `1px solid ${hexToRgba(agent.accent_color, 0.24)}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                    }}
                >
                    <SspartIcon
                        name={iconFor(view.glyph)}
                        size={20}
                        style={{
                            color: agent.accent_color
                        }} />
                </Box>

                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                        <SspartText
                            variant='h6'
                            truncate
                            as='p'
                            title={agent.name}
                            {...keyActivate(onClick, 'link')}>
                            {agent.name}
                        </SspartText>
                        {upgradeAvailable && (
                            <SspartTooltip title="Marketplace upgrade available">
                                <Box
                                    sx={{
                                        flexShrink: 0,
                                        px: 0.5,
                                        height: 18,
                                        borderRadius: '9px',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        bgcolor: COLOR.warning.bg,
                                        color: COLOR.warning.text,
                                        fontSize: 10,
                                        fontWeight: 600
                                    }}
                                >
                                    Upgrade
                                </Box>
                            </SspartTooltip>
                        )}
                        {/* What this agent's own tests say. It is here because
                            "which of my 24 agents is unproven" was otherwise a
                            24-page click-through.

                            **Never sort the list by this.** ADR 0023: a
                            reviewer that correctly rejects scores worst on any
                            cross-agent average, and `3/3` beside `1/3` is one
                            small change away from being a ranking. The order is
                            the Owner's (favourites, then category, then name)
                            and stays that way. */}
                        {qualification && qualification !== 'qualified' && (
                            <SspartTooltip title={QUALIFICATION_HINT[qualification]}>
                                <Box
                                    sx={{
                                        flexShrink: 0,
                                        px: 0.5,
                                        height: 18,
                                        borderRadius: '9px',
                                        display: 'inline-flex',
                                        alignItems: 'center',

                                        bgcolor:
                                            qualification === 'failing'
                                                ? COLOR.error.bg
                                                : COLOR.neutral.bg,

                                        color:
                                            qualification === 'failing'
                                                ? COLOR.error.fg
                                                : COLOR.text.secondary,

                                        fontSize: 10,
                                        fontWeight: 600
                                    }}
                                >
                                    {QUALIFICATION_CHIP[qualification]}
                                </Box>
                            </SspartTooltip>
                        )}
                        {cliWarning && (
                            <SspartTooltip title={cliWarning}>
                                <Box
                                    sx={{
                                        flexShrink: 0,
                                        px: 0.5,
                                        height: 18,
                                        borderRadius: '9px',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        bgcolor: COLOR.warning.bg,
                                        color: COLOR.warning.text,
                                        fontSize: 10,
                                        fontWeight: 600
                                    }}
                                >
                                    CLI missing
                                </Box>
                            </SspartTooltip>
                        )}
                    </Box>
                    <SspartText
                        variant='caption2'
                        tone='secondary'
                        as='p'
                        sx={{
                            mt: '2px'
                        }}>
                        {agentSubtitle(agent)}
                    </SspartText>
                </Box>

                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                    {onToggleFavorite ? (
                        <SspartTooltip
                            title={isFavorite ? `Remove ${agent.name} from favorites` : `Add ${agent.name} to favorites`}>
                            <Box
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onToggleFavorite();
                                }}
                                {...keyActivate(onToggleFavorite)}
                                aria-label={isFavorite ? `Remove ${agent.name} from favorites` : `Add ${agent.name} to favorites`}
                                aria-pressed={isFavorite}
                                sx={{
                                    width: 28,
                                    height: 28,
                                    borderRadius: '6px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: 'pointer',
                                    color: isFavorite ? COLOR.warning.fg : COLOR.text.secondary,
                                    transition: 'color 150ms ease, background 150ms ease',
                                    '&:hover': {
                                        background: COLOR.neutral.bg,
                                        color: isFavorite
                                            ? COLOR.warning.fg
                                            : COLOR.text.secondary,
                                    },
                                }}
                            >
                                <SspartIcon name='star' size={18} />
                            </Box>
                        </SspartTooltip>
                    ) : null}
                    {menuActions ? (
                        <AgentCardMenu actions={{ ...menuActions, paused: isPaused }} name={agent.name} />
                    ) : null}
                </Box>
            </Box>

            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mb: 1.25,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden'
                }}>
                {view.description}
            </SspartText>

            <Box
                sx={{
                    display: 'grid',
                    // minmax(0, 1fr) is what lets the value column actually
                    // shrink — a plain `1fr` falls back to `min-width: auto`
                    // (content-based) for grid items, so a long Model name
                    // would push the whole card wider than its column.
                    gridTemplateColumns: 'auto minmax(0, 1fr)',
                    columnGap: 0.75,
                    rowGap: '4px',
                    p: '10px 12px',
                    minWidth: 0,
                    background: COLOR.neutral.bg,
                    borderRadius: '8px',
                    mb: 1.25,
                }}
            >
                {[
                    ['CLI', agent.cli],
                    ['Model', agent.model],
                    ['Effort', agent.effort],
                ].map(([k, v]) => (
                    <Box key={k} sx={{ display: 'contents' }}>
                        <SspartText
                            variant='caption2'
                            tone='secondary'
                            weight={500}
                            as='p'
                            sx={{
                                lineHeight: '18px'
                            }}>
                            {k}
                        </SspartText>
                        <SspartText
                            variant='caption2'
                            mono
                            truncate
                            as='p'
                            sx={{
                                lineHeight: '18px'
                            }}>
                            {v}
                        </SspartText>
                    </Box>
                ))}
            </Box>

            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 'auto' }}>
                {/* gap=1.5 (12px) clears the LiveDot ripple's ~7px overshoot
                    at peak scale (2.6x of the 9px dot) so the expanding ring
                    never visually collides with the "Running" label. */}
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    {statusLabel === 'Running' ? (
                        <LiveDot size={9} hex={statusColor} label={statusLabel} />
                    ) : (
                        <Box
                            sx={{
                                width: 8,
                                height: 8,
                                borderRadius: '9999px',
                                background: statusColor,
                            }}
                        />
                    )}
                    <SspartText
                        variant='caption'
                        weight={500}
                        as='p'
                        sx={{
                            color: agentStatusTextColor(statusLabel)
                        }}>
                        {statusLabel}
                    </SspartText>
                </Box>
                <SspartText variant='caption2' tone='secondary' as='p'>
                    queue {queueDepth}
                </SspartText>
                <SspartText variant='caption2' tone='secondary' as='p'>·</SspartText>
                <SspartText variant='caption2' tone='secondary' as='p'>
                    {lastRunLabel}
                </SspartText>
                {stats.totalCostThisMonthUsd != null && (
                    <>
                        <SspartText variant='caption2' tone='secondary' as='p'>
                            ·
                        </SspartText>
                        <SspartText variant='caption2' tone='secondary' as='p'>
                            {formatCostUsd(stats.totalCostThisMonthUsd)} (
                            {new Date().toLocaleString('default', { month: 'short' })})
                        </SspartText>
                    </>
                )}
            </Box>
        </Box>
    );
}
