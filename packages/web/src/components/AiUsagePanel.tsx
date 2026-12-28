import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { formatCostUsd, formatTokenCount } from '../utils/formatCost.js';

// Compact "AI Usage" card used by both the agent-run detail page and the
// terminal-session history page. Renders four rows:
//
//   Cost              $0.1234
//   Context           1.2M    (0K new · 1.2M cached)
//   Output            45K
//   Cache created     0       (or the captured value)
//
// Inputs come from `agent_runs` / `cli_sessions` row columns; both tables
// expose the same shape (`total_cost_usd`, `input_tokens`,
// `output_tokens`, `cache_creation_tokens`, `cache_read_tokens`). The
// panel hides itself entirely when cost AND tokens are null (copilot
// interactive sessions, simulated runs, runs whose CLI crashed before
// emitting usage). Tokens without a cost (Codex) show Cost as "—". Caller can also
// short-circuit (e.g. AgentRunDetail also gates on `isSimulatedRun`).

export interface AiUsagePanelProps {
    total_cost_usd: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cache_creation_tokens: number | null;
    cache_read_tokens: number | null;
}

export function AiUsagePanel({
    total_cost_usd,
    input_tokens,
    output_tokens,
    cache_creation_tokens,
    cache_read_tokens,
}: AiUsagePanelProps) {
    if (total_cost_usd == null && input_tokens == null && output_tokens == null) return null;
    const rows: Array<{ label: string; value: string; sub?: string }> = [
        { label: 'Cost', value: formatCostUsd(total_cost_usd) },
        {
            label: 'Context',
            value: formatTokenCount((input_tokens ?? 0) + (cache_read_tokens ?? 0)),
            sub: `${formatTokenCount(input_tokens)} new · ${formatTokenCount(cache_read_tokens)} cached`,
        },
        { label: 'Output', value: formatTokenCount(output_tokens) },
        { label: 'Cache created', value: formatTokenCount(cache_creation_tokens) },
    ];
    return (
        <Box
            sx={{
                mt: 1,
                p: 1,
                background: COLOR.neutral.bg,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '8px',
            }}
        >
            <Typography
                sx={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: COLOR.text.secondary,
                    mb: 0.75
                }}
            >
                AI Usage
            </Typography>
            {rows.map(({ label, value, sub }) => (
                <Box key={label} sx={{ display: 'flex', alignItems: 'baseline', gap: 0.5, mb: 0.375 }}>
                    <Typography sx={{ fontSize: 11, color: COLOR.text.secondary, minWidth: 90 }}>
                        {label}
                    </Typography>
                    <Typography
                        sx={{
                            fontSize: 13,
                            fontWeight: 600,
                            fontFamily: font.mono,
                            color: COLOR.text.primary,
                        }}
                    >
                        {value}
                    </Typography>
                    {sub && (
                        <Typography
                            sx={{
                                fontSize: 11,
                                color: COLOR.text.secondary,
                                fontFamily: font.mono,
                            }}
                        >
                            ({sub})
                        </Typography>
                    )}
                </Box>
            ))}
        </Box>
    );
}
