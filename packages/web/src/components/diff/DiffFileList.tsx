// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { CliSessionDiffFile } from '@atlas/shared';
import { MOTION } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { describeStatus, statusColor, statusLetter } from './fileStatus.js';
import { keyActivate } from '../../utils/keyActivate.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartTooltip } from '@sspart/ui/feedback';
import { SspartCheckbox } from '@sspart/ui/inputs';
import { SspartText, SspartStack } from '@sspart/ui/layout';

// 2026-08-04 — Terminal finalize diff, left panel. Deliberately a flat list
// rather than a tree: agent sessions touch a handful of files across unrelated
// directories, where a tree is mostly chrome. The path is rendered dir-dimmed
// + basename-bright, which gives the same scanability for far less machinery.

interface Props {
    files: CliSessionDiffFile[];
    /** Checkboxes only make sense for the stageable (uncommitted) scope. */
    selectable: boolean;
    selected: Record<string, boolean>;
    onToggle: (path: string, next: boolean) => void;
    onToggleAll: (next: boolean) => void;
    activePath: string | null;
    onActivate: (path: string) => void;
    onPrefetch?: ((path: string) => void) | undefined;
    /** Server hit its file cap; the list below is partial. */
    truncated: boolean;
    totalFiles: number;
}

function splitPath(path: string): { dir: string; base: string } {
    const idx = path.lastIndexOf('/');
    return idx < 0
        ? { dir: '', base: path }
        : { dir: path.slice(0, idx + 1), base: path.slice(idx + 1) };
}

export function DiffFileList({
    files,
    selectable,
    selected,
    onToggle,
    onToggleAll,
    activePath,
    onActivate,
    onPrefetch,
    truncated,
    totalFiles,
}: Props) {
    const allChecked = files.length > 0 && files.every((f) => selected[f.path]);

    if (files.length === 0) {
        return (
            <Box sx={{ p: 1.5 }}>
                <SspartText variant='caption' tone='secondary' as='p'>
                    No changes in this view.
                </SspartText>
            </Box>
        );
    }

    return (
        <SspartStack sx={{ minHeight: 0, height: '100%' }}>
            {selectable && (
                <SspartStack
                    direction="row"
                    sx={{
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        px: 0.75,
                        py: 0.25,
                        borderBottom: `1px solid ${COLOR.border.base}`,
                        flexShrink: 0,
                    }}
                >
                    <SspartText variant='caption2' tone='secondary'>
                        {files.filter((f) => selected[f.path]).length} of {files.length} selected
                    </SspartText>
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        size="small"
                        onClick={() => onToggleAll(!allChecked)}>
                        {allChecked ? 'Uncheck all' : 'Check all'}
                    </SspartButton>
                </SspartStack>
            )}

            <Box sx={{ overflowY: 'auto', minHeight: 0, flex: 1 }}>
                {files.map((f) => {
                    const { dir, base } = splitPath(f.path);
                    const isActive = f.path === activePath;
                    return (
                        <SspartStack
                            key={f.path}
                            direction="row"
                            spacing={0.25}
                            onClick={() => onActivate(f.path)}
                            {...keyActivate(() => onActivate(f.path))}
                            aria-current={isActive || undefined}
                            onMouseEnter={() => onPrefetch?.(f.path)}
                            sx={{
                                alignItems: 'center',
                                px: 0.5,
                                py: 0.25,
                                cursor: 'pointer',
                                bgcolor: isActive ? COLOR.brand.bg : 'transparent',
                                borderLeft: `2px solid ${isActive ? COLOR.brand.text : 'transparent'}`,
                                transition: `background ${MOTION.hover}ms ease`,

                                '&:hover': {
                                    bgcolor: isActive
                                        ? COLOR.brand.bg
                                        : COLOR.neutral.bg,
                                },
                            }}
                        >
                            {selectable && (
                                // The row opens the file; the checkbox stages it. Without this the two fight.
                                <Box onClick={(e) => e.stopPropagation()} sx={{ display: 'flex' }}>
                                    <SspartCheckbox
                                        size="small"
                                        label={`Stage ${f.path}`}
                                        hideLabel
                                        checked={Boolean(selected[f.path])}
                                        onChange={(on) => onToggle(f.path, on)}
                                    />
                                </Box>
                            )}
                            <SspartTooltip title={describeStatus(f.status)}>
                                <SspartText
                                    variant='caption2'
                                    weight={700}
                                    mono
                                    align='center'
                                    sx={{
                                        color: statusColor(f.status),
                                        width: 14,
                                        flexShrink: 0
                                    }}>
                                    {statusLetter(f.status)}
                                </SspartText>
                            </SspartTooltip>
                            <Box sx={{ minWidth: 0, flex: 1 }}>
                                <SspartText
                                    variant='caption2'
                                    mono
                                    truncate
                                    align='left'
                                    sx={{
                                        display: 'block',
                                        direction: 'rtl'
                                    }}
                                    title={f.old_path ? `${f.old_path} → ${f.path}` : f.path}>
                                    {/* `rtl` above puts the ellipsis on the left, so a long
                                        path keeps its file name. The path itself must stay an
                                        isolated LTR run, or the bidi algorithm moves leading
                                        and trailing punctuation: `.gitignore` drew as
                                        `gitignore.` */}
                                    <bdi dir="ltr">
                                        <Box component="span" sx={{ color: COLOR.text.secondary }}>
                                            {dir}
                                        </Box>
                                        <Box component="span" sx={{ color: COLOR.text.primary }}>
                                            {base}
                                        </Box>
                                    </bdi>
                                </SspartText>
                                {f.old_path && (
                                    <SspartText
                                        variant='caption2'
                                        tone='secondary'
                                        mono
                                        truncate
                                        sx={{
                                            display: 'block'
                                        }}>
                                        ← {f.old_path}
                                    </SspartText>
                                )}
                            </Box>
                            <SspartText
                                variant='caption2'
                                tone='secondary'
                                mono
                                sx={{
                                    flexShrink: 0
                                }}>
                                {f.binary ? (
                                    'bin'
                                ) : (
                                    <>
                                        <Box
                                            component="span"
                                            sx={{ color: COLOR.success.text }}
                                        >
                                            +{f.additions}
                                        </Box>{' '}
                                        <Box
                                            component="span"
                                            sx={{ color: COLOR.error.text }}
                                        >
                                            −{f.deletions}
                                        </Box>
                                    </>
                                )}
                            </SspartText>
                        </SspartStack>
                    );
                })}

                {truncated && (
                    <SspartText
                        variant='caption2'
                        tone='warning'
                        sx={{
                            display: 'block',
                            p: 0.75
                        }}>
                        Showing {files.length} of {totalFiles} changed files.
                    </SspartText>
                )}
            </Box>
        </SspartStack>
    );
}
