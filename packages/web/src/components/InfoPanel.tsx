// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { type ReactNode } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { SspartText, SspartPressable } from '@sspart/ui/layout';

interface InfoPanelProps {
    label: string;
    children: ReactNode;
    mb?: number | string | undefined;
    headerRight?: ReactNode | undefined;
}

const HEADER_LABEL_SX = {
    fontSize: 11,
    fontWeight: 600,
    color: COLOR.text.secondary
};

export function InfoPanel({ label, children, mb, headerRight }: InfoPanelProps) {
    return (
        <Box
            sx={{
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                p: '16px 18px',
                mb,
            }}
        >
            {headerRight ? (
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 0.75,
                        mb: 1,
                    }}
                >
                    <SspartText sx={HEADER_LABEL_SX}>{label}</SspartText>
                    {headerRight}
                </Box>
            ) : (
                <SspartText sx={{
                    ...HEADER_LABEL_SX,
                    mb: 1
                }}>{label}</SspartText>
            )}
            {children}
        </Box>
    );
}

interface InfoRowProps {
    label: string;
    children: ReactNode;
    onClick?: ((e: React.MouseEvent<HTMLDivElement>) => void) | undefined;
    clickable?: boolean | undefined;
}

export function InfoRow({ label, children, onClick, clickable = false }: InfoRowProps) {
    const hoverSx = {
        background: COLOR.neutral.bg,
        borderRadius: '6px',
        mx: -0.5,
        px: 0.5,
    };
    const rowSx = {
        display: 'flex',
        flexDirection: { xs: 'column', md: 'row' },
        justifyContent: { xs: 'flex-start', md: 'space-between' },
        alignItems: { xs: 'flex-start', md: 'center' },
        gap: { xs: 0.25, md: 0 },
        py: 0.75,
        borderTop: `1px solid ${COLOR.border.base}`,
        '&:first-of-type': { borderTop: 0, pt: 0 },
        cursor: clickable ? 'pointer' : 'default',
        transition: 'background 120ms ease',
        '&:hover': clickable ? hoverSx : undefined,
    } as const;
    const content = (
        <>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    flexShrink: 0,
                    whiteSpace: 'nowrap'
                }}>
                {label}
            </SspartText>
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.5,
                    textAlign: { xs: 'left', md: 'right' },
                    // Allow any single-line ellipsis pattern in the value
                    // (Role, Color hex, glyph name, etc.) to actually fire.
                    // Without minWidth: 0 the flex item grows to fit content
                    // and overflow: hidden/textOverflow: ellipsis can never
                    // trigger on its children.
                    minWidth: 0,
                    maxWidth: '100%',
                }}
            >
                {children}
            </Box>
        </>
    );
    // ButtonBase gives a clickable row a role, a tab stop and Enter/Space.
    if (clickable) {
        return (
            <SspartPressable
                component="div"
                disableRipple
                onClick={onClick}
                sx={{
                    ...rowSx,
                    width: '100%',
                    textAlign: 'inherit',
                    '&.Mui-focusVisible': {
                        ...hoverSx,
                        outline: `2px solid ${COLOR.brand.mark}`,
                    },
                }}
            >
                {content}
            </SspartPressable>
        );
    }
    return (
        <Box onClick={onClick} sx={rowSx}>
            {content}
        </Box>
    );
}
