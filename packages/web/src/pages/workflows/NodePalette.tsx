// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import { SearchTextInput } from '../../components/SearchTextInput.js';
import { COLOR } from '../../theme/colors.js';
import type { AgentSummary } from '../../api/types.js';
import { SspartIcon } from '@sspart/ui/icon';

import { iconFor } from '../../theme/icons.js';
import { SspartText } from '@sspart/ui/layout';

export const PALETTE_MIME = 'application/x-atlas-workflow-node';

export interface IPaletteItem {
    type: 'agent' | 'owner' | 'subtasks' | 'script' | 'foreach' | 'condition' | 'http' | 'extract' | 'end';
    agent_id?: string;
}

interface ChipProps {
    item: IPaletteItem;
    label: string;
    icon: string;
    color: string;
    onAdd: (item: IPaletteItem) => void;
}

function PaletteChip({ item, label, icon, color, onAdd }: ChipProps) {
    return (
        <Box
            role="button"
            tabIndex={0}
            draggable
            aria-label={`Add ${label}`}
            onDragStart={(e) => {
                e.dataTransfer.setData(PALETTE_MIME, JSON.stringify(item));
                e.dataTransfer.effectAllowed = 'move';
            }}
            // Click adds at the canvas centre — the only way in on touch
            // screens, where HTML5 drag-and-drop doesn't fire.
            onClick={() => onAdd(item)}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onAdd(item);
            }}
            sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                px: 1.25,
                py: 1,
                borderRadius: '8px',
                border: `1px solid ${COLOR.border.base}`,
                background: COLOR.bg.elevated,
                cursor: 'grab',
                minWidth: 0,
                flexShrink: 0,
                transition: 'border-color 120ms ease, background 120ms ease',
                '&:hover': { borderColor: COLOR.border.control, background: COLOR.neutral.bg },
                '&:active': { cursor: 'grabbing' },
            }}
        >
            <Box
                component="span"
                sx={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }}
            />
            <SspartText
                variant='caption'
                weight={500}
                truncate
                as='p'
                sx={{
                    flex: 1
                }}>
                {label}
            </SspartText>
            <SspartIcon
                name={iconFor(icon)}
                size={16}
                style={{
                    color: COLOR.text.secondary
                }} />
        </Box>
    );
}

function Heading({ children }: { children: string }) {
    return (
        <SspartText
            variant='caption'
            tone='secondary'
            sx={{
                display: 'block',
                mt: 0.5
            }}>
            {children}
        </SspartText>
    );
}

interface PaletteProps {
    agents: AgentSummary[];
    /** Sub-tasks steps belong to workflows that run on a Task. */
    showSubtasks: boolean;
    /** For-each steps loop over a project's repos, so only project workflows get one. */
    showForeach?: boolean;
    onAdd: (item: IPaletteItem) => void;
}

export function NodePalette({ agents, showSubtasks, showForeach = true, onAdd }: PaletteProps) {
    const [q, setQ] = useState('');
    const needle = q.trim().toLowerCase();
    const shown = agents.filter((a) => !needle || a.name.toLowerCase().includes(needle));
    return (
        <Box
            aria-label="Node palette"
            sx={{
                display: 'flex',
                flexDirection: 'column',
                gap: 0.75,
                p: 1.5,
                borderRadius: '12px',
                border: `1px solid ${COLOR.border.base}`,
                background: COLOR.bg.elevated,
                minHeight: 0,
                minWidth: 0,
                flex: 1,
                overflow: 'hidden',
            }}
        >
            <Heading>Flow</Heading>
            <PaletteChip
                item={{ type: 'owner' }}
                label="Task owner"
                icon="person"
                color={COLOR.warning.fg}
                onAdd={onAdd}
            />
            {showSubtasks && (
                <PaletteChip
                    item={{ type: 'subtasks' }}
                    label="Sub-tasks"
                    icon="checklist"
                    color={COLOR.brand.fg}
                    onAdd={onAdd}
                />
            )}
            <PaletteChip
                item={{ type: 'script' }}
                label="Script"
                icon="terminal"
                color={COLOR.warning.text}
                onAdd={onAdd}
            />
            {showForeach && (
                <PaletteChip
                    item={{ type: 'foreach' }}
                    label="For each repo"
                    icon="loop"
                    color={COLOR.brand.fg}
                    onAdd={onAdd}
                />
            )}
            <PaletteChip
                item={{ type: 'condition' }}
                label="Condition"
                icon="fork_right"
                color={COLOR.warning.fg}
                onAdd={onAdd}
            />
            <PaletteChip
                item={{ type: 'http' }}
                label="HTTP request"
                icon="http"
                color={COLOR.brand.fg}
                onAdd={onAdd}
            />
            <PaletteChip
                item={{ type: 'extract' }}
                label="Extract"
                icon="search"
                color={COLOR.warning.text}
                onAdd={onAdd}
            />
            <PaletteChip
                item={{ type: 'end' }}
                label="End"
                icon="flag"
                color={COLOR.success.fg}
                onAdd={onAdd}
            />
            <Heading>Agents</Heading>
            <SearchTextInput value={q} onChange={setQ} label="Search agents" minWidth={0} />
            <Box
                sx={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 0.75,
                    overflowY: 'auto',
                    minHeight: 0,
                }}
            >
                {shown.map((a) => (
                    <PaletteChip
                        key={a.id}
                        item={{ type: 'agent', agent_id: a.id }}
                        label={a.name}
                        icon="drag_indicator"
                        color={a.accent_color}
                        onAdd={onAdd}
                    />
                ))}
                {shown.length === 0 && (
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        as='p'
                        sx={{
                            py: 1
                        }}>
                        {agents.length === 0 ? 'No agents installed.' : 'No agents match.'}
                    </SspartText>
                )}
            </Box>
        </Box>
    );
}
