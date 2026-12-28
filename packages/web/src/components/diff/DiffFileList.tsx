import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Checkbox from '@mui/material/Checkbox';
import Typography from '@mui/material/Typography';
import type { CliSessionDiffFile } from '@atlas/shared';
import { MOTION } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { describeStatus, statusColor, statusLetter } from './fileStatus.js';
import { keyActivate } from '../../utils/keyActivate.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartTooltip } from '@sspart/ui/feedback';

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
                <Typography variant='caption' sx={{ color: COLOR.text.secondary }} component='p'>
                    No changes in this view.
                </Typography>
            </Box>
        );
    }

    return (
        <Stack sx={{ minHeight: 0, height: '100%' }}>
            {selectable && (
                <Stack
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
                    <Typography variant='caption2' sx={{ color: COLOR.text.secondary }}>
                        {files.filter((f) => selected[f.path]).length} of {files.length} selected
                    </Typography>
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        size="small"
                        onClick={() => onToggleAll(!allChecked)}>
                        {allChecked ? 'Uncheck all' : 'Check all'}
                    </SspartButton>
                </Stack>
            )}

            <Box sx={{ overflowY: 'auto', minHeight: 0, flex: 1 }}>
                {files.map((f) => {
                    const { dir, base } = splitPath(f.path);
                    const isActive = f.path === activePath;
                    return (
                        <Stack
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
                                <Checkbox
                                    size="small"
                                    checked={Boolean(selected[f.path])}
                                    onChange={(e) => onToggle(f.path, e.target.checked)}
                                    // The row's onClick selects the file for
                                    // viewing; the checkbox means "stage this".
                                    // Without this the two fight.
                                    onClick={(e) => e.stopPropagation()}
                                    slotProps={{ input: { 'aria-label': `Stage ${f.path}` } }}
                                    sx={{ p: 0.25 }}
                                />
                            )}
                            <SspartTooltip title={describeStatus(f.status)}>
                                <Typography
                                    variant='caption2'
                                    sx={{
                                        fontFamily: font.mono,
                                        fontWeight: 700,
                                        color: statusColor(f.status),
                                        width: 14,
                                        flexShrink: 0,
                                        textAlign: 'center',
                                    }}
                                >
                                    {statusLetter(f.status)}
                                </Typography>
                            </SspartTooltip>
                            <Box sx={{ minWidth: 0, flex: 1 }}>
                                <Typography
                                    variant='caption2'
                                    sx={{
                                        fontFamily: font.mono,
                                        display: 'block',
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        direction: 'rtl',
                                        textAlign: 'left',
                                    }}
                                    title={f.old_path ? `${f.old_path} → ${f.path}` : f.path}
                                >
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
                                </Typography>
                                {f.old_path && (
                                    <Typography
                                        variant='caption2'
                                        sx={{
                                            display: 'block',
                                            color: COLOR.text.secondary,
                                            fontFamily: font.mono,
                                            fontSize: 10,
                                            whiteSpace: 'nowrap',
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                        }}
                                    >
                                        ← {f.old_path}
                                    </Typography>
                                )}
                            </Box>
                            <Typography
                                variant='caption2'
                                sx={{
                                    fontFamily: font.mono,
                                    fontSize: 10,
                                    flexShrink: 0,
                                    color: COLOR.text.secondary,
                                }}
                            >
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
                            </Typography>
                        </Stack>
                    );
                })}

                {truncated && (
                    <Typography
                        variant='caption2'
                        sx={{ display: 'block', p: 0.75, color: COLOR.warning.text }}
                    >
                        Showing {files.length} of {totalFiles} changed files.
                    </Typography>
                )}
            </Box>
        </Stack>
    );
}
