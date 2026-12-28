import Box from '@mui/material/Box';
import Fab from '@mui/material/Fab';
import { MOBILE_SHELL } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { useIsMobile } from '../../hooks/useIsMobile.js';
import { SspartIcon } from '@sspart/ui/icon';

import { iconFor } from '../../theme/icons.js';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    onClick: () => void;
    label: string;
    icon?: string;
}

export function PageFab({ onClick, label, icon = 'add' }: Props) {
    const isMobile = useIsMobile();
    if (!isMobile) return null;
    return (
        <Box
            sx={{
                position: 'fixed',
                right: 16,
                bottom: `calc(${MOBILE_SHELL.fabBottomOffset}px + env(safe-area-inset-bottom))`,
                zIndex: (t) => t.zIndex.appBar - 1,
            }}
        >
            <Fab
                onClick={onClick}
                variant="extended"
                aria-label={label}
                sx={{
                    background: COLOR.brand.fill,
                    // `green` is the Mercury accent — near-black in light, near-white
                    // in dark. The foreground must flip with it, so use the `onAccent`
                    // slot (white in light, dark-slate in dark) instead of hardcoding
                    // white, which renders invisible white-on-white in dark mode.
                    color: COLOR.brand.onFill,
                    boxShadow: COLOR.shadow.lg,
                    textTransform: 'none',
                    fontWeight: 600,
                    height: 48,
                    px: 2,
                    gap: 1,
                    '&:hover': { background: COLOR.brand.fillHover },
                }}
            >
                <SspartIcon name={iconFor(icon)} size={22} />
                <SspartText
                    weight={600}
                    sx={{
                        color: 'inherit'
                    }}>{label}</SspartText>
            </Fab>
        </Box>
    );
}
