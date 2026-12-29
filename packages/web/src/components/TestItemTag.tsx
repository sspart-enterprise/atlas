// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartTooltip } from '@sspart/ui/feedback';

/**
 * Marks an item an agent test run made (ADR 0023 amendment).
 *
 * Test items used to be hidden everywhere, which made "the test created EXI-2
 * and I can't find it" a bug report. They are shown now, and this tag is what
 * tells them apart from real work.
 */
export function TestItemTag() {
    return (
        <SspartTooltip title="Created by an agent test run" placement="top">
            <Box
                component="span"
                role="img"
                aria-label="Test item"
                sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 0.25,
                    px: 0.375,
                    py: 0.125,
                    borderRadius: '9999px',
                    border: `1px solid ${COLOR.border.base}`,
                    color: COLOR.text.secondary,
                    fontSize: 10,
                    fontWeight: 600,
                    lineHeight: 1,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    cursor: 'help'
                }}
            >
                <SspartIcon name='flask' size={12} />
                Test
            </Box>
        </SspartTooltip>
    );
}
