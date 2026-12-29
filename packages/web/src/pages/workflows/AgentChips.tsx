// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { agentLabel } from './labels.js';

// Its own module so the Marketplace can show a workflow's agents without
// loading the New workflow dialog.

export function AgentChips({
    ids,
    agentsById,
}: {
    ids: string[];
    agentsById: Map<string, Pick<IAgent, 'name' | 'accent_color'>>;
}) {
    return (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 1 }}>
            {ids.map((id, i) => {
                const agent = agentsById.get(id);
                return (
                    <Box
                        key={`${id}-${i}`}
                        component="span"
                        sx={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 0.75,
                            height: 22,
                            px: 1,
                            borderRadius: '9999px',
                            fontSize: 11,
                            fontWeight: 500,
                            color: COLOR.text.secondary,
                            background: COLOR.bg.elevated,
                            border: `1px ${agent ? 'solid' : 'dashed'} ${COLOR.border.base}`,
                        }}
                    >
                        <Box
                            component="span"
                            sx={{
                                width: 6,
                                height: 6,
                                borderRadius: '50%',
                                background: agent?.accent_color ?? COLOR.border.control,
                            }}
                        />
                        {agentLabel(id, agentsById)}
                    </Box>
                );
            })}
        </Box>
    );
}
