// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import type { DiffViewMode } from './diffViewPrefs.js';

import { SspartSwitch, SspartSegmented } from '@sspart/ui/inputs';

import { SspartText, SspartStack } from '@sspart/ui/layout';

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
        <SspartStack
            direction="row"
            spacing={0.75}
            sx={{
                alignItems: 'center',
            }}
        >
            <SspartText variant='caption2' tone='secondary' mono>
                {stats.files} file{stats.files === 1 ? '' : 's'} ·{' '}
                <Box component="span" sx={{ color: COLOR.success.text }}>
                    +{stats.additions}
                </Box>{' '}
                <Box component="span" sx={{ color: COLOR.error.text }}>
                    −{stats.deletions}
                </Box>
            </SspartText>

            {/* The switch's label pulls it 11px to the left, over the counts. */}
            <Box sx={{ pl: 1.5 }}>
                <SspartSwitch
                    size='small'
                    label="Wrap"
                    aria-label="Wrap long lines"
                    checked={wrap}
                    onChange={onWrapChange} />
            </Box>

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
        </SspartStack>
    );
}
