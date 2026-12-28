import Box from '@mui/material/Box';
import { GUARDRAIL_SEVERITIES, GUARDRAIL_SEVERITY_META } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { GuardrailSeverityChip } from './GuardrailSeverityChip.js';
import { SspartText } from '@sspart/ui/layout';

const MONO = '"JetBrains Mono", monospace';

export function GuardrailRightRail() {
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <RailCard title="How rules apply">
                <SspartText
                    variant='caption2'
                    tone='secondary'
                    as='p'
                    sx={{
                        mb: 1
                    }}>
                    Each rule is merged into the agent prompt as a numbered checklist. Agents must
                    check off violations before producing output.
                </SspartText>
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
                            <SspartText variant='caption2' tone='secondary' as='p'>
                                {GUARDRAIL_SEVERITY_META[sev].description}
                            </SspartText>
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
            <SspartText
                variant='caption2'
                tone='secondary'
                weight={600}
                as='p'
                sx={{
                    mb: 1
                }}>
                {title}
            </SspartText>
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
            <SspartText variant='caption2' tone='secondary' weight={600} mono as='p'>
                {label}
            </SspartText>
            <SspartText variant='caption' mono as='p'>
                {value}
            </SspartText>
        </Box>
    );
}
