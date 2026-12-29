// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { IRunTraceSummary } from '@atlas/shared';
import { COLOR } from '../theme/colors.js';
import { SspartTooltip } from '@sspart/ui/feedback';
import { SspartText } from '@sspart/ui/layout';

// What the agent DID, beside what it said it did.
//
// Every dispatch has always written its full transcript to
// `agent_runs.output_text`, and the only thing anyone could read off a run was
// the `atlas-outcome` block the agent wrote about itself. Migration 017 parses
// that transcript once at completion; this renders it.
//
// The rule the whole panel turns on: a field a CLI cannot report is `null`,
// never `0`. Copilot does not emit thinking blocks or tool arguments, so
// "files touched" on a Copilot run is unknown — and showing "0 files" would be
// a claim nobody made.

/** How many tools get their own row before the rest collapse into one. */
const TOOL_ROWS = 6;
/** Paths listed before the remainder is summarised. */
const FILE_ROWS = 8;

function duration(ms: number): string {
    return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
    const body = (
        <Box>
            <SspartText variant='h5' as='p'>
                {value}
            </SspartText>
            <SspartText variant='caption2' tone='secondary' as='p'>
                {label}
            </SspartText>
        </Box>
    );
    return hint ? (
        <SspartTooltip title={hint}>
            <Box>{body}</Box>
        </SspartTooltip>
    ) : (
        body
    );
}

export function RunTracePanel({ trace }: { trace: IRunTraceSummary | null }) {
    // A run that finished before migration 017, or whose output was never a
    // transcript. Rendering an empty panel would read as "it did nothing".
    if (!trace) return null;

    const tools = Object.entries(trace.tools).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const busiest = tools[0]?.[1] ?? 1;
    const shown = tools.slice(0, TOOL_ROWS);
    const rest = tools.slice(TOOL_ROWS);
    const files = trace.files_touched ?? [];
    /** Copilot reports tool names but not their arguments. */
    const unknown: string[] = [];
    if (trace.files_touched === null) unknown.push('files touched');
    if (trace.thinking_blocks === null) unknown.push('thinking');

    return (
        <Box
            sx={{
                p: 1.25,
                mb: 1.5,
                borderRadius: '8px',
                border: `1px solid ${COLOR.border.base}`,
                background: COLOR.bg.elevated,
            }}
        >
            <SspartText
                variant='body3'
                weight={600}
                sx={{
                    mb: 1
                }}>
                How it worked
            </SspartText>

            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', mb: tools.length > 0 ? 1.25 : 0 }}>
                <Stat label="turns" value={String(trace.turns)} />
                <Stat label="tool calls" value={String(trace.tool_calls)} />
                {trace.thinking_blocks !== null && (
                    <Stat label="thinking" value={String(trace.thinking_blocks)} />
                )}
                {trace.subagent_turns !== null && trace.subagent_turns > 0 && (
                    <Stat
                        label="sub-agent"
                        value={String(trace.subagent_turns)}
                        hint="Turns produced by a sub-agent this run spawned"
                    />
                )}
                {trace.ttft_ms !== null && (
                    <Stat
                        label="first token"
                        value={duration(trace.ttft_ms)}
                        hint="From the run starting to the agent's first word"
                    />
                )}
                {trace.errors !== null && trace.errors > 0 && (
                    <Stat label="tool errors" value={String(trace.errors)} />
                )}
            </Box>

            {shown.length > 0 && (
                <Box sx={{ display: 'grid', gap: 0.375, mb: files.length > 0 ? 1.25 : 0 }}>
                    {shown.map(([name, count]) => (
                        <Box key={name} sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                            <SspartText
                                variant='caption'
                                mono
                                truncate
                                as='p'
                                sx={{
                                    minWidth: 160
                                }}>
                                {name}
                            </SspartText>
                            <Box
                                aria-hidden="true"
                                sx={{
                                    height: 6,
                                    borderRadius: '3px',
                                    background: COLOR.brand.fill,
                                    width: `${Math.max(4, (count / busiest) * 100)}%`,
                                    maxWidth: 320,
                                }}
                            />
                            <SspartText variant='caption' tone='secondary' as='p'>{count}</SspartText>
                        </Box>
                    ))}
                    {rest.length > 0 && (
                        <SspartText variant='caption' tone='secondary' as='p'>
                            + {rest.length} more {rest.length === 1 ? 'tool' : 'tools'},{' '}
                            {rest.reduce((n, [, c]) => n + c, 0)} calls
                        </SspartText>
                    )}
                </Box>
            )}

            {files.length > 0 && (
                <Box>
                    <SspartText
                        variant='caption2'
                        tone='secondary'
                        as='p'
                        sx={{
                            mb: 0.375
                        }}>
                        Files touched
                    </SspartText>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.375 }}>
                        {files.slice(0, FILE_ROWS).map((f) => (
                            <SspartText
                                key={f}
                                variant='caption2'
                                tone='secondary'
                                mono
                                as='p'
                                sx={{
                                    background: COLOR.neutral.bg,
                                    borderRadius: '4px',
                                    px: 0.375,
                                    py: 0.125
                                }}>
                                {f}
                            </SspartText>
                        ))}
                        {files.length > FILE_ROWS && (
                            <SspartText
                                variant='caption2'
                                tone='secondary'
                                as='p'
                                sx={{
                                    alignSelf: 'center'
                                }}>
                                + {files.length - FILE_ROWS} more
                            </SspartText>
                        )}
                    </Box>
                </Box>
            )}

            {(unknown.length > 0 || trace.truncated) && (
                <SspartText
                    variant='caption2'
                    tone='secondary'
                    as='p'
                    sx={{
                        mt: 0.75
                    }}>
                    {unknown.length > 0 && `This CLI does not report ${unknown.join(' or ')}. `}
                    {trace.truncated && 'A long run: the list above is the first part of it.'}
                </SspartText>
            )}
        </Box>
    );
}
