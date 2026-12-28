import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { GUARDRAIL_SEVERITIES, GUARDRAIL_SEVERITY_META } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { GuardrailSeverityChip } from './GuardrailSeverityChip.js';

const MONO = '"JetBrains Mono", monospace';

export function GuardrailRightRail() {
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <RailCard title="How rules apply">
                <Typography
                    sx={{ fontSize: 11, color: COLOR.text.secondary, mb: 1, lineHeight: 1.55 }}
                >
                    Each rule is merged into the agent prompt as a numbered checklist. Agents must
                    check off violations before producing output.
                </Typography>
                {/* Always-dark "terminal" code block — both light and dark
                    themes show the same fixed dark surface so the example
                    reads as a markdown/config snippet, not as theme chrome.
                    The previous `ATLAS_PALETTE.slate` bg flipped to near-
                    white in dark mode, making the bright `#A3F7BF` green
                    text unreadable. Now: dark slate bg, muted gray body,
                    accent green ONLY on the `[BLOCK]` severity token. */}
                <Box
                    sx={{
                        bgcolor: '#0F172A',
                        color: '#CBD5E1',
                        fontFamily: MONO,
                        fontSize: 10.5,
                        lineHeight: 1.65,
                        p: 1,
                        borderRadius: '6px',
                        border: '1px solid rgba(255,255,255,.06)',
                        whiteSpace: 'pre-wrap',
                        '& .c-comment': { color: '#94A3B8' },
                        '& .c-heading': { color: '#E2E8F0', fontWeight: 600 },
                        '& .c-block': { color: '#FCA5A5', fontWeight: 600 },
                        '& .c-code': { color: '#FCD34D' },
                    }}
                >
                    <span className="c-comment">{`# Atlas Constitution\n…\n`}</span>
                    <span className="c-heading">{`## Git & Branches\n`}</span>
                    {`- `}
                    <span className="c-block">{`[BLOCK]`}</span>
                    {` Never run `}
                    <span className="c-code">{`\`git\n  push --force\``}</span>
                    {`.\n\nAgent output is then\nchecked against these\nbefore the run finishes.`}
                </Box>
            </RailCard>

            <RailCard title="Severity">
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                    {GUARDRAIL_SEVERITIES.map((sev) => (
                        <Box
                            key={sev}
                            sx={{
                                display: 'grid',
                                gridTemplateColumns: 'auto 1fr',
                                gap: 0.75,
                                alignItems: 'center',
                            }}
                        >
                            <GuardrailSeverityChip severity={sev} />
                            <Typography
                                sx={{
                                    fontSize: 11,
                                    color: COLOR.text.secondary,
                                    lineHeight: 1.5,
                                }}
                            >
                                {GUARDRAIL_SEVERITY_META[sev].description}
                            </Typography>
                        </Box>
                    ))}
                </Box>
            </RailCard>

            <RailCard title="Scope">
                <Row label="Agents" value="All agents" />
                <Row label="Projects" value="All projects" />
            </RailCard>
        </Box>
    );
}

function RailCard({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <Box
            sx={{
                bgcolor: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '10px',
                p: 1.5,
            }}
        >
            <Typography
                sx={{
                    fontSize: 10,
                    fontWeight: 600,
                    color: COLOR.text.secondary,
                    mb: 1
                }}
            >
                {title}
            </Typography>
            {children}
        </Box>
    );
}

function Row({ label, value }: { label: string; value: string }) {
    return (
        <Box
            sx={{
                display: 'grid',
                gridTemplateColumns: '88px 1fr',
                alignItems: 'baseline',
                columnGap: 0.75,
                mb: 0.375,
            }}
        >
            <Typography
                sx={{
                    fontFamily: MONO,
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: COLOR.text.secondary
                }}
            >
                {label}
            </Typography>
            <Typography sx={{ fontFamily: MONO, fontSize: 12, color: COLOR.text.primary }}>
                {value}
            </Typography>
        </Box>
    );
}
