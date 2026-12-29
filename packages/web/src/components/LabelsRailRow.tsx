// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import { LABEL_COLORS, type LabelColorKey, type LabelColorPair } from '../theme/tokens.js';
import { COLOR } from '../theme/colors.js';
import { useSspartMode } from '@sspart/ui/theme';
import { SspartIcon } from '@sspart/ui/icon';

import { TagsInput } from './TagsInput.js';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    labels: string[];
    /** Omit for read-only chips (viewers). */
    onChange?: ((next: string[]) => Promise<unknown> | void) | undefined;
    suggestions: string[];
}

// Ten hand-tuned hues that read on the surface, avoid colliding with the
// status (green) / error (red) tokens used elsewhere in the rail, and stay
// legible at 11px. Each entry carries matched {bg, fg, border} pairs for
// light + dark mode. Hashing label-string → index makes every label
// deterministic — "backend" is always the same color on every page.
// Palette source-of-truth lives in tokens.ts (LABEL_COLORS).
const LABEL_KEYS = Object.keys(LABEL_COLORS) as LabelColorKey[];

function labelColorIndex(label: string): number {
    // djb2; cheap + good distribution across short strings.
    let h = 5381;
    for (let i = 0; i < label.length; i++) {
        h = (h << 5) + h + label.charCodeAt(i);
        h |= 0;
    }
    return Math.abs(h) % LABEL_KEYS.length;
}

const CHIP_FONT = '"JetBrains Mono", monospace';

// Trim + de-dupe + cap to match the API's Zod schema cap (20).
function clean(next: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of next) {
        const v = raw.trim().slice(0, 40);
        if (!v || seen.has(v)) continue;
        seen.add(v);
        out.push(v);
        if (out.length >= 20) break;
    }
    return out;
}

function arraysEq(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

export function LabelsRailRow({ labels, onChange, suggestions }: Props) {
    const { mode } = useSspartMode();
    const labelColor = (l: string): LabelColorPair =>
        LABEL_COLORS[LABEL_KEYS[labelColorIndex(l)]!]![mode];
    const [editing, setEditing] = useState(false);
    // Local staging buffer used only while the row is open for editing.
    // The Autocomplete writes here on every chip change — instant, no
    // network round-trip — and we flush once on blur. Mirrors how Jira /
    // Linear handle label edits (commit at the end, not per-keystroke).
    const [staged, setStaged] = useState<string[] | null>(null);

    const displayValue = staged ?? labels;

    // Suggestions list is recomputed against the live value so an
    // already-added chip drops out of the dropdown immediately.
    const optionPool = useMemo(
        () => suggestions.filter((s) => !displayValue.includes(s)),
        [suggestions, displayValue]
    );

    async function flush() {
        setEditing(false);
        if (staged === null) return;
        const next = clean(staged);
        setStaged(null);
        if (arraysEq(next, labels)) return;
        // The parent mutation hook (useUpdateTask / useUpdateSubTask) invalidates
        // `['labels']` on success and toasts a failure; the chips fall back to
        // the saved labels either way.
        try {
            await onChange?.(next);
        } catch {
            // Toasted by the caller's mutation.
        }
    }

    const chip = (l: string) => {
        const c = labelColor(l);
        return (
            <Box
                key={l}
                sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    height: 22,
                    px: 0.5,
                    borderRadius: '4px',
                    background: c.bg,
                    color: c.fg,
                    border: `1px solid ${c.border}`,
                    fontFamily: CHIP_FONT,
                    fontSize: 11,
                    lineHeight: 1,
                    // Stays crisp even when the rail compresses.
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                }}
                title={l}
            >
                {l}
            </Box>
        );
    };

    function beginEdit() {
        setStaged([...labels]);
        setEditing(true);
    }

    return (
        <Box
            sx={{
                py: 0.75,
                borderTop: `1px solid ${COLOR.border.base}`,
                '&:first-of-type': { borderTop: 0, pt: 0 },
                // Always-column layout — the chip flow needs its own row
                // so it can wrap cleanly at narrow rail widths instead of
                // sharing a flex row with the "Labels" caption.
                display: 'flex',
                flexDirection: 'column',
                gap: 0.5,
            }}
        >
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    flexShrink: 0,
                    whiteSpace: 'nowrap'
                }}>
                Labels
            </SspartText>

            {!onChange ? (
                labels.length === 0 ? (
                    <SspartText variant='caption' tone='secondary' as='p'>—</SspartText>
                ) : (
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.25 }}>
                        {labels.map(chip)}
                    </Box>
                )
            ) : editing ? (
                <TagsInput
                    aria-label="Labels"
                    autoFocus
                    mono
                    value={displayValue}
                    suggestions={optionPool}
                    // Staged only: `flush` saves once, on blur.
                    onChange={(next) => setStaged(clean(next))}
                    onBlur={() => void flush()}
                    placeholder={labels.length === 0 ? 'Type a label…' : ''}
                    hint=""
                />
            ) : labels.length === 0 ? (
                <Box
                    onClick={beginEdit}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            beginEdit();
                        }
                    }}
                    sx={{
                        // Dashed-pill empty-state CTA. Brightens to brand
                        // blue on hover so the row feels alive instead of
                        // showing a flat grey "None".
                        alignSelf: 'flex-start',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.25,
                        px: 0.625,
                        py: 0.25,
                        borderRadius: '999px',
                        border: `1px dashed ${COLOR.border.base}`,
                        color: COLOR.text.secondary,
                        fontFamily: CHIP_FONT,
                        fontSize: 11,
                        cursor: 'pointer',
                        transition:
                            'border-color 120ms ease, color 120ms ease, background 120ms ease',
                        '&:hover, &:focus-visible': {
                            borderColor: COLOR.brand.mark,
                            color: COLOR.brand.fg,
                            background: COLOR.neutral.bg,
                        },
                    }}
                >
                    <SspartIcon name='plus' size={13} />
                    Add labels
                </Box>
            ) : (
                <Box
                    onClick={beginEdit}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            beginEdit();
                        }
                    }}
                    sx={{
                        // Whole chip flow is the click target. Negative
                        // margin lets the hover halo extend past the chips
                        // without shifting layout.
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 0.25,
                        mx: -0.25,
                        px: 0.25,
                        py: 0.125,
                        borderRadius: '6px',
                        cursor: 'pointer',
                        transition: 'background 120ms ease',
                        '&:hover, &:focus-visible': {
                            background: COLOR.neutral.bg,
                        },
                    }}
                >
                    {labels.map(chip)}
                    <Box
                        sx={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: 22,
                            height: 22,
                            borderRadius: '4px',
                            border: `1px dashed ${COLOR.border.base}`,
                            color: COLOR.text.secondary,
                            transition: 'border-color 120ms ease, color 120ms ease',
                            '.MuiBox-root:hover > &': {
                                borderColor: COLOR.brand.mark,
                                color: COLOR.brand.fg,
                            },
                        }}
                    >
                        <SspartIcon name='plus' size={12} />
                    </Box>
                </Box>
            )}
        </Box>
    );
}
