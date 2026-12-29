// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import { InitialAvatar } from './InitialAvatar.js';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    agent: Pick<IAgent, 'name' | 'accent_color'> & { designation?: string };
    size?: 'xs' | 'sm' | 'md';
    showName?: boolean;
    /**
     * `'inline'` (default): name + designation on one line, dot-separated.
     * Right for inline prose contexts and mobile lists.
     *
     * `'stacked'`: name on the first line, designation below in smaller
     * muted text. Use on desktop tables (`WorkItemTable`, `TaskTable`) and
     * detail rails (`DetailsRailCard`) where the row has vertical room.
     * Falls back to a single name line when designation is empty (Owner
     * fallback chips, agents with no designation).
     */
    layout?: 'inline' | 'stacked';
}

export function AgentChip({ agent, size = 'md', showName = true, layout = 'inline' }: Props) {
    const avatarSize = size === 'xs' ? 16 : size === 'sm' ? 20 : 24;
    const avatarFontSize = size === 'xs' ? 9 : size === 'sm' ? 11 : 12;
    const nameFontSize = size === 'xs' ? 11 : size === 'sm' ? 12 : 13;
    const designationFontSize = size === 'xs' ? 9 : size === 'sm' ? 10 : 11;
    // `stack` controls the layout switch only — it doesn't gate on the
    // presence of a designation. Tables and detail rails pass
    // layout="stacked" for human owners too (who have no designation),
    // and the old `&& Boolean(agent.designation)` was falling back to the
    // inline path. That inline path colours the name with the user's
    // `accent_color`, which is `#2E2E2E` by default — invisible on the
    // dark-mode page background. Keep the stacked container and just omit
    // the designation row when it's empty.
    const stack = layout === 'stacked';
    const inlineLabel = agent.designation ? `${agent.name} · ${agent.designation}` : agent.name;

    return (
        <Box
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                // `flexShrink: 0` was preventing the chip from narrowing in
                // constrained parents (kanban cards), which kept the inner
                // Typography from ever triggering its ellipsis. `1` lets a
                // flex parent shrink the chip down to the avatar + ellipsis
                // when the column is narrow; `maxWidth: 100%` is the
                // fallback in non-flex parents (block containers).
                flexShrink: 1,
                minWidth: 0,
                maxWidth: '100%',
            }}
        >
            <InitialAvatar
                name={agent.name}
                color={agent.accent_color}
                size={avatarSize}
                fontSize={avatarFontSize}
            />
            {showName && stack ? (
                <Box sx={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <SspartText
                        weight={500}
                        truncate
                        sx={{
                            fontSize: nameFontSize
                        }}>
                        {agent.name}
                    </SspartText>
                    {agent.designation && (
                        <SspartText
                            tone='secondary'
                            truncate
                            sx={{
                                fontSize: designationFontSize
                            }}>
                            {agent.designation}
                        </SspartText>
                    )}
                </Box>
            ) : showName ? (
                <SspartText
                    weight={500}
                    truncate
                    sx={{
                        fontSize: nameFontSize,
                        lineHeight: 1,
                        minWidth: 0
                    }}
                    title={inlineLabel}>
                    {inlineLabel}
                </SspartText>
            ) : null}
        </Box>
    );
}
