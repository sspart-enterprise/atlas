// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo } from 'react';
import Box from '@mui/material/Box';
import type { SdlcRole } from '@atlas/shared';
import { COLOR } from '../theme/colors.js';
import type { AgentSummary } from '../api/types.js';
import { SspartAutocomplete } from '@sspart/ui/inputs';
import { SspartText } from '@sspart/ui/layout';

// Searchable assignee picker used by TaskNew.
// Each row shows: accent dot + agent name + designation (or category fallback
// for the Owner row / agents missing designation). Search matches against
// both name and designation.

export interface AgentSelectOption {
    type: 'owner' | 'agent';
    id: string; // 'OWNER' for the owner row, agent.id otherwise
    name: string;
    designation: string;
    accent_color: string;
    suggested?: boolean;
}

interface Props {
    agents: AgentSummary[];
    /** Stable id value owned by the parent: 'OWNER', '' (unselected), or an agent id. */
    value: string;
    onChange: (value: string) => void;
    /** When provided, Owner appears as the first option with id 'OWNER'. */
    ownerName?: string | undefined;
    placeholder?: string | undefined;
    /** Names the field: the caller draws its own visual label. */
    ariaLabel?: string | undefined;
    /** Agents with this role_id are listed first under a "Suggested" group. */
    suggestedRole?: SdlcRole | undefined;
}

export function AgentSelect({
    agents,
    value,
    onChange,
    ownerName,
    placeholder,
    ariaLabel,
    suggestedRole,
}: Props) {
    const options = useMemo<AgentSelectOption[]>(() => {
        const opts: AgentSelectOption[] = [];
        if (ownerName) {
            opts.push({
                type: 'owner',
                id: 'OWNER',
                name: ownerName,
                designation: 'Owner',
                accent_color: COLOR.text.primary,
            });
        }
        const suggested: AgentSelectOption[] = [];
        for (const a of agents) {
            const opt: AgentSelectOption = {
                type: 'agent',
                id: a.id,
                name: a.name,
                designation: a.designation || 'AI',
                accent_color: a.accent_color,
            };
            if (suggestedRole && a.role_id === suggestedRole)
                suggested.push({ ...opt, suggested: true });
            else opts.push(opt);
        }
        return [...suggested, ...opts];
    }, [agents, ownerName, suggestedRole]);
    const hasSuggested = options.some((o) => o.suggested);

    const selected = options.find((o) => o.id === value) ?? null;

    return (
        <SspartAutocomplete
            aria-label={ariaLabel}
            placeholder={placeholder ?? 'Pick an assignee…'}
            options={options}
            value={selected}
            onChange={(v) => onChange(v?.id ?? '')}
            getLabel={(o) => o.name}
            searchText={(o) => `${o.name} ${o.designation}`}
            isEqual={(a, b) => a.id === b.id}
            {...(hasSuggested && {
                groupBy: (o: AgentSelectOption) => (o.suggested ? 'Suggested' : 'Everyone else'),
            })}
            // Owner is the neutral fallback, so with it in the list there is nothing to clear to.
            clearable={!ownerName}
            renderOption={(o) => (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <Box
                        sx={{
                            width: 14,
                            height: 14,
                            borderRadius: '50%',
                            background: o.accent_color,
                            flexShrink: 0,
                        }}
                    />
                    <Box sx={{ minWidth: 0 }}>
                        <SspartText variant='body3' weight={500}>{o.name}</SspartText>
                        <SspartText variant='caption2' tone='secondary' as='p'>
                            {o.designation}
                        </SspartText>
                    </Box>
                </Box>
            )}
        />
    );
}
