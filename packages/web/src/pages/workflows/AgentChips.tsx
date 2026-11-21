import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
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
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, mt: 2 }}>
            {ids.map((id, i) => {
                const agent = agentsById.get(id);
                return (
                    <Box
                        key={`${id}-${i}`}
                        component="span"
                        sx={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 1.5,
                            height: 22,
                            px: 2,
                            borderRadius: '9999px',
                            fontSize: 11,
                            fontWeight: 500,
                            color: ATLAS_PALETTE.slate80,
                            background: ATLAS_PALETTE.white,
                            border: `1px ${agent ? 'solid' : 'dashed'} ${ATLAS_PALETTE.slate12}`,
                        }}
                    >
                        <Box
                            component="span"
                            sx={{
                                width: 6,
                                height: 6,
                                borderRadius: '50%',
                                background: agent?.accent_color ?? ATLAS_PALETTE.slate30,
                            }}
                        />
                        {agentLabel(id, agentsById)}
                    </Box>
                );
            })}
        </Box>
    );
}
