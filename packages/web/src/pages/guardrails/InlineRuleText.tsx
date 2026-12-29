// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';

interface Props {
    text: string;
}

// Render rule text with inline backtick chips (`foo` → <code>foo</code>).
// Single-pass split; literal escaped backticks not supported (acceptable for
// rule text — flagged in the plan).
export function InlineRuleText({ text }: Props) {
    const parts = text.split('`');
    return (
        <>
            {parts.map((part, i) =>
                i % 2 === 0 ? (
                    <span key={i}>{part}</span>
                ) : (
                    <Box
                        key={i}
                        component="code"
                        sx={{
                            fontFamily: '"JetBrains Mono", monospace',
                            fontSize: '0.85em',
                            bgcolor: COLOR.neutral.bg,
                            color: COLOR.text.primary,
                            px: 0.375,
                            py: 0.0625,
                            borderRadius: '4px',
                            mx: 0.125,
                        }}
                    >
                        {part}
                    </Box>
                )
            )}
        </>
    );
}
