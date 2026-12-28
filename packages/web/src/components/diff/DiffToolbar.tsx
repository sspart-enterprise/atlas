import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';

import type { DiffViewMode } from './diffViewPrefs.js';

import { SspartSwitch, SspartSegmented } from '@sspart/ui/inputs';

interface Props {
    viewMode: DiffViewMode;
    onViewModeChange: (next: DiffViewMode) => void;
    wrap: boolean;
    onWrapChange: (next: boolean) => void;
    /** Split needs horizontal room — disabled on narrow viewports. */
    splitDisabled: boolean;
    stats: { files: number; additions: number; deletions: number };
}

export function DiffToolbar({
    viewMode,
    onViewModeChange,
    wrap,
    onWrapChange,
    splitDisabled,
    stats,
}: Props) {
    return (
        <Stack
            direction="row"
            spacing={0.75}
            sx={{
                alignItems: 'center',
            }}
        >
            <Typography
                variant='caption2'
                sx={{ fontFamily: font.mono, color: COLOR.text.secondary }}
            >
                {stats.files} file{stats.files === 1 ? '' : 's'} ·{' '}
                <Box component="span" sx={{ color: COLOR.success.text }}>
                    +{stats.additions}
                </Box>{' '}
                <Box component="span" sx={{ color: COLOR.error.text }}>
                    −{stats.deletions}
                </Box>
            </Typography>

            <SspartSwitch
                size='small'
                label="Wrap"
                aria-label="Wrap long lines"
                checked={wrap}
                onChange={onWrapChange} />

            <SspartSegmented
                label='Diff layout'
                value={viewMode}
                onChange={onViewModeChange}
                options={[{
                    value: 'split',
                    label: 'Split',
                    disabled: splitDisabled,
                    description: splitDisabled ? 'Split view needs a wider window' : 'Side by side'
                }, {
                    value: 'unified',
                    label: 'Unified',
                    description: 'Unified'
                }]} />
        </Stack>
    );
}
